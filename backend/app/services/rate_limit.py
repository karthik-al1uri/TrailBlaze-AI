"""Rate limiting for routes that call an LLM (chat, itineraries, narrate, similar).

Three layers, checked in this order:

Two groups with separate per-client buckets: "assistant" (chat, itineraries;
RATE_LIMIT_PER_MINUTE / RATE_LIMIT_PER_DAY) and "auto" (narrate, similar, which
the UI fires automatically on trail open; RATE_LIMIT_AUTO_PER_MINUTE /
RATE_LIMIT_AUTO_PER_DAY). The global daily cap counts both groups; the "auto" group also has its own
daily total (LLM_AUTO_DAILY_CAP) so signed-out traffic cannot use up the
assistant's share of the global cap.

1. Per-minute per-client: in-memory fixed 60 s window. Best-effort and
   per process (Cloud Run may run several instances), so it is a burst guard,
   not an exact limit. Rejections here never touch MongoDB.
2. Per-day per-client and 3. global daily cap: one MongoDB document per UTC
   day in `rate_limits` (`_id = "llm:YYYY-MM-DD"`, fields `total`, `ips.<group>.<key>`,
   `updated_at`), updated with a single atomic upsert. The global cap is the
   hard bound; per-client limiting is best-effort because callers who reach
   the backend directly can spoof the forwarding headers.

Clients are identified by sha256(ip)[:16]; raw IPs are never stored or logged.
If MongoDB fails, the daily checks fail open (warning logged).
Settings are read at call time so tests can monkeypatch them.
"""

import asyncio
import hashlib
import hmac
import logging
import time
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Request
from fastapi.responses import JSONResponse

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services.auth import require_ai_user

logger = logging.getLogger(__name__)

COLLECTION = "rate_limits"
_IP_HEADERS = ("x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for")

_minute_counts: dict[tuple[str, str], int] = {}
_minute_window: int = -1
_lock = asyncio.Lock()


_LIMITS = {
    "assistant": ("RATE_LIMIT_PER_MINUTE", "RATE_LIMIT_PER_DAY"),
    "auto": ("RATE_LIMIT_AUTO_PER_MINUTE", "RATE_LIMIT_AUTO_PER_DAY"),
}


def _now() -> float:
    """Wall-clock seconds; a seam so tests can freeze the minute window."""
    return time.time()


def reset_state() -> None:
    """Clear the in-memory per-minute state (used by tests)."""
    global _minute_window
    _minute_counts.clear()
    _minute_window = -1


def client_key(request: Request) -> tuple[str, str]:
    """Return (hashed key, name of the source used).

    With PROXY_SHARED_SECRET unset (dev, CI) every forwarding header is trusted
    in the order of _IP_HEADERS. With it set, x-vercel-forwarded-for is trusted
    only when x-tb-proxy equals the secret (the Vercel proxy adds it); x-real-ip
    is ignored, and otherwise the rightmost x-forwarded-for entry (appended by
    the platform front end, so the client can not forge it) or the socket peer
    is used. TODO: verify on Cloud Run.
    """
    secret = settings.PROXY_SHARED_SECRET
    ip, via = "", "client"
    if not secret:
        for name in _IP_HEADERS:
            value = request.headers.get(name, "").strip()
            if name == "x-forwarded-for":
                value = value.split(",")[0].strip()
            if value:
                ip, via = value, name
                break
    else:
        sent = request.headers.get("x-tb-proxy", "")
        if hmac.compare_digest(sent.encode(), secret.encode()):
            ip = request.headers.get("x-vercel-forwarded-for", "").strip()
            if ip:
                via = "x-vercel-forwarded-for"
        if not ip:
            ip = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
            if ip:
                via = "x-forwarded-for"
    if not ip:
        ip = request.client.host if request.client else "unknown"
    return hashlib.sha256(ip.encode()).hexdigest()[:16], via


class RateLimitExceeded(Exception):
    """Raised by llm_rate_limit; rendered as a 429 by rate_limit_handler."""

    def __init__(self, kind: str, message: str, retry_after: int,
                 reason: str | None = None):
        super().__init__(message)
        self.kind = kind
        self.reason = reason
        self.message = message
        self.retry_after = max(1, retry_after)


async def rate_limit_handler(request: Request, exc: RateLimitExceeded):
    content = {"detail": exc.message, "limit": exc.kind}
    if exc.reason:
        content["reason"] = exc.reason
    return JSONResponse(
        status_code=429,
        content=content,
        headers={"Retry-After": str(exc.retry_after)},
    )


def _reject(kind: str, group: str, key: str, via: str, message: str, retry_after: int):
    # warning (not info): Cloud Run only has the last-resort WARNING handler
    logger.warning("rate_limited limit=%s group=%s key=%s via=%s", kind, group, key, via)
    return RateLimitExceeded(kind, message, retry_after)


async def _check_minute(group: str, key: str, limit: int) -> int | None:
    """Count this request; return seconds to retry if over the limit."""
    global _minute_window
    now = _now()
    window = int(now // 60)
    async with _lock:
        if window != _minute_window:  # new minute: drop all old entries
            _minute_counts.clear()
            _minute_window = window
        bucket = (group, key)
        _minute_counts[bucket] = _minute_counts.get(bucket, 0) + 1
        if _minute_counts[bucket] > limit:
            _minute_counts[bucket] -= 1  # rejected requests don't consume quota
            return int((window + 1) * 60 - now) + 1
    return None


def _seconds_to_midnight(now: datetime) -> int:
    midnight = (now + timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0)
    return int((midnight - now).total_seconds()) + 1


async def _check_daily(group: str, key: str, per_day: int, now: datetime) -> str | None:
    """Atomically count in Mongo; return 'day'/'auto_global'/'global' if over, else None."""
    cap = settings.LLM_DAILY_CAP
    coll = get_db()[COLLECTION]
    doc_id = f"llm:{now:%Y-%m-%d}"
    field = f"ips.{group}.{key}"
    inc = {"total": 1, field: 1}
    if group == "auto":
        inc["auto_total"] = 1
    doc = await coll.find_one_and_update(
        {"_id": doc_id},
        {"$inc": inc, "$set": {"updated_at": now}},
        upsert=True,
        return_document=True,  # ReturnDocument.AFTER
    )
    count = doc.get("ips", {}).get(group, {}).get(key, 0)
    total = doc.get("total", 0)
    kind = None
    if count > per_day:
        kind = "day"
    elif group == "auto" and doc.get("auto_total", 0) > settings.LLM_AUTO_DAILY_CAP:
        kind = "auto_global"
    elif total > cap:
        kind = "global"
    if kind:
        await coll.update_one({"_id": doc_id}, {"$inc": {k: -v for k, v in inc.items()}})
    return kind


async def _refund_user_quota(request: Request) -> None:
    uq = getattr(request.state, "user_quota", None)
    if not uq:
        return
    request.state.user_quota = None
    try:
        await get_db().user_quota.update_one(
            {"_id": uq["id"], "count": {"$gt": 0}}, {"$inc": {"count": -1}})
    except Exception as exc:
        logger.warning("user quota refund failed: %s", type(exc).__name__)


def user_quota_id(uid: str, now: datetime) -> str:
    return f"{uid}:{now:%Y-%m-%d}"


async def user_ai_quota(request: Request, user: dict = Depends(require_ai_user)) -> None:
    """Per-user daily AI quota (USER_AI_DAILY_QUOTA), counted atomically in Mongo.

    Runs after the per-IP/global limiter. Refunded by refund_quota when the
    assistant is unavailable without an LLM call. Fails open on DB errors.
    """
    now = datetime.now(timezone.utc)
    doc_id = user_quota_id(user["uid"], now)
    try:
        coll = get_db().user_quota
        doc = await coll.find_one_and_update(
            {"_id": doc_id},
            {"$inc": {"count": 1},
             "$setOnInsert": {"uid": user["uid"], "day": f"{now:%Y-%m-%d}",
                              "created_at": now}},
            upsert=True, return_document=True)
        over = doc.get("count", 0) > settings.USER_AI_DAILY_QUOTA
        if over:
            await coll.update_one({"_id": doc_id}, {"$inc": {"count": -1}})
    except Exception as exc:  # fail open
        logger.warning("user quota check failed, allowing: %s", type(exc).__name__)
        return
    if over:
        raise RateLimitExceeded(
            "user", "You've used all of today's AI questions. They reset at "
            "midnight UTC; trail search and maps still work.",
            _seconds_to_midnight(now), reason="user_quota")
    request.state.user_quota = {"id": doc_id}


async def refund_quota(request: Request) -> None:
    """Give back the quota counted for this request (best effort).

    Used when a route answers 503 without ever calling the LLM, so an outage
    does not eat the user's per-minute/per-day allowance or the global cap.
    """
    await _refund_user_quota(request)
    q = getattr(request.state, "quota", None)
    if not q:
        return
    request.state.quota = None
    async with _lock:
        bucket = (q["group"], q["key"])
        if q["window"] == _minute_window and _minute_counts.get(bucket, 0) > 0:
            _minute_counts[bucket] -= 1
    if not q["daily"]:
        return
    try:
        now = q["now"]
        await get_db()[COLLECTION].update_one(
            {"_id": f"llm:{now:%Y-%m-%d}"},
            {"$inc": {"total": -1, f"ips.{q['group']}.{q['key']}": -1,
                      **({"auto_total": -1} if q["group"] == "auto" else {})}})
    except Exception as exc:
        logger.warning("rate_limit refund failed: %s", type(exc).__name__)


def _own_group_rate_limit(group: str, minute_name: str, day_name: str,
                          minute_msg: str, day_msg: str):
    """Dependency for a non-LLM route with its own counters, never the LLM total.

    Minute counts live in the shared in-memory map under `group`; day counts
    in their own Mongo document `<group>:YYYY-MM-DD`.
    """
    async def dependency(request: Request) -> None:
        if not settings.RATE_LIMIT_ENABLED:
            return
        key, via = client_key(request)
        now = datetime.now(timezone.utc)
        retry = await _check_minute(group, key, getattr(settings, minute_name))
        if retry is not None:
            raise _reject("minute", group, key, via, minute_msg, retry)
        try:
            doc_id = f"{group}:{now:%Y-%m-%d}"
            field = f"ips.{key}"
            doc = await get_db()[COLLECTION].find_one_and_update(
                {"_id": doc_id},
                {"$inc": {field: 1}, "$set": {"updated_at": now}},
                upsert=True, return_document=True)
            over = doc.get("ips", {}).get(key, 0) > getattr(settings, day_name)
            if over:
                await get_db()[COLLECTION].update_one(
                    {"_id": doc_id}, {"$inc": {field: -1}})
        except Exception as exc:  # fail open
            logger.warning("%s daily check failed, allowing: %s",
                           group, type(exc).__name__)
            return
        if over:
            raise _reject("day", group, key, via, day_msg, _seconds_to_midnight(now))

    return dependency


def client_errors_rate_limit():
    """Dependency for POST /api/client-errors (group "client_errors")."""
    return _own_group_rate_limit(
        "client_errors", "CLIENT_ERRORS_PER_MINUTE", "CLIENT_ERRORS_PER_DAY",
        "Too many error reports. Please slow down.",
        "Too many error reports today.")


def feedback_rate_limit():
    """Dependency for POST /api/feedback (group "feedback")."""
    return _own_group_rate_limit(
        "feedback", "FEEDBACK_PER_MINUTE", "FEEDBACK_PER_DAY",
        "You're sending reports too quickly. Please wait a minute and try again.",
        "You've reached today's limit for reports. Thank you, please try again tomorrow.")


def llm_rate_limit(group: str = "assistant"):
    """Build a FastAPI dependency that raises 429 when a limit is exceeded."""
    minute_name, day_name = _LIMITS[group]

    async def dependency(request: Request) -> None:
        if not settings.RATE_LIMIT_ENABLED:
            return
        per_minute = getattr(settings, minute_name)
        per_day = getattr(settings, day_name)
        key, via = client_key(request)
        now = datetime.now(timezone.utc)

        retry = await _check_minute(group, key, per_minute)
        if retry is not None:
            raise _reject(
                "minute", group, key, via,
                "You're sending messages faster than TrailBlaze can answer. "
                "Please wait a minute and try again.", retry)

        # Remember what was counted so a route can refund it (see refund_quota).
        request.state.quota = {"group": group, "key": key, "now": now,
                               "window": int(_now() // 60), "daily": False}
        try:
            kind = await _check_daily(group, key, per_day, now)
        except Exception as exc:  # fail open on any DB problem
            logger.warning("rate_limit daily check failed, allowing request: %s",
                           type(exc).__name__)
            return
        request.state.quota["daily"] = True
        if kind == "day":
            raise _reject(
                "day", group, key, via,
                f"You've reached today's limit of {per_day} AI "
                "requests. Trail search and maps still work \u2014 the assistant "
                "will be back tomorrow.", _seconds_to_midnight(now))
        if kind == "auto_global":
            raise _reject(
                "auto_global", group, key, via,
                "Today's free AI trail summaries are used up. Trail search and "
                "maps still work \u2014 sign in to keep using the assistant, or "
                "try again tomorrow.", _seconds_to_midnight(now))
        if kind == "global":
            raise _reject(
                "global", group, key, via,
                "TrailBlaze's AI assistant has reached its daily limit. Trail "
                "search and maps still work \u2014 please try the assistant again "
                "tomorrow.", _seconds_to_midnight(now))

    return dependency
