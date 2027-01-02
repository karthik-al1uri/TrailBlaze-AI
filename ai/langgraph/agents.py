"""
LangGraph agent nodes for TrailBlaze AI.
Each function takes a TrailBlazeState and returns a partial state update.
"""

import os
import re
import time
from contextvars import ContextVar
from typing import Dict, Any, List, Optional

from langchain_core.messages import HumanMessage, SystemMessage, AIMessage

from ai.llm_config import answering_model, get_chat_llm_with_fallback, strip_thought
from ai.langgraph import context as ctx
from ai.langgraph.postcheck import check_answer
from ai.langgraph.prompt import build_synth_messages, format_context_compact
from ai.langgraph.router_rules import rule_route, signals
from ai.langgraph.state import TrailBlazeState
from ai.langgraph.timing import current_timings, timed


# Token usage of every LLM call made while a sink is set (see ai_service.run_query).
usage_sink: ContextVar[Optional[List[Dict[str, Any]]]] = ContextVar(
    "usage_sink", default=None)


# Set by the streaming pipeline: called the moment a paid model request is about to be sent, so a
# caller that leaves mid-call still knows the call is spent (the provider bills it either way).
started_hook: ContextVar[Optional[Any]] = ContextVar("started_hook", default=None)


def mark_llm_started() -> None:
    hook = started_hook.get()
    if hook is not None:
        hook()


def _record_usage(messages: list, response, llm=None) -> None:
    """Append this call's token counts to the active sink (chars/4 if unknown).

    `llm` is the model object that answered: the entry records its model name and, when the
    fallback answered, why.
    """
    sink = usage_sink.get()
    if sink is None:
        return
    model, reason = answering_model(llm)
    n = len(sink)
    _append_usage(sink, messages, response)
    if len(sink) > n:
        sink[-1]["model"] = model
        if reason:
            sink[-1]["fallback_reason"] = reason


def _append_usage(sink: list, messages: list, response) -> None:
    meta = getattr(response, "usage_metadata", None) or {}
    if meta.get("input_tokens") is not None:
        tin = int(meta.get("input_tokens") or 0)
        tout = int(meta.get("output_tokens") or 0)
        # Gemini/Gemma count their hidden reasoning only in the total: it is billed as output.
        if meta.get("total_tokens") is not None:
            tout = max(tout, int(meta["total_tokens"]) - tin)
        sink.append({"input_tokens": tin, "output_tokens": tout, "estimated": False})
        return
    prompt = sum(len(str(getattr(m, "content", ""))) for m in messages)
    answer = len(str(getattr(response, "content", "")))
    sink.append({"input_tokens": max(1, prompt // 4),
                 "output_tokens": max(1, answer // 4), "estimated": True})


def _get_llm():
    """The chat model from ai.llm_config, with the fallback chain when one is configured."""
    return get_chat_llm_with_fallback()


# ---------------------------------------------------------------------------
# Node 1: Router: classifies the query intent (rules first, the model only if unclear)
# ---------------------------------------------------------------------------

def rules_enabled() -> bool:
    return os.getenv("SPEED_ROUTER_RULES", "1") != "0"


def llm_route(query: str, chat_history: Optional[list]) -> Dict[str, Any]:
    """Ask the model for the route (trail, weather or both). The original router prompt."""
    llm = _get_llm()

    history_context = ""
    if chat_history:
        recent = chat_history[-4:]  # Last 2 turns
        history_context = "\n".join(
            f"{m['role'].upper()}: {m['content'][:200]}" for m in recent
        )
        history_context = f"\n\nRecent conversation:\n{history_context}\n"

    messages = [
        SystemMessage(content=(
            "You are a query classifier for a Colorado trail assistant. "
            "Classify the user query into exactly one category:\n"
            "- 'trail' if the user is asking about trail recommendations, difficulty, distance, scenery, or reviews.\n"
            "- 'weather' if the user is asking only about weather, lightning risk, or conditions.\n"
            "- 'both' if the query involves trail selection AND weather/conditions.\n"
            "Consider the conversation history to understand follow-up questions. "
            "For example, 'make it easier' after a trail recommendation is still a 'trail' query.\n"
            "Respond with ONLY one word: trail, weather, or both."
        )),
        HumanMessage(content=f"{history_context}Current query: {query}"),
    ]
    mark_llm_started()
    response = llm.invoke(messages)
    _record_usage(messages, response, llm)
    route = strip_thought(response.content).strip().lower()

    if route not in ("trail", "weather", "both"):
        route = "both"

    return {"route": route, "route_method": "model"}


def route_query(query: str, chat_history: Optional[list],
                app_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Route a question: national-park keywords and the rule router first, else the model."""
    if rules_enabled():
        hit = rule_route(query, chat_history, app_context)
    else:  # the old behavior: only the national-park keywords skip the model
        sig = signals(query)
        hit = rule_route(query, chat_history) if sig["national_park"] else None
    if hit is not None:
        return hit
    return llm_route(query, chat_history)


_NAMED = re.compile(r"\b[A-Z][a-z']{2,}")


def upgrade_weather_route(route: str, coords, query: str = "") -> str:
    """A weather question that names no place but a capitalized name ("snow on Quandary Peak")
    may be about a trail by name: search for it too, so the weather gets its coordinates.

    With a place or a map area the weather needs no trail; a general question ("weather for
    hiking") stays weather only.
    """
    named = bool(_NAMED.search(query[1:].lstrip())) if query else False
    return "both" if route == "weather" and not coords and named else route


def router_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Classify the user query: 'trail', 'weather', 'both' or 'national_park'."""
    with timed("routing"):
        out = route_query(state["user_query"], state.get("chat_history"), state.get("app_context"))
    if out.get("route") == "weather":  # graph path: the pipeline does this with its own place lookup
        _, coords = resolve_place_ctx(state["user_query"], state.get("chat_history"),
                                      state.get("app_context"))
        out = {**out, "route": upgrade_weather_route("weather", coords, state["user_query"])}
    tm = current_timings.get()
    if tm is not None:
        tm.flags["route_method"] = out.get("route_method")
    return out


# ---------------------------------------------------------------------------
# Node 2: Vector retrieval agent: searches FAISS for relevant trails
# ---------------------------------------------------------------------------

def resolve_place(query: str):
    """(place name, coords) for a place named in the query, else (None, None). Timed as geocode."""
    from ai.services.geocode import extract_place, geocode

    with timed("geocode"):
        place = extract_place(query)
        coords = geocode(place) if place else None
    return (place, coords) if coords else (None, None)


_NEAR_ME = re.compile(r"\b(?:near me|nearby|close to me|around me|close by|my location)\b", re.I)


def resolve_place_ctx(query: str, history: Optional[list] = None,
                      app_context: Optional[Dict[str, Any]] = None):
    """(place label, coords) for the question, using the conversation and the app.

    Order: a place named in the question; "near me" with a shared location; the place the
    user searched in the app; the place of the earlier turns (follow-ups only); the map area
    when it is zoomed in. (None, None) when nothing says where.
    """
    from ai.services.geocode import geocode

    place, coords = resolve_place(query)
    if coords:
        return place, coords
    app = app_context or {}
    if app.get("user_location") and _NEAR_ME.search(query):
        loc = app["user_location"]
        return "your location", (loc["lat"], loc["lng"])
    if app.get("place"):
        with timed("geocode"):
            c = geocode(app["place"])
        if c:
            return app["place"].lower(), c
    kind = ctx.followup_kind(query, bool(history))
    if kind:
        name = ctx.place_from_history(history)
        if name:
            with timed("geocode"):
                c = geocode(name)
            if c:
                return name, c
    if app.get("view"):
        cr = ctx.view_center_radius(app["view"])
        if cr:
            return "the map area", cr[0]
    return None, None


def _facts_for(docs: list) -> list:
    """Trail facts for the documents: index metadata plus what the facts provider has."""
    from ai.services.trail_facts import get_facts

    extra = get_facts([d.metadata.get("trail_id") for d in docs if d.metadata.get("trail_id")])
    return [ctx.trail_fact(d, extra.get(d.metadata.get("trail_id"))) for d in docs]


def _known_trails(faiss_index, followup: Dict[str, Any], app: Dict[str, Any]) -> list:
    """Real trails named in the conversation or the app (shown, open, saved): id and name."""
    from ai.rag.retriever import docs_for_ids

    known = [dict(t) for t in followup.get("shown") or []]
    ids = [t for t in [app.get("open_trail")] + list(app.get("saved_trail_ids") or [])
           if t and t not in {k["trail_id"] for k in known}]
    for d in docs_for_ids(faiss_index, ids):
        known.append({"trail_id": d.metadata.get("trail_id") or "", "name": d.metadata.get("name") or ""})
    return [k for k in known if k["name"]]


def vector_agent(state: TrailBlazeState, faiss_index) -> Dict[str, Any]:
    """
    Retrieve trail documents from FAISS and format them as context.
    Uses location-aware filtering when the user mentions a specific Colorado area.
    Passes source_filter/region_filter from state when set by router.
    """
    from ai.rag.retriever import docs_for_ids, mask_hidden_docs, retrieve_context, retrieve_near
    from ai.services.geography import resolve_location_managers

    t_start = time.perf_counter()
    tm = current_timings.get()
    embed_before = tm.ms.get("embedding", 0.0) if tm else 0.0
    geo_before = tm.ms.get("geocode", 0.0) if tm else 0.0

    source_filter = state.get("source_filter")
    region_filter = state.get("region_filter")
    raw_query = state["user_query"]
    history = state.get("chat_history") or []
    app = state.get("app_context") or {}
    followup = state.get("followup") or ctx.resolve_followup(raw_query, history, app)
    query = followup.get("query") or raw_query  # a refinement is searched with the earlier question
    extra: Dict[str, Any] = {"followup": followup}
    docs = None
    notice = ""

    # A follow-up about a trail already shown or open: that trail, no search needed.
    if followup.get("target_ids"):
        docs = docs_for_ids(faiss_index, followup["target_ids"]) or None

    # Place-aware path: geocode the named place (the pipeline may already have) and
    # restrict to nearby trails
    place, coords = state.get("place_name"), state.get("place_coords")
    if docs is None and not coords:
        place, coords = resolve_place_ctx(raw_query, history, app)
    if docs is None and coords:
        radius_mi = 25
        if place == "the map area" and app.get("view"):
            radius_mi = (ctx.view_center_radius(app["view"]) or (None, 25))[1]
        docs = retrieve_near(
            faiss_index, query, coords, radius_mi=radius_mi, pool=50, top_k=3,
            place_name=place.title(),
            filters={"source_filter": source_filter, "region_filter": region_filter},
        )
        extra.update({"place_name": place, "place_coords": coords})
        if docs:
            radius = docs[0].metadata.get("place_radius_mi", 25)
            extra["place_radius_mi"] = radius
            extra["place_no_nearby"] = False
            notice = f"Trails below are within {radius:g} miles of {place.title()}.\n\n"
        else:
            docs = None
            extra["place_no_nearby"] = True
            notice = (
                f"No trails were found near {place.title()}; "
                "the trails below are general matches elsewhere.\n\n"
            )

    if docs is None:
        # If router set explicit filters (e.g. national_park), use those
        if source_filter or region_filter:
            docs = retrieve_context(
                faiss_index, query, top_k=3,
                source_filter=source_filter,
                region_filter=region_filter,
            )
        else:
            # Existing location_managers path
            location_managers = resolve_location_managers(query)
            docs = retrieve_context(
                faiss_index, query, top_k=3,
                location_managers=location_managers if location_managers else None,
            )
    facts = _facts_for(docs)
    # Low-confidence trails: the model gets no length/elevation as facts, not even from the index text.
    docs = mask_hidden_docs(docs, {f["trail_id"]: f["hidden_fields"] for f in facts
                                   if f.get("hidden_fields")})
    context = notice + format_context_compact(docs)
    # A refinement or an unclear "it" keeps the trails already shown in view: their facts go
    # in too (marked as shown earlier) so the answer can compare or restate them correctly.
    if followup.get("kind") in ("refine", "pronoun") and not followup.get("target_ids"):
        have = {d.metadata.get("trail_id") for d in docs}
        earlier = [d for d in docs_for_ids(faiss_index, [t["trail_id"] for t in followup.get("shown") or []
                                                         if t.get("trail_id")])
                   if d.metadata.get("trail_id") not in have][:3]
        for f in _facts_for(earlier):
            f["earlier"] = True
            facts.append(f)
    extra["trail_facts"] = facts
    extra["known_trails"] = _known_trails(faiss_index, followup, app)
    extra["notice"] = notice
    if tm is not None:
        spent = time.perf_counter() - t_start
        spent -= (tm.ms.get("embedding", 0.0) - embed_before) / 1000.0
        spent -= (tm.ms.get("geocode", 0.0) - geo_before) / 1000.0
        tm.add("retrieval", max(0.0, spent))
    return {"retrieved_docs": docs, "trail_context": context, **extra}


# ---------------------------------------------------------------------------
# Node 3: Weather agent: live weather from Open-Meteo (one cached call)
# ---------------------------------------------------------------------------

def weather_context_for(query: str, place_name: Optional[str], place_coords,
                        docs: Optional[list]) -> Dict[str, Any]:
    """Weather text for the place (else the first retrieved trail's area, else the query)."""
    from ai.services.weather import fetch_weather, fetch_weather_bundle

    with timed("weather"):
        weather_data, forecast_text, cache_hit = None, "", False
        location_name = "Central Colorado"
        coords = place_coords
        if coords:
            location_name = (place_name or "trail area").title()
        else:
            for doc in docs or []:
                lat, lng = doc.metadata.get("lat"), doc.metadata.get("lng")
                if lat and lng:
                    coords = (lat, lng)
                    location_name = doc.metadata.get("nearby_city", "") or "trail area"
                    break
        if coords:
            weather_data, forecast_text, cache_hit = fetch_weather_bundle(
                coords[0], coords[1], location_name)
        if weather_data is None:  # no known place: parse a location from the question
            weather_data = fetch_weather(query)
    tm = current_timings.get()
    if tm is not None:
        tm.flags["weather_cache_hit"] = cache_hit
        if "error" in weather_data:
            tm.flags["weather_error"] = True

    summary = weather_data.get("summary", "Weather data unavailable.")
    if "error" in weather_data:
        return {"weather_context": summary}
    details = [summary]
    if weather_data.get("safety_notes"):
        details.append("Safety alerts: " + " | ".join(weather_data["safety_notes"]))
    if forecast_text:
        details.append(forecast_text)
    return {"weather_context": "\n".join(details)}


def weather_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Fetch live weather; uses the named place, else the retrieved trails' area."""
    name, coords = state.get("place_name"), state.get("place_coords")
    if not coords and not state.get("retrieved_docs"):
        name, coords = resolve_place_ctx(
            state["user_query"], state.get("chat_history"), state.get("app_context"))
    return weather_context_for(state["user_query"], name, coords, state.get("retrieved_docs"))


# ---------------------------------------------------------------------------
# Node 4: Synthesizer: combines all context into a final answer
# ---------------------------------------------------------------------------

def _context_block(state: TrailBlazeState) -> str:
    history = state.get("chat_history") or []
    app = state.get("app_context") or {}
    route = state.get("route") or "trail"
    query = state["user_query"]
    followup = state.get("followup")
    if followup is None:
        followup = ctx.resolve_followup(query, history, app)
    facts = state.get("trail_facts")
    if facts is None:  # a caller that did not go through vector_agent: build from the documents
        facts = _facts_for(state.get("retrieved_docs") or [])
    day = ctx.day_asked(query)
    names = {k["trail_id"]: k["name"] for k in state.get("known_trails") or [] if k.get("trail_id")}
    names.update({f["trail_id"]: f["name"] for f in facts if f.get("trail_id")})
    have_place = bool(state.get("place_coords") or app.get("place") or
                      (app.get("view") and ctx.view_center_radius(app["view"])))
    have_ref = bool(followup.get("target_ids") or followup.get("shown") or app.get("open_trail")
                    or ctx.names_a_trail(query, facts))
    diff_known = bool(app.get("filters", {}).get("difficulty")) or bool(
        re.search(r"\b(?:easy|easier|moderate|hard|harder|difficult|beginner|strenuous|challenging|kids)\b",
                  query.lower()))
    missing = ctx.missing_details(query, route, have_place, have_ref, diff_known, day)
    return ctx.build_context_block(
        query=query, history=history, followup=followup, app=app, facts=facts, names=names,
        weather_context=state.get("weather_context", ""), day=day, missing=missing,
        notice=state.get("notice", ""), route=route)


def synth_messages(state: TrailBlazeState) -> list:
    return build_synth_messages(
        state["user_query"], state.get("trail_context", ""), state.get("weather_context", ""),
        state.get("chat_history", []), state.get("language", "en"),
        context_block=_context_block(state))


def finalize_answer(state: TrailBlazeState, raw: str) -> Dict[str, Any]:
    """Strip a <thought> block, run the post-check, and return the state update.

    The checked text is the answer: it is what the user finally sees and what is saved.
    `trail_refs` are the context trails the checked answer names, for the trail cards.
    """
    text = strip_thought(raw)
    checked, report = check_answer(text, state.get("trail_facts") or [], state.get("known_trails"))
    mentioned = report.pop("mentioned", [])
    refs = [{"trail_id": f.get("trail_id") or None, "source": f.get("source"), "name": f["name"],
             "difficulty": f.get("difficulty"), "length_miles": f.get("miles"),
             "hidden_fields": f.get("hidden_fields") or [],
             "location": f.get("location") or "", "nearby_city": f.get("nearby_city") or "",
             "distance_from_place_mi": f.get("distance_from_place_mi")} for f in mentioned]
    report["raw_answer"] = text
    return {"answer": checked, "trail_refs": refs, "postcheck": report,
            "trail_ids": [r["trail_id"] for r in refs if r["trail_id"]]}


def synthesizer_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Synthesize a final grounded answer from trail and weather context (not streamed)."""
    llm = _get_llm()
    messages = synth_messages(state)
    with timed("synthesis"):
        response = llm.invoke(messages)
    _record_usage(messages, response, llm)
    return finalize_answer(state, response.content)
