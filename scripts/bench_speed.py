"""Stage 4.6 speed benchmark for Ask AI.

Runs the 20 questions in ai/eval/speed_questions.json through the real pipeline
(real OpenAI gpt-4o-mini + text-embedding-3-small, real Open-Meteo) and writes
per-question timings, p50/p95 tables and token counts.

Why in-process and not over HTTP: the backend verifies Firebase ID tokens on
/api/chat. The bench calls backend.app.services.ai_service directly (the same
functions the routes call), so production auth is untouched and no test
sign-in or dependency override exists anywhere. It therefore measures the
pipeline, not the HTTP/proxy hop, which adds a few milliseconds.

Usage (from the repo root, with the project venv):
  python scripts/bench_speed.py --label before --passes 2 --out DIR
  python scripts/bench_speed.py --label after --passes 2 --out DIR --no-answer-cache

Pass 1 is "cold" (fresh process: first calls, empty caches; warm-up of the AI
stack is timed separately and not counted). Pass 2 is "warm" (same process).
Time to first text is the first streamed text chunk when the code under test
streams (run_query_stream); otherwise it equals the full answer time.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

QUESTIONS = REPO / "ai" / "eval" / "speed_questions.json"
PRICE_IN, PRICE_OUT, PRICE_EMBED = 0.15, 0.60, 0.02  # USD per 1M tokens
STEPS = ["routing", "geocode", "embedding", "retrieval", "weather", "synthesis_first", "synthesis"]


def pct(values, p):
    vals = sorted(v for v in values if v is not None)
    if not vals:
        return None
    if len(vals) == 1:
        return vals[0]
    k = (len(vals) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(vals) - 1)
    return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)


class Baseline:
    """Per-step timers for the unmodified (non-streaming) pipeline, by wrapping its nodes."""

    def __init__(self):
        self.t: dict[str, float] = {}

    def reset(self):
        self.t = {}

    def add(self, name, secs):
        self.t[name] = self.t.get(name, 0.0) + secs

    def install(self, ai_service):
        import ai.langgraph.graph as graph
        import ai.services.geocode as geocode

        def wrap(fn, name):
            def inner(*a, **k):
                t0 = time.perf_counter()
                try:
                    return fn(*a, **k)
                finally:
                    self.add(name, time.perf_counter() - t0)
            return inner

        graph.router_agent = wrap(graph.router_agent, "routing")
        graph.vector_agent = wrap(graph.vector_agent, "_vector")
        graph.weather_agent = wrap(graph.weather_agent, "weather")
        graph.synthesizer_agent = wrap(graph.synthesizer_agent, "synthesis")
        geocode.geocode = wrap(geocode.geocode, "geocode")

        orig = ai_service._get_embeddings

        from langchain_core.embeddings import Embeddings

        class Timed(Embeddings):
            def __init__(self, inner):
                self.inner = inner

            def embed_query(self, text):
                t0 = time.perf_counter()
                try:
                    return self.inner.embed_query(text)
                finally:
                    self_outer.add("embedding", time.perf_counter() - t0)

            def embed_documents(self, texts):
                return self.inner.embed_documents(texts)

        self_outer = self

        def timed_embeddings():
            return Timed(orig())

        ai_service._get_embeddings = timed_embeddings

    def steps_ms(self):
        t = self.t
        vec = t.get("_vector", 0.0)
        retrieval = max(0.0, vec - t.get("geocode", 0.0) - t.get("embedding", 0.0))
        out = {k: round(t.get(k, 0.0) * 1000, 1) for k in ("routing", "geocode", "embedding", "weather", "synthesis")}
        out["retrieval"] = round(retrieval * 1000, 1)
        return out


async def ask(ai_service, q, baseline):
    history = q.get("history") or []
    t0 = time.perf_counter()
    first = None
    result = None
    streamed = hasattr(ai_service, "run_query_stream")
    if streamed:
        async for ev in ai_service.run_query_stream(q["query"], chat_history=history, language="en"):
            if ev["type"] == "delta" and first is None:
                first = time.perf_counter() - t0
            elif ev["type"] == "final":
                result = ev["result"]
        full = time.perf_counter() - t0
        if first is None:
            first = full
        steps = {k: v for k, v in (result.get("timings") or {}).items()}
    else:
        baseline.reset()
        result = await ai_service.run_query(q["query"], chat_history=history, language="en")
        full = time.perf_counter() - t0
        first = full
        steps = baseline.steps_ms()
    calls = result.get("llm_usage") or []
    return {
        "id": q["id"], "kind": q["kind"], "expected": q["route"],
        "route": result.get("route"), "route_method": result.get("route_method") or ("model" if len(calls) >= 2 else "rule"),
        "first_text_s": round(first, 3), "full_s": round(full, 3), "steps_ms": steps,
        "cached": bool(result.get("cached")),
        "input_tokens": sum(c["input_tokens"] for c in calls),
        "output_tokens": sum(c["output_tokens"] for c in calls),
        "llm_calls": len(calls),
        "answer_chars": len(result.get("answer", "")),
        "estimated_tokens": any(c.get("estimated") for c in calls),
    }


def summarize(rows):
    def col(f):
        return [f(r) for r in rows]
    out = {
        "first_text_p50": pct(col(lambda r: r["first_text_s"]), 0.5),
        "first_text_p95": pct(col(lambda r: r["first_text_s"]), 0.95),
        "full_p50": pct(col(lambda r: r["full_s"]), 0.5),
        "full_p95": pct(col(lambda r: r["full_s"]), 0.95),
        "steps_ms": {},
        "route_accuracy": sum(1 for r in rows if r["route"] == r["expected"]) / len(rows),
        "model_router_calls": sum(1 for r in rows if r.get("route_method") == "model"),
        "input_tokens": sum(r["input_tokens"] for r in rows),
        "output_tokens": sum(r["output_tokens"] for r in rows),
        "cached": sum(1 for r in rows if r["cached"]),
    }
    for s in STEPS:
        vals = [r["steps_ms"].get(s) for r in rows if r["steps_ms"].get(s) is not None]
        out["steps_ms"][s] = {"p50": pct(vals, 0.5), "p95": pct(vals, 0.95)} if vals else None
    return out


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", required=True)
    ap.add_argument("--passes", type=int, default=2)
    ap.add_argument("--out", required=True)
    ap.add_argument("--no-answer-cache", action="store_true")
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    import os
    if args.no_answer_cache:
        os.environ["SPEED_ANSWER_CACHE"] = "0"
    import backend.app.config  # noqa: F401  (loads the repo-root .env into the environment; never printed)
    from backend.app.services import ai_service

    baseline = Baseline()
    if not hasattr(ai_service, "run_query_stream"):
        baseline.install(ai_service)

    t0 = time.perf_counter()
    await ai_service.initialize_ai()
    init_s = time.perf_counter() - t0

    questions = json.loads(QUESTIONS.read_text())["questions"]
    if args.limit:
        questions = questions[: args.limit]

    passes = []
    for p in range(args.passes):
        rows = []
        for q in questions:
            rows.append(await ask(ai_service, q, baseline))
        passes.append({"pass": p + 1, "name": "cold" if p == 0 else "warm", "rows": rows, "summary": summarize(rows)})

    tok_in = sum(p["summary"]["input_tokens"] for p in passes)
    tok_out = sum(p["summary"]["output_tokens"] for p in passes)
    # One query embedding per uncached question (about 12 tokens), a deliberate over-estimate.
    embed_tokens = sum(max(1, len(q["query"]) // 4) for q in questions) * len(passes)
    cost = (tok_in * PRICE_IN + tok_out * PRICE_OUT + embed_tokens * PRICE_EMBED) / 1e6
    report = {
        "label": args.label, "answer_cache": not args.no_answer_cache, "init_s": round(init_s, 2),
        "passes": passes,
        "tokens": {"input": tok_in, "output": tok_out, "embedding_est": embed_tokens, "cost_usd_est": round(cost, 5)},
    }
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    suffix = "" if not args.no_answer_cache else "-nocache"
    (out / f"{args.label}{suffix}.json").write_text(json.dumps(report, indent=2))
    for p in passes:
        s = p["summary"]
        print(f"[{args.label}{suffix}] {p['name']}: first text p50={s['first_text_p50']:.2f}s p95={s['first_text_p95']:.2f}s "
              f"full p50={s['full_p50']:.2f}s p95={s['full_p95']:.2f}s route_acc={s['route_accuracy']:.2f} "
              f"model_router_calls={s['model_router_calls']} cached={s['cached']}")
    print(f"tokens in={tok_in} out={tok_out} est cost=${cost:.4f} init={init_s:.1f}s")


if __name__ == "__main__":
    asyncio.run(main())
