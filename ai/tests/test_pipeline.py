"""The streaming pipeline: order of steps, weather alongside retrieval, timings, smaller prompt."""

import threading
import time

from langchain_core.documents import Document
from langchain_core.messages import AIMessage, AIMessageChunk

from ai.langgraph import agents, pipeline
from ai.langgraph.prompt import build_synth_messages, format_context_compact
from ai.langgraph.timing import Timings, log_line, record, timed, current_timings
from ai.rag.retriever import format_context


class Model:
    def invoke(self, messages):
        return AIMessage(content="trail")

    def stream(self, messages):
        for w in ["Try ", "Mesa ", "Trail."]:
            yield AIMessageChunk(content=w)
        yield AIMessageChunk(content="", usage_metadata={"input_tokens": 5, "output_tokens": 3, "total_tokens": 8})


def doc(**meta):
    base = {"name": "Mesa Trail", "location": "Boulder", "difficulty": "easy", "distance_miles": 3.9,
            "elevation_gain_ft": 700, "source": "COTREX", "manager": "City of Boulder", "region": "Front Range",
            "nearby_city": "Boulder", "dogs": "yes"}
    base.update(meta)
    text = ("Mesa Trail is a Colorado trail. Located in Boulder area. Trail type: Trail. Surface: dirt. "
            "Difficulty: easy. Length: 3.9 miles. Elevation gain: 700 ft. Hiking: yes. Biking: no. "
            "Dogs: yes. Managed by: City of Boulder. User reviews: - Lovely views. - Busy on weekends.")
    return Document(page_content=text, metadata=base)


def run(query, history=None):
    return list(pipeline.stream_pipeline(object(), query, history or [], "en"))


def stub(monkeypatch, vector_s=0.0, weather_s=0.0, log=None):
    log = log if log is not None else []

    def vector(state, faiss_index):
        log.append(("vector_start", time.perf_counter()))
        time.sleep(vector_s)
        log.append(("vector_end", time.perf_counter()))
        return {"retrieved_docs": [doc()], "trail_context": format_context_compact([doc()])}

    def weather(query, name, coords, docs):
        log.append(("weather_start", time.perf_counter()))
        time.sleep(weather_s)
        log.append(("weather_end", time.perf_counter()))
        return {"weather_context": "Sunny, 70F"}

    monkeypatch.setattr(agents, "vector_agent", vector)
    monkeypatch.setattr(agents, "weather_context_for", weather)
    monkeypatch.setattr(agents, "_get_llm", lambda: Model())
    return log


def test_events_in_order_and_final_result(monkeypatch):
    stub(monkeypatch)
    events = run("Easy hikes near Boulder")
    kinds = [e["type"] for e in events]
    assert kinds[0] == "status" and kinds[-1] == "final" and kinds.count("delta") == 3
    result = events[-1]["result"]
    assert result["answer"] == "Try Mesa Trail." and result["route"] == "trail"
    assert result["route_method"] == "rule" and [
        {k: v for k, v in c.items() if k != "model"} for c in result["llm_usage"]] == [
        {"input_tokens": 5, "output_tokens": 3, "estimated": False}]  # each call also names its model
    t = result["timings"]
    assert {"routing", "geocode", "synthesis_first", "synthesis", "total"} <= set(t)
    assert t["synthesis_first"] <= t["synthesis"] <= t["total"]


def test_weather_runs_alongside_retrieval_when_the_place_is_known(monkeypatch):
    log = stub(monkeypatch, vector_s=0.3, weather_s=0.3)
    t0 = time.perf_counter()
    run("Easy hike near Boulder and what is the forecast?")
    elapsed = time.perf_counter() - t0
    names = [n for n, _ in log]
    assert names.index("weather_start") < names.index("vector_end")  # overlapped
    assert elapsed < 0.55


def test_weather_follows_retrieval_when_no_place_is_known(monkeypatch):
    log = stub(monkeypatch, vector_s=0.2, weather_s=0.2)
    run("Best hikes with a forecast check")
    names = [n for n, _ in log]
    assert names.index("weather_start") > names.index("vector_end")  # weather needs the trails' area


def test_weather_route_skips_retrieval(monkeypatch):
    log = stub(monkeypatch)
    events = run("Will it rain in Boulder today?")
    assert events[-1]["result"]["route"] == "weather"
    assert [n for n, _ in log] == ["weather_start", "weather_end"]


def test_cancel_stops_the_stream_quietly(monkeypatch):
    stub(monkeypatch)
    cancel = threading.Event()
    gen = pipeline.stream_pipeline(object(), "Easy hikes near Boulder", [], "en", cancel)
    next(gen)
    cancel.set()
    try:
        list(gen)
        raised = False
    except pipeline.StreamCancelled:
        raised = True
    assert raised


def test_error_carries_what_was_spent(monkeypatch):
    stub(monkeypatch)

    class Broken(Model):
        def stream(self, messages):
            yield AIMessageChunk(content="Half ")
            raise ConnectionError("cut")

    monkeypatch.setattr(agents, "_get_llm", lambda: Broken())
    gen = pipeline.stream_pipeline(object(), "Easy hikes near Boulder", [], "en")
    seen = []
    try:
        for ev in gen:
            seen.append(ev["type"])
    except ConnectionError as exc:
        assert exc.llm_output is True and exc.llm_usage == [] and "routing" in exc.timings
    assert "delta" in seen and "final" not in seen


def test_timings_record_only_inside_a_request():
    record("routing", 1.0)  # no active timings: ignored
    tm = Timings()
    token = current_timings.set(tm)
    try:
        with timed("weather"):
            time.sleep(0.01)
        record("weather", 0.5)
    finally:
        current_timings.reset(token)
    assert tm.as_dict()["weather"] >= 500
    line = log_line("trail", "rule", False, "ok", {"routing": 1.2, "total": 99.0})
    assert line == "ai_timing route=trail router=rule cached=0 outcome=ok routing=1ms total=99ms"


def test_compact_context_is_smaller_and_keeps_the_grounding_facts():
    docs = [doc(), doc(name="Chautauqua Trail", distance_miles=None)]
    old, new = format_context(docs), format_context_compact(docs)
    assert len(new) < len(old) * 0.75
    assert "Trail 1: Mesa Trail" in new and "Difficulty: easy" in new
    assert "Distance: 3.9 miles" in new and "Elevation Gain: 700 ft" in new
    assert "Distance: not listed" in new  # never "None miles"
    assert "Lovely views" not in new and "Lovely views" not in old  # synthetic reviews (CR-06)
    assert "Details:" not in new


def test_prompt_keeps_rules_and_trims_history():
    history = [{"role": "user", "content": "q" * 900}] + [
        {"role": "assistant", "content": "a" * 2000}, {"role": "user", "content": "more"},
        {"role": "assistant", "content": "b" * 2000}, {"role": "user", "content": "again"}]
    msgs = build_synth_messages("make it easier", "Trail 1: X", "Sunny", history, "es")
    system = msgs[0].content
    for needle in ("ONLY recommend trails", "EXACT name", "never contradict", "WARN", "Spanish"):
        assert needle in system
    assert len(msgs) == 1 + 4 + 1  # system, last four history messages, the question
    assert all(len(m.content) <= 500 for m in msgs[1:-1])
    assert "TRAIL INFORMATION:\nTrail 1: X" in msgs[-1].content and "WEATHER CONTEXT:\nSunny" in msgs[-1].content
