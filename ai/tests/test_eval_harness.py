"""The eval set and the model-comparison harness (dry run: fakes only, no model or network cost)."""

import importlib.util
import json
import os
from pathlib import Path

import pytest
from langchain_core.documents import Document

from ai.eval.fakes import FakeAgentModel, KeywordIndex
from ai.services import trail_facts

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("eval_models", ROOT / "scripts" / "eval_models.py")
em = importlib.util.module_from_spec(spec)
spec.loader.exec_module(em)

SET = json.loads((ROOT / "ai" / "eval" / "eval_questions.json").read_text())["questions"]
BENCH = json.loads((ROOT / "ai" / "eval" / "speed_questions.json").read_text())["questions"]


def test_eval_set_composition():
    cats = {}
    for q in SET:
        cats[q["category"]] = cats.get(q["category"], 0) + 1
    assert len(SET) == 30 and len({q["id"] for q in SET}) == 30
    assert cats["follow_up"] == 10
    assert sum(1 for q in SET if q["behavior"] == "clarify") == 5
    assert sum(1 for q in SET if q["behavior"] == "refuse") == 5
    assert cats["weather"] + cats["closure"] >= 8
    assert {q["behavior"] for q in SET} == {"answer", "clarify", "refuse"}


def test_eval_set_is_well_formed_and_does_not_reuse_bench_questions():
    bench = {q["query"].strip().lower() for q in BENCH}
    for q in SET:
        assert q["query"].strip().lower() not in bench
        assert q["selection"], q["id"]                         # how the expected ids were chosen
        if q["category"] == "follow_up":
            assert q["history"][-1]["role"] == "assistant" and q["history"][-1]["trails"]
            assert q.get("resolve_to") or q["expected_trail_ids"]
        if q["behavior"] in ("clarify", "refuse"):
            assert q["expected_trail_ids"] == []
        for tid in q["expected_trail_ids"]:
            assert ":" in tid


def test_eval_set_ids_exist_in_the_local_trails_collection():
    from pymongo import MongoClient
    try:
        db = MongoClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)["trailblaze"]
        if db.trails.estimated_document_count() < 1000:
            pytest.skip("full local trails collection not available")
    except Exception:
        pytest.skip("local MongoDB not reachable")
    ids = set()
    for q in SET:
        ids.update(q["expected_trail_ids"])
        ids.update(t["trail_id"] for m in q.get("history", []) for t in m.get("trails", []))
        ids.update((q.get("app_context") or {}).get("saved_trail_ids", []))
    found = {t["trail_id"] for t in db.trails.find({"trail_id": {"$in": sorted(ids)}}, {"trail_id": 1})}
    assert ids - found == set()


NAMES = {"osm:17022646": "Grays Peak Trail", "osm:439263842": "Quandary Peak Trail",
         "osm:159737337": "Hanging Lake Trail", "osm:6157510": "Horsetooth Rock Trail",
         "osm:218153569": "Mount Bierstadt Trail"}


def docs_for_set():
    """A small index holding every trail the eval set mentions, so the dry run needs no database."""
    out = {}
    for q in SET:
        for m in q.get("history", []):
            for t in m.get("trails", []):
                out[t["trail_id"]] = t["name"]
        for tid in q["expected_trail_ids"] + list((q.get("app_context") or {}).get("saved_trail_ids", [])):
            out.setdefault(tid, NAMES.get(tid) or "Trail " + tid.split(":")[1])
    return [Document(page_content=n, metadata={
        "trail_id": tid, "name": n, "location": "Boulder", "difficulty": "easy", "distance_miles": 2.0,
        "elevation_gain_ft": 100, "source": "cotrex", "manager": "County", "region": "Boulder",
        "lat": 40.0, "lng": -105.27, "dogs": "yes"}) for tid, n in out.items()]


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    trail_facts.set_provider(lambda ids: {})
    import requests
    from ai.eval.fakes import fake_requests_get
    monkeypatch.setattr(requests, "get", fake_requests_get)
    yield
    trail_facts.set_provider(None)
    from ai.services import geocode, weather
    weather._weather_cache.clear()
    geocode._cache.clear()


def test_dry_run_scores_every_model_with_no_cost_and_no_network():
    models = em.parse_models("openai:gpt-6-luna,gemini:gemma-4-31b-it")
    qs = em.load_questions()
    res = em.run_models(models, qs, KeywordIndex(docs_for_set()), dry_run=True, max_usd=0.5)
    assert [r["aggregate"]["model"] for r in res] == ["openai:gpt-6-luna", "gemini:gemma-4-31b-it"]
    for r in res:
        a = r["aggregate"]
        assert a["questions"] == 30 and a["errors"] == 0
        assert a["clarified"] == [5, 5] and a["refused_ok"] == [5, 5] and a["false_clarify"][0] == 0
        assert a["followup_resolved"][1] == 10 and a["followup_resolved"][0] >= 8
        assert a["grounded_rate"] == 1.0 and a["invented_total"] == 0
        assert a["ttft_p50_s"] is not None and a["full_p95_s"] >= a["full_p50_s"]
        assert a["input_tokens"] > 0 and a["output_tokens"] > 0
    assert res[1]["aggregate"]["cost_usd"] == 0.0 and res[0]["aggregate"]["cost_usd"] > 0  # gemma is free


def test_grounding_counts_invented_trails_and_fixes_before_they_are_fixed():
    models = em.parse_models("openai:gpt-6-luna")
    qs = em.load_questions(limit=10)
    res = em.run_models(models, qs, KeywordIndex(docs_for_set()), dry_run=True, max_usd=0.5,
                        fake_factory=lambda: FakeAgentModel(invent=True))
    a = res[0]["aggregate"]
    assert a["invented_total"] >= 1 and a["grounded_rate"] < 1.0 and a["answers_fixed"] >= 1
    for r in res[0]["questions"]:
        assert "Phantom" not in r.get("answer", "")            # what would be saved is the fixed text


def test_limit_spreads_questions_across_categories():
    qs = em.load_questions(limit=6)
    assert len(qs) == 6 and len({q["category"] for q in qs}) >= 4


def test_outputs_are_a_json_file_and_a_markdown_table(tmp_path):
    models = em.parse_models("gemini:gemma-4-31b-it")
    qs = em.load_questions(limit=4)
    res = em.run_models(models, qs, KeywordIndex(docs_for_set()), dry_run=True, max_usd=0.5)
    est = em.estimate_max_usd(models, len(qs), "keyword")
    report = em.build_report(res, models, qs, dry_run=True, retriever="keyword", estimate=est,
                             max_usd=0.5, started="now")
    paths = em.write_outputs(report, tmp_path / "out")
    assert sorted(p.suffix for p in paths) == [".json", ".md"]
    data = json.loads(paths[0].read_text())
    assert data["mode"] == "dry-run" and data["results"][0]["questions"][0]["id"]
    md = paths[1].read_text()
    assert "| Metric | gemini:gemma-4-31b-it |" in md and "Cost per 1,000 questions" in md


def test_cli_dry_run_end_to_end(tmp_path, capsys):
    db = os.getenv("TEST_MONGO_DB_NAME", "trailblaze_speed_test")
    code = em.main(["--dry-run", "--limit", "3", "--models", "openai:gpt-6-luna", "--mongo-db", db,
                    "--out", str(tmp_path)])
    out = capsys.readouterr().out
    assert code == 0 and "estimated max spend" in out and list(tmp_path.glob("eval-dry-*.md"))


def test_estimate_is_printed_and_a_run_above_the_cap_is_refused(capsys):
    code = em.main(["--models", em.DEFAULT_MODELS, "--max-usd", "0.01"])
    out = capsys.readouterr().out
    assert code == 2 and "REFUSING" in out and "total estimated max spend" in out
    est = em.estimate_max_usd(em.parse_models(em.DEFAULT_MODELS), 30, "faiss")
    assert 0 < est["total_max_usd"] < em.DEFAULT_MAX_USD                # the default cap allows the full set
    assert em.DEFAULT_MAX_USD == 0.50


def test_bad_model_spec_is_rejected():
    with pytest.raises(SystemExit):
        em.parse_models("gpt-6-luna")
    with pytest.raises(SystemExit):
        em.parse_models("mistral:large")


# ---- throttle and retry ----------------------------------------------------------------

class Rate(Exception):
    status_code = 429


class Flaky:
    def __init__(self, fails, exc=None):
        self.fails, self.calls, self.exc = fails, 0, exc or Rate("429 Too Many Requests")

    def invoke(self, messages):
        self.calls += 1
        if self.calls <= self.fails:
            raise self.exc
        return "ok"

    def stream(self, messages):
        self.calls += 1
        if self.calls <= self.fails:
            raise self.exc
        yield "a"
        yield "b"


def test_limiter_spaces_calls_to_the_free_tier_rate():
    slept = []
    now = [0.0]
    lim = em.Limiter(10, sleep=lambda s: (slept.append(s), now.__setitem__(0, now[0] + s)), clock=lambda: now[0])
    waits = [lim.wait() for _ in range(3)]
    assert waits[0] == 0 and waits[1] == pytest.approx(6.0) and waits[2] == pytest.approx(6.0)


def test_429_is_retried_with_backoff_and_the_wait_is_not_counted_as_latency():
    slept, waited = [], em.Waited()
    llm = em.ThrottledLLM(Flaky(2), em.Limiter(0), waited, sleep=slept.append, backoff=(1.0, 2.0, 4.0))
    assert llm.invoke([]) == "ok" and slept == [1.0, 2.0] and waited.s == 3.0
    s = em.ThrottledLLM(Flaky(1), em.Limiter(0), em.Waited(), sleep=slept.append, backoff=(1.0,))
    assert list(s.stream([])) == ["a", "b"]


def test_persistent_429_gives_up_and_no_credit_stops_at_once():
    llm = em.ThrottledLLM(Flaky(99), em.Limiter(0), em.Waited(), sleep=lambda s: None, backoff=(1.0, 1.0))
    with pytest.raises(Rate):
        llm.invoke([])
    broke = Flaky(99, exc=Rate("Error code: 429 - You have no credits remaining"))
    llm2 = em.ThrottledLLM(broke, em.Limiter(0), em.Waited(), sleep=lambda s: None)
    with pytest.raises(em.QuotaExhausted):
        llm2.invoke([])
    assert broke.calls == 1


def test_two_failures_in_a_row_stop_a_model():
    class Boom(FakeAgentModel):
        def stream(self, messages):
            raise RuntimeError("boom")
            yield

        def invoke(self, messages):
            raise RuntimeError("boom")

    res = em.run_models(em.parse_models("openai:gpt-6-luna"), em.load_questions(), KeywordIndex(docs_for_set()),
                        dry_run=True, max_usd=0.5, fake_factory=Boom)
    assert res[0]["aggregate"]["errors"] == 2 and "2 failures" in res[0]["aggregate"]["stopped"]
