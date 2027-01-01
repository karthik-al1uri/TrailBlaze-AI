"""Admin Health section: hourly counts for the last 24 hours (GET /api/admin/health).

Computed from collections that already exist; nothing new is stored.
  client_errors   sum of the per-hour occurrence counters (`hours.<YYYYMMDDHH>`)
  user_reports    `feedback` documents by created_at
  ai_calls        `ai_usage` documents by created_at (successful calls only)
  thumbs          `ai_feedback` by created_at and rating
  http_5xx, ai_failures  `health_hourly` (one document per UTC hour, written by the request
                  middleware only when a response is 5xx; ai_failures = chat routes with 503)
Not stored in MongoDB, so reported as "not recorded" (they are in the Cloud Run request
log: 429 for quota and rate limits, latency_ms for AI latency; see docs/monitoring.md):
  quota outcomes, AI latency p50/p95. Assistant unavailable has no single figure here; its
  hourly count is `ai_failures`.

POST /api/admin/health/test-error raises a marked exception for the fire drill.
"""

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends

from backend.app.database import get_db
from backend.app.logging_setup import build_id
from backend.app.config import settings
from backend.app.services.auth import require_admin
from backend.app.services.timefmt import iso_utc

router = APIRouter(prefix="/api/admin/health", tags=["admin"],
                   dependencies=[Depends(require_admin)])

HOURS = 24
NOT_RECORDED = "not recorded"


def _hour(dt: datetime) -> datetime:
    return dt.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0)


@router.get("")
async def health_counts():
    db = get_db()
    now = datetime.now(timezone.utc)
    start = _hour(now) - timedelta(hours=HOURS - 1)
    slots = [start + timedelta(hours=i) for i in range(HOURS)]
    rows = {s: {"hour": iso_utc(s), "client_errors": 0, "user_reports": 0,
                "ai_calls": 0, "thumbs_up": 0, "thumbs_down": 0,
                "http_5xx": 0, "ai_failures": 0} for s in slots}

    def bump(when, field, n=1):
        if isinstance(when, datetime):
            when = when if when.tzinfo else when.replace(tzinfo=timezone.utc)
            row = rows.get(_hour(when))
            if row is not None:
                row[field] += n

    keys = {s.strftime("%Y%m%d%H"): s for s in slots}
    async for d in db.client_errors.find({"last_seen": {"$gte": start}}, {"hours": 1}):
        for key, n in (d.get("hours") or {}).items():
            if key in keys and isinstance(n, int):
                rows[keys[key]]["client_errors"] += n
    async for d in db.feedback.find({"created_at": {"$gte": start}}, {"created_at": 1}):
        bump(d.get("created_at"), "user_reports")
    async for d in db.ai_usage.find({"created_at": {"$gte": start}}, {"created_at": 1}):
        bump(d.get("created_at"), "ai_calls")
    async for d in db.ai_feedback.find({"created_at": {"$gte": start}},
                                       {"created_at": 1, "rating": 1}):
        if d.get("rating") in ("up", "down"):
            bump(d.get("created_at"), f"thumbs_{d['rating']}")

    async for d in db.health_hourly.find({"_id": {"$gte": start}}):
        for field in ("http_5xx", "ai_failures"):
            n = d.get(field)
            if isinstance(n, int):
                bump(d["_id"], field, n)

    hours = [rows[s] for s in slots]
    up = sum(r["thumbs_up"] for r in hours)
    down = sum(r["thumbs_down"] for r in hours)
    last_client = await db.client_errors.find_one(
        {"build_id": {"$exists": True}}, {"build_id": 1}, sort=[("last_seen", -1)])
    return {
        "generated_at": iso_utc(now),
        "hours": hours,
        "totals": {
            "client_errors": sum(r["client_errors"] for r in hours),
            "user_reports": sum(r["user_reports"] for r in hours),
            "ai_calls": sum(r["ai_calls"] for r in hours),
            "thumbs_up": up, "thumbs_down": down,
            "http_5xx": sum(r["http_5xx"] for r in hours),
            "ai_failures": sum(r["ai_failures"] for r in hours),
        },
        "thumbs_down_rate": round(down / (up + down), 4) if up + down else None,
        "assistant_unavailable": NOT_RECORDED,
        "quota_hits": NOT_RECORDED,
        "ai_latency_ms": {"p50": NOT_RECORDED, "p95": NOT_RECORDED},
        "build": {"backend_build_id": build_id(), "backend_version": settings.APP_VERSION,
                  "last_client_error_build": (last_client or {}).get("build_id")},
    }


@router.post("/test-error")
async def test_error():
    """Fire drill: an unhandled exception that Error Reporting should email about."""
    raise RuntimeError("FIRE DRILL test exception (POST /api/admin/health/test-error); safe to ignore")
