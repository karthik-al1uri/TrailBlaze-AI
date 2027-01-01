"""Streaming pipeline: the same steps as the LangGraph graph, run so the answer can stream.

  route (rules, else the model)  ->  place (geocode)
  trail / both / national_park   ->  FAISS retrieval, with the weather call running
                                     concurrently when the place is already known
  weather                        ->  weather only
  synthesis                      ->  tokens are yielded as the model writes them

`stream_pipeline` is a plain generator (it blocks on network calls), meant to run in a
worker thread; ai_service.run_query_stream bridges it to asyncio. Events:
  {"type": "status", "step": "routing" | "searching" | "weather" | "writing"}
  {"type": "delta", "text": "..."}
  {"type": "replace", "text": "..."}      (the post-check changed the text: swap it in)
  {"type": "final", "result": {...}}      (only when the answer is complete)
On an error the generator raises; the exception carries `llm_usage` (calls that finished)
`llm_output` (True once the answer model has produced a token) and `llm_started` (True once
a paid model request was sent, finished or not).
"""

import contextvars
from types import SimpleNamespace
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, Iterator, List, Optional

from ai.langgraph import agents
from ai.langgraph import context as ctx
from ai.llm_config import ThoughtStripper
from ai.langgraph.timing import Timings, current_timings

_POOL = ThreadPoolExecutor(max_workers=8, thread_name_prefix="ai-pipe")


class StreamCancelled(Exception):
    """The caller went away; stop quietly."""


def _submit(fn, *args):
    ctx = contextvars.copy_context()
    return _POOL.submit(ctx.run, fn, *args)


def _initial_state(query: str, history: List[Dict[str, str]], language: str,
                   app_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    app = ctx.clean_app_context(app_context)
    return {
        "app_context": app, "followup": ctx.resolve_followup(query, history or [], app),
        "user_query": query, "chat_history": history or [], "route": None,
        "route_method": None, "retrieved_docs": [], "trail_context": "",
        "weather_context": "", "source_filter": None, "region_filter": None,
        "place_name": None, "place_coords": None, "place_radius_mi": None,
        "place_no_nearby": False, "answer": "", "language": language,
    }


def stream_pipeline(faiss_index, query: str, chat_history: Optional[List[Dict[str, str]]] = None,
                    language: str = "en", cancel: Optional[threading.Event] = None,
                    progress: Optional[Dict[str, Any]] = None,
                    app_context: Optional[Dict[str, Any]] = None) -> Iterator[Dict[str, Any]]:
    cancel = cancel or threading.Event()
    tm = Timings()
    sink: List[Dict[str, Any]] = []
    current_timings.set(tm)
    agents.usage_sink.set(sink)
    state = _initial_state(query, chat_history or [], language, app_context)
    first_token = False
    llm = None

    progress = progress if progress is not None else {}
    progress.update(llm_calls=0, llm_output=False, llm_started=False)
    # A paid call counts as spent once it is sent, not only once it finishes (CR-04).
    agents.started_hook.set(lambda: progress.__setitem__("llm_started", True))

    def check():
        progress["llm_calls"] = len(sink)
        if cancel.is_set():
            raise StreamCancelled()

    try:
        yield {"type": "status", "step": "routing"}
        # The place lookup never needs the route, so it overlaps the model router.
        place_fut = _submit(agents.resolve_place_ctx, query, chat_history or [], state["app_context"])
        state.update(agents.router_agent(state))
        place, coords = place_fut.result()
        if coords:
            state["place_name"], state["place_coords"] = place, coords
        route = agents.upgrade_weather_route(state["route"], coords, query)
        state["route"] = route
        check()

        weather_fut = None
        if route in ("both", "national_park", "weather") and route != "offtopic":
            if coords:  # the place is known: fetch weather alongside retrieval
                weather_fut = _submit(agents.weather_context_for, query, place, coords, None)
        if route not in ("weather", "offtopic"):
            yield {"type": "status", "step": "searching"}
            state.update(agents.vector_agent(state, faiss_index))
        check()
        if route in ("both", "national_park", "weather"):
            yield {"type": "status", "step": "weather"}
            if weather_fut is not None:
                state.update(weather_fut.result())
            else:
                state.update(agents.weather_context_for(
                    query, state.get("place_name"), state.get("place_coords"),
                    state.get("retrieved_docs")))
        check()

        yield {"type": "status", "step": "writing"}
        messages = agents.synth_messages(state)
        llm = agents._get_llm()
        t_synth = time.perf_counter()
        parts: List[str] = []
        usage = None  # Gemini repeats the running total on every chunk, OpenAI sends it once: keep the last
        stripper = ThoughtStripper()  # Gemma's leading <thought> block is never shown or saved
        progress["llm_started"] = True  # the prompt is billed as soon as the request is accepted
        for chunk in llm.stream(messages):
            check()
            raw = chunk.content if isinstance(chunk.content, str) else ""
            if getattr(chunk, "usage_metadata", None):
                usage = chunk.usage_metadata
            if raw:
                progress["llm_output"] = True  # the model wrote something: the call is spent
            text = stripper.feed(raw) if raw else ""
            if not text:
                continue
            if not first_token:
                first_token = True
                tm.set_ms("synthesis_first", (time.perf_counter() - t_synth) * 1000.0)
            parts.append(text)
            yield {"type": "delta", "text": text}
        tail = stripper.flush()
        if tail:
            parts.append(tail)
            yield {"type": "delta", "text": tail}
        tm.add("synthesis", time.perf_counter() - t_synth)
        if usage is not None or parts:
            agents._record_usage(messages, SimpleNamespace(
                usage_metadata=usage, content="".join(parts)), llm)
        answer = "".join(parts).strip()
        if not answer:
            raise RuntimeError("empty answer")
        # The post-check runs on the final text, before anything is saved. If it changes the
        # text, a replace event carries the corrected version; the saved answer is that one.
        state.update(agents.finalize_answer(state, answer))
        if state["answer"] != answer:
            yield {"type": "replace", "text": state["answer"]}
        tm.set_ms("total", tm.elapsed_ms())
        yield {"type": "final", "result": {
            **state, "llm_usage": list(sink), "timings": tm.as_dict(),
            "cacheable": not tm.flags.get("weather_error"),
        }}
    except Exception as exc:
        exc.llm_usage = list(sink)  # type: ignore[attr-defined]
        exc.llm_output = bool(progress.get("llm_output")) or first_token  # type: ignore[attr-defined]
        exc.llm_started = bool(progress.get("llm_started")) or first_token  # type: ignore[attr-defined]
        exc.timings = tm.as_dict()  # type: ignore[attr-defined]
        exc.llm_model = agents.answering_model(llm) if llm is not None else None  # type: ignore[attr-defined]
        raise
