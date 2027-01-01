"""Per-step timing summary for /admin, aggregated from ai_usage docs that carry `timings`.

Numbers only: the docs hold step names and milliseconds, never prompts or answers.
Wiring into /api/admin/overview is described in MANAGER-SHARED-EDITS.md (admin.py is shared).
"""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from backend.app.database import get_db

STEPS = ("routing", "geocode", "embedding", "retrieval", "weather",
         "synthesis_first", "synthesis", "total")


def percentile(values: List[float], p: float) -> Optional[float]:
    vals = sorted(values)
    if not vals:
        return None
    k = (len(vals) - 1) * p
    lo = int(k)
    hi = min(lo + 1, len(vals) - 1)
    return round(vals[lo] + (vals[hi] - vals[lo]) * (k - lo), 1)


def summarize(docs: List[Dict[str, Any]]) -> Dict[str, Any]:
    """p50/p95 per step over docs with `timings`, plus request counts."""
    steps: Dict[str, Dict[str, Any]] = {}
    for step in STEPS:
        vals = [float(d["timings"][step]) for d in docs if step in (d.get("timings") or {})]
        steps[step] = {"n": len(vals), "p50": percentile(vals, 0.5), "p95": percentile(vals, 0.95)}
    return {
        "requests": len(docs),
        "cached": sum(1 for d in docs if d.get("cached")),
        "failed": sum(1 for d in docs if d.get("outcome") not in (None, "ok")),
        "steps_ms": steps,
    }


async def timing_summary(days: int = 7, limit: int = 1000) -> Dict[str, Any]:
    """Summary of the latest `limit` timed chat requests in the last `days` days."""
    since = datetime.now(timezone.utc) - timedelta(days=days)
    cursor = get_db().ai_usage.find(
        {"route": "chat", "timings": {"$exists": True}, "created_at": {"$gte": since}},
        {"_id": 0, "timings": 1, "cached": 1, "outcome": 1},
    ).sort("created_at", -1).limit(limit)
    return {"days": days, **summarize([d async for d in cursor])}
