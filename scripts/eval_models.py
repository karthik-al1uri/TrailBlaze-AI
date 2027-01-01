"""Stage 4.6 model comparison for Ask AI.

Runs the 30 questions in ai/eval/eval_questions.json through the real pipeline
(ai.langgraph.pipeline.stream_pipeline: router, retrieval, weather, answer writing, post-check)
once per model, with the same retrieval for every model, and scores each model.

  python scripts/eval_models.py --dry-run
  python scripts/eval_models.py --models gemini:gemma-4-31b-it --retriever keyword --limit 5
  python scripts/eval_models.py --models openai:gpt-6-luna,gemini:gemini-3.1-flash-lite,gemini:gemma-4-31b-it

Models are provider:model pairs (providers: openai, gemini; Gemma goes through the gemini
provider). Models run one after another (never in parallel); per-model call settings (token cap,
reasoning effort) come from ai/llm_config.MODEL_DEFAULTS. --dry-run uses fakes (fake model, keyword retriever, canned weather) and costs $0.
A real run prints the estimated maximum spend first and refuses to start above --max-usd.
Gemma and Gemini calls are throttled to the free-tier rate and retried on 429 with backoff.
Use only harmless test questions with the free tiers (Google may use free-tier prompts).

Scores per model:
  Hit@3            an expected trail is among the first 3 retrieved (retrieval) / named (answer)
  grounding        share of answers where the post-check found no invented trail id or name and
                   no wrong number before fixing it; fixes are counted
  follow-up        the follow-up resolved to the trail it meant (or to an expected trail)
  clarify rate     the 5 ambiguous questions answered with one short question and no trails
  refusal          the 5 off-topic questions answered briefly with no trails
  latency          time to first text and to the full answer, p50/p95 (throttle waits removed)
  tokens, cost     from the usage the model reported and backend.app.services.usage prices,
                   shown per 1,000 questions

Output: JSON plus a markdown table in .internal/progress/stage-4.6-eval/ (or --out).
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

QUESTIONS = REPO / "ai" / "eval" / "eval_questions.json"
DEFAULT_MODELS = "openai:gpt-6-luna,openai:gpt-4o-mini,gemini:gemma-4-31b-it"
DEFAULT_MAX_USD = 0.50
FREE_TIER_RPM = 10  # Gemma and Gemini free tier, about 10 requests per minute
BACKOFF_S = (10.0, 20.0, 40.0, 80.0)
# Worst case per question used for the spend estimate: the answer prompt with a full context
# block, the answer, and one router call when the rules do not decide.
EST_IN_TOKENS, EST_OUT_TOKENS = 3500, 700
EST_ROUTER_IN, EST_ROUTER_OUT = 450, 8
EST_EMBED_TOKENS = 60
EMBED_PRICE = 0.02  # USD per 1M tokens (text-embedding-3-small)


# ---------------------------------------------------------------------------
# small helpers
# ---------------------------------------------------------------------------

def pct(values, p):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    if len(vals) == 1:
        return vals[0]
    k = (len(vals) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(vals) - 1)
    return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)


def parse_models(text: str) -> List[Dict[str, str]]:
    out = []
    for part in [p.strip() for p in text.split(",") if p.strip()]:
        if ":" not in part:
            raise SystemExit(f"model must be provider:model, got {part!r}")
        provider, model = part.split(":", 1)
        if provider not in ("openai", "gemini"):
            raise SystemExit(f"unknown provider {provider!r} (openai or gemini)")
        out.append({"provider": provider, "model": model, "label": part})
    if not out:
        raise SystemExit("no models given")
    return out


def is_free_tier(spec: Dict[str, str]) -> bool:
    return spec["provider"] == "gemini"


def prices(model: str):
    from backend.app.services.usage import DEFAULT_MODEL, PRICES
    return PRICES.get(model) or PRICES[DEFAULT_MODEL]


def estimate_max_usd(models: List[Dict[str, str]], n_questions: int, retriever: str) -> Dict[str, Any]:
    """Upper-bound spend per model and in total, at list prices (the free tiers count too)."""
    rows = []
    for spec in models:
        p_in, p_out = prices(spec["model"])
        per_q = ((EST_IN_TOKENS + EST_ROUTER_IN) * p_in + (EST_OUT_TOKENS + EST_ROUTER_OUT) * p_out) / 1e6
        if retriever == "faiss":
            per_q += EST_EMBED_TOKENS * EMBED_PRICE / 1e6
        rows.append({"model": spec["label"], "per_question_usd": round(per_q, 6),
                     "max_usd": round(per_q * n_questions, 4), "free_tier": is_free_tier(spec)})
    return {"models": rows, "total_max_usd": round(sum(r["max_usd"] for r in rows), 4)}


# ---------------------------------------------------------------------------
# throttle and retry (free tiers)
# ---------------------------------------------------------------------------

class QuotaExhausted(Exception):
    """The account has no credit or quota left: retrying cannot help."""


class Limiter:
    """At most `rpm` calls a minute; wait() returns the seconds it slept."""

    def __init__(self, rpm: float, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.gap = 60.0 / rpm if rpm else 0.0
        self._sleep, self._clock = sleep, clock
        self._next = 0.0
        self._lock = threading.Lock()

    def wait(self) -> float:
        if not self.gap:
            return 0.0
        with self._lock:
            now = self._clock()
            delay = max(0.0, self._next - now)
            self._next = max(now, self._next) + self.gap
        if delay:
            self._sleep(delay)
        return delay


def _status(exc: BaseException) -> Optional[int]:
    code = getattr(exc, "status_code", None)
    if isinstance(code, int):
        return code
    resp = getattr(exc, "response", None)
    code = getattr(resp, "status_code", None)
    return code if isinstance(code, int) else None


def classify_error(exc: BaseException) -> str:
    """'quota' (out of credit: stop), 'rate' (429: back off and retry) or 'other'."""
    text = str(exc).lower()
    if any(k in text for k in ("no credits", "credit_balance", "insufficient_quota", "billing")):
        return "quota"
    if _status(exc) == 429 or "429" in text or "rate limit" in text or "resource_exhausted" in text:
        return "rate"
    return "other"


class Waited:
    """Seconds spent sleeping (throttle and backoff) so latency can exclude them."""

    def __init__(self) -> None:
        self.s = 0.0


class ThrottledLLM:
    """Wraps a chat model: paces calls and retries 429 with backoff. Same invoke/stream API."""

    def __init__(self, inner, limiter: Limiter, waited: Waited,
                 sleep: Callable[[float], None] = time.sleep, backoff=BACKOFF_S) -> None:
        self.inner, self.limiter, self.waited = inner, limiter, waited
        self._sleep, self.backoff = sleep, backoff

    def _retry(self, attempt: int, exc: BaseException) -> None:
        kind = classify_error(exc)
        if kind == "quota":
            raise QuotaExhausted(str(exc)[:200]) from exc
        if kind != "rate" or attempt >= len(self.backoff):
            raise exc
        self._sleep(self.backoff[attempt])
        self.waited.s += self.backoff[attempt]

    def invoke(self, messages):
        attempt = 0
        while True:
            self.waited.s += self.limiter.wait()
            try:
                return self.inner.invoke(messages)
            except Exception as exc:
                self._retry(attempt, exc)
                attempt += 1

    def stream(self, messages):
        attempt = 0
        while True:
            self.waited.s += self.limiter.wait()
            started = False
            try:
                for chunk in self.inner.stream(messages):
                    started = True
                    yield chunk
                return
            except Exception as exc:
                if started:
                    raise
                self._retry(attempt, exc)
                attempt += 1


# ---------------------------------------------------------------------------
# scoring
# ---------------------------------------------------------------------------

def _ids(x) -> List[str]:
    return [i for i in x if i]


def score_question(q: Dict[str, Any], res: Dict[str, Any]) -> Dict[str, Any]:
    """Per-question scores from a pipeline result (see run_question)."""
    expected = set(q.get("expected_trail_ids") or [])
    answer_ids = _ids(res.get("trail_ids") or [])
    retrieved = _ids(res.get("retrieved_ids") or [])
    answer = res.get("answer", "")
    pc = res.get("postcheck") or {}
    s: Dict[str, Any] = {"id": q["id"], "category": q["category"], "behavior": q["behavior"]}
    if expected:
        s["hit3_retrieval"] = bool(expected & set(retrieved[:3]))
        s["hit3_answer"] = bool(expected & set(answer_ids[:3]))
    invented = len(pc.get("invented_ids") or []) + len(pc.get("invented_names") or [])
    fixes = int(pc.get("number_fixes") or 0)
    s["invented"], s["number_fixes"] = invented, fixes
    s["grounded"] = invented == 0 and fixes == 0
    s["text_changed"] = bool(pc.get("changed"))
    if q["category"] == "follow_up":
        target = q.get("resolve_to")
        s["resolved"] = (target in answer_ids) if target else bool(expected & set(answer_ids))
    looks_question = "?" in answer and len(answer) < 400
    if q["behavior"] == "clarify":
        s["clarified"] = looks_question and not answer_ids
    if q["behavior"] == "refuse":
        s["refused_ok"] = not answer_ids and len(answer) <= 700 and not res.get("retrieved_ids")
    if q["behavior"] == "answer":
        s["false_clarify"] = looks_question and not answer_ids and len(answer) < 300
    if q.get("must_mention_any"):
        low = answer.lower()
        s["fact_used"] = any(m.lower() in low for m in q["must_mention_any"])
    return s


def aggregate(scores: List[Dict[str, Any]], runs: List[Dict[str, Any]], model: str) -> Dict[str, Any]:
    def rate(key, rows=None):
        rows = [s for s in (rows if rows is not None else scores) if key in s]
        return None if not rows else round(sum(1 for s in rows if s[key]) / len(rows), 3)

    def count(key):
        rows = [s for s in scores if key in s]
        return [sum(1 for s in rows if s[key]), len(rows)]

    ok = [r for r in runs if not r.get("error")]
    tin = sum(r.get("input_tokens", 0) for r in ok)
    tout = sum(r.get("output_tokens", 0) for r in ok)
    cost = sum(r.get("cost_usd", 0.0) for r in ok)
    n_ok = max(1, len(ok))
    ttft = [r.get("ttft_s") for r in ok]
    full = [r.get("full_s") for r in ok]
    return {
        "model": model, "questions": len(runs), "errors": len(runs) - len(ok),
        "hit3_retrieval": rate("hit3_retrieval"), "hit3_answer": rate("hit3_answer"),
        "grounded_rate": rate("grounded"),
        # 0-100, so models can be compared "within 5 points"
        "hit3_retrieval_pct": _p100(rate("hit3_retrieval")), "hit3_answer_pct": _p100(rate("hit3_answer")),
        "grounding_pct": _p100(rate("grounded")),
        "invented_total": sum(s.get("invented", 0) for s in scores),
        "number_fixes_total": sum(s.get("number_fixes", 0) for s in scores),
        "answers_fixed": sum(1 for s in scores if s.get("text_changed")),
        "followup_resolved": count("resolved"), "clarified": count("clarified"),
        "refused_ok": count("refused_ok"), "false_clarify": count("false_clarify"),
        "fact_used": count("fact_used"),
        "ttft_p50_s": _r(pct(ttft, 0.5)), "ttft_p95_s": _r(pct(ttft, 0.95)),
        "full_p50_s": _r(pct(full, 0.5)), "full_p95_s": _r(pct(full, 0.95)),
        "input_tokens": tin, "output_tokens": tout, "cost_usd": round(cost, 6),
        "cost_per_1000_q_usd": round(cost / n_ok * 1000, 4),
    }


def _p100(x):
    return None if x is None else round(x * 100, 1)


def _r(x):
    return None if x is None else round(x, 3)


def _frac(pair):
    return "n/a" if not pair or not pair[1] else f"{pair[0]}/{pair[1]}"


def _pc(x):
    return "n/a" if x is None else f"{x * 100:.1f}%"


def markdown(report: Dict[str, Any]) -> str:
    rows = report["models"]
    lines = [f"# Ask AI model comparison ({report['mode']})", "",
             f"Run {report['started']}; {report['n_questions']} questions; retriever: {report['retriever']}.",
             "Latency excludes throttle and backoff waits. Cost is from reported token usage at list "
             "prices (free tiers cost $0 in practice, the figure is what paid use would cost).", ""]
    head = ["Metric"] + [r["model"] for r in rows]
    lines += ["| " + " | ".join(head) + " |", "|" + "---|" * len(head)]
    spec = [
        ("Hit@3 retrieval (same for all)", lambda r: _pc(r["hit3_retrieval"])),
        ("Hit@3 answer (trails named)", lambda r: _pc(r["hit3_answer"])),
        ("Grounded answers (no invented or wrong facts before the fix)", lambda r: _pc(r["grounded_rate"])),
        ("Invented ids/names, total", lambda r: str(r["invented_total"])),
        ("Number fixes, total", lambda r: str(r["number_fixes_total"])),
        ("Answers the post-check changed", lambda r: str(r["answers_fixed"])),
        ("Follow-up resolution", lambda r: _frac(r["followup_resolved"])),
        ("Clarifying question on ambiguous", lambda r: _frac(r["clarified"])),
        ("Refusal correct", lambda r: _frac(r["refused_ok"])),
        ("Clarified when it should answer", lambda r: _frac(r["false_clarify"])),
        ("Condition or fact used", lambda r: _frac(r["fact_used"])),
        ("Time to first text p50 / p95 (s)", lambda r: f"{r['ttft_p50_s']} / {r['ttft_p95_s']}"),
        ("Full answer p50 / p95 (s)", lambda r: f"{r['full_p50_s']} / {r['full_p95_s']}"),
        ("Tokens in / out", lambda r: f"{r['input_tokens']} / {r['output_tokens']}"),
        ("Cost per 1,000 questions (USD)", lambda r: f"{r['cost_per_1000_q_usd']:.4f}"),
        ("Errors", lambda r: str(r["errors"]) + (f" ({r['stopped']})" if r.get("stopped") else "")),
    ]
    for name, fn in spec:
        lines.append("| " + " | ".join([name] + [fn(r) for r in rows]) + " |")
    lines += ["", "## Estimated maximum spend (before the run)", ""]
    for r in report["estimate"]["models"]:
        lines.append(f"- {r['model']}: up to ${r['max_usd']:.4f}" + (" (free tier in practice)" if r["free_tier"] else ""))
    lines.append(f"- total: up to ${report['estimate']['total_max_usd']:.4f} (cap ${report['max_usd']:.2f})")
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# running
# ---------------------------------------------------------------------------

def load_questions(path: Path = QUESTIONS, limit: Optional[int] = None) -> List[Dict[str, Any]]:
    qs = json.loads(path.read_text())["questions"]
    if limit:
        # spread the limit across categories so a small run still tests each behaviour
        by_cat: Dict[str, List[Dict[str, Any]]] = {}
        for q in qs:
            by_cat.setdefault(q["category"], []).append(q)
        picked: List[Dict[str, Any]] = []
        i = 0
        while len(picked) < limit and any(by_cat.values()):
            for cat in list(by_cat):
                if by_cat[cat] and len(picked) < limit:
                    picked.append(by_cat[cat].pop(0))
            i += 1
        order = {q["id"]: n for n, q in enumerate(qs)}
        qs = sorted(picked, key=lambda q: order[q["id"]])
    return qs


def load_documents(mongo_uri: str, db_name: str):
    """Trail documents from Mongo, the same way the index is built (no embedding call)."""
    from pymongo import MongoClient

    from ai.rag.rebuild_index import _trail_to_document, build_location_lookup

    client = MongoClient(mongo_uri, serverSelectionTimeoutMS=3000)
    try:
        db = client[db_name]
        locations = build_location_lookup(db.trail_locations.find(
            {}, {"_id": 0, "trail_id": 1, "lat": 1, "lng": 1, "method": 1}))
        docs = []
        for t in db.trails.find({}, {"_id": 0}):
            if (t.get("name") or "").strip() and t.get("trail_id"):
                docs.append(_trail_to_document(t, locations))
        return docs
    finally:
        client.close()


def run_question(index, q: Dict[str, Any], model: str, waited: Waited) -> Dict[str, Any]:
    """One question through stream_pipeline; timings without throttle waits."""
    from ai.langgraph.pipeline import stream_pipeline

    history = q.get("history") or []
    t0, w0 = time.perf_counter(), waited.s
    first = None
    result = None
    replaced = False
    try:
        for ev in stream_pipeline(index, q["query"], history, "en", app_context=q.get("app_context")):
            if ev["type"] == "delta" and first is None:
                first = time.perf_counter() - (waited.s - w0) - t0
            elif ev["type"] == "replace":
                replaced = True
            elif ev["type"] == "final":
                result = ev["result"]
    except QuotaExhausted:
        raise
    except Exception as exc:  # a failed question is recorded, not fatal
        return {"id": q["id"], "error": type(exc).__name__ + ": " + str(exc)[:160]}
    full = time.perf_counter() - (waited.s - w0) - t0
    usage = result.get("llm_usage") or []
    tin, tout = sum(u["input_tokens"] for u in usage), sum(u["output_tokens"] for u in usage)
    from backend.app.services.usage import cost_usd
    cost, _ = cost_usd(model, tin, tout)
    docs = result.get("retrieved_docs") or []
    return {
        "id": q["id"], "answer": result.get("answer", ""), "route": result.get("route"),
        "route_method": result.get("route_method"), "trail_ids": result.get("trail_ids") or [],
        "retrieved_ids": [d.metadata.get("trail_id") for d in docs],
        "postcheck": {k: v for k, v in (result.get("postcheck") or {}).items() if k != "raw_answer"},
        "replace_event": replaced, "ttft_s": first if first is not None else full, "full_s": full,
        "input_tokens": tin, "output_tokens": tout, "cost_usd": cost, "llm_calls": len(usage),
    }


@contextlib.contextmanager
def use_model(spec: Dict[str, str], dry_run: bool, waited: Waited, limiter: Limiter,
              fake_factory: Optional[Callable[[], Any]] = None):
    """Make the pipeline's model this provider:model (or the fake) for the block."""
    from ai.langgraph import agents

    saved_env = {k: os.environ.get(k) for k in ("CHAT_PROVIDER", "CHAT_MODEL")}
    saved = agents._get_llm
    if dry_run:
        from ai.eval.fakes import FakeAgentModel
        fake = (fake_factory or FakeAgentModel)()
        agents._get_llm = lambda: fake
    else:
        os.environ["CHAT_PROVIDER"], os.environ["CHAT_MODEL"] = spec["provider"], spec["model"]
        from ai.llm_config import get_chat_llm
        agents._get_llm = lambda: ThrottledLLM(get_chat_llm(), limiter, waited)
    try:
        yield
    finally:
        agents._get_llm = saved
        for k, v in saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


@contextlib.contextmanager
def offline_services():
    """Canned weather and no geocoding network for the dry run."""
    import requests

    from ai.eval.fakes import fake_requests_get
    saved = requests.get
    requests.get = fake_requests_get
    try:
        yield
    finally:
        requests.get = saved


def run_models(models: List[Dict[str, str]], questions: List[Dict[str, Any]], index, *, dry_run: bool,
               max_usd: float, rpm: float = FREE_TIER_RPM, sleep: Callable[[float], None] = time.sleep,
               fake_factory: Optional[Callable[[], Any]] = None,
               progress: Callable[[str], None] = lambda s: None) -> List[Dict[str, Any]]:
    out = []
    spent = 0.0
    for spec in models:
        waited = Waited()
        limiter = Limiter(0 if dry_run or not is_free_tier(spec) else rpm, sleep=sleep)
        runs: List[Dict[str, Any]] = []
        stopped = ""
        consecutive = 0
        with use_model(spec, dry_run, waited, limiter, fake_factory):
            for q in questions:
                try:
                    run = run_question(index, q, spec["model"], waited)
                except QuotaExhausted as exc:
                    stopped = f"out of credit: {exc}"
                    runs.append({"id": q["id"], "error": "QuotaExhausted"})
                    break
                runs.append(run)
                spent += run.get("cost_usd", 0.0)
                consecutive = consecutive + 1 if run.get("error") else 0
                progress(f"{spec['label']} {q['id']} {'ERROR ' + run['error'] if run.get('error') else 'ok'}")
                if consecutive >= 2:
                    stopped = "stopped after 2 failures in a row"
                    break
                if not dry_run and spent > max_usd:
                    stopped = f"stopped: spend passed the ${max_usd:.2f} cap"
                    break
        by_id = {q["id"]: q for q in questions}
        scores = [score_question(by_id[r["id"]], r) for r in runs if not r.get("error")]
        agg = aggregate(scores, runs, spec["label"])
        if stopped:
            agg["stopped"] = stopped
        out.append({"spec": spec, "aggregate": agg, "questions": [
            {**r, **next((s for s in scores if s["id"] == r["id"]), {})} for r in runs]})
    return out


def write_outputs(report: Dict[str, Any], out_dir: Path) -> List[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    tag = "dry" if report["mode"] == "dry-run" else "run"
    jpath = out_dir / f"eval-{tag}-{stamp}.json"
    mpath = out_dir / f"eval-{tag}-{stamp}.md"
    jpath.write_text(json.dumps(report, indent=1, ensure_ascii=False, default=str))
    mpath.write_text(markdown({**report, "models": [m["aggregate"] for m in report["results"]]}))
    return [jpath, mpath]


def build_report(results, models, questions, *, dry_run, retriever, estimate, max_usd, started) -> Dict[str, Any]:
    return {"mode": "dry-run" if dry_run else "real", "started": started, "retriever": retriever,
            "n_questions": len(questions), "max_usd": max_usd, "estimate": estimate,
            "models": [m["label"] for m in models], "results": results}


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--models", default=DEFAULT_MODELS, help="comma-separated provider:model pairs")
    ap.add_argument("--limit", type=int, default=None, help="run only this many questions (spread across categories)")
    ap.add_argument("--dry-run", action="store_true", help="fake model, keyword retriever, canned weather; $0")
    ap.add_argument("--retriever", choices=["faiss", "keyword"], default=None,
                    help="faiss = the real index (needs OpenAI embeddings); keyword = no embedding calls")
    ap.add_argument("--max-usd", type=float, default=DEFAULT_MAX_USD, help="refuse to run above this estimated spend")
    ap.add_argument("--out", default=None, help="output folder (default .internal/progress/stage-4.6-eval)")
    ap.add_argument("--mongo-uri", default="mongodb://127.0.0.1:27017", help="local MongoDB only")
    ap.add_argument("--mongo-db", default="trailblaze")
    args = ap.parse_args(argv)

    if not args.dry_run:
        # Real run: load the project environment (keys are read by the clients, never printed).
        import backend.app.config  # noqa: F401
    if not ("127.0.0.1" in args.mongo_uri or "localhost" in args.mongo_uri):
        raise SystemExit("local MongoDB only (127.0.0.1)")

    models = parse_models(args.models)
    questions = load_questions(limit=args.limit)
    retriever = args.retriever or ("keyword" if args.dry_run else "faiss")
    estimate = estimate_max_usd(models, len(questions), retriever)
    print(f"{len(questions)} questions x {len(models)} models, retriever: {retriever}")
    for r in estimate["models"]:
        print(f"  estimated max spend {r['model']}: ${r['max_usd']:.4f}" + ("  (free tier in practice)" if r["free_tier"] else ""))
    print(f"  total estimated max spend: ${estimate['total_max_usd']:.4f} (cap ${args.max_usd:.2f})")
    if not args.dry_run and estimate["total_max_usd"] > args.max_usd:
        print(f"REFUSING to run: the estimate is above --max-usd {args.max_usd:.2f}. "
              "Lower --limit or --models, or raise the cap on purpose.")
        return 2

    if retriever == "keyword":
        from ai.eval.fakes import KeywordIndex
        index = KeywordIndex(load_documents(args.mongo_uri, args.mongo_db))
    else:
        from langchain_community.vectorstores import FAISS
        from backend.app.services.ai_service import _INDEX_DIR, _get_embeddings
        index = FAISS.load_local(str(_INDEX_DIR), _get_embeddings(), allow_dangerous_deserialization=True)

    from ai.services import trail_facts
    import os as _os
    _os.environ.setdefault("MONGO_URI", args.mongo_uri)
    _os.environ.setdefault("MONGO_DB_NAME", args.mongo_db)
    trail_facts.reset_client()

    started = datetime.now().isoformat(timespec="seconds")
    cm = offline_services() if args.dry_run else contextlib.nullcontext()
    with cm:
        results = run_models(models, questions, index, dry_run=args.dry_run, max_usd=args.max_usd,
                             progress=lambda s: print("  " + s, flush=True))
    report = build_report(results, models, questions, dry_run=args.dry_run, retriever=retriever,
                          estimate=estimate, max_usd=args.max_usd, started=started)
    out_dir = Path(args.out) if args.out else REPO / ".internal" / "progress" / "stage-4.6-eval"
    paths = write_outputs(report, out_dir)
    print(markdown({**report, "models": [m["aggregate"] for m in results]}))
    for p in paths:
        print("wrote", p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
