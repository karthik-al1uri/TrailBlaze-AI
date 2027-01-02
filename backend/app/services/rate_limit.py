"""Rate limiting for routes that call an LLM (chat, itineraries, narrate, similar).

Two groups with separate per-client buckets: "assistant" (chat, itineraries;
RATE_LIMIT_PER_MINUTE / RATE_LIMIT_PER_DAY) and "auto" (narrate, similar, which
the UI fires automatically on trail open; RATE_LIMIT_AUTO_PER_MINUTE /
RATE_LIMIT_AUTO_PER_DAY). The global daily cap counts both groups; the "auto" group also has its own
daily total (LLM_AUTO_DAILY_CAP) so signed-out traffic cannot use up the
assistant's share of the global cap. Three layers, checked in this order:

1. Per-minute per-client: in-memory fixed 60 s window. Best-effort and
   per process (Cloud Run may run several instances), so it is a burst guard,
   not an exact limit. Rejections here never touch MongoDB.
2. Per-day per-client and 3. global daily caps, in the `rate_limits` collection,
   each updated with one atomic upsert that returns only its counters:
   - one small document per (day, group, client): `_id = "llm:YYYY-MM-DD:<group>:<key>"`,
     fields `count`, `expires_at`;
   - one document per day for the totals: `_id = "llm_total:YYYY-MM-DD"`, fields
     `total` (both groups), `auto_total` (signed-out "auto" calls), `expires_at`.
   A TTL index on `expires_at` (created by database.ensure_indexes) removes them.
   The global caps are the hard bound; per-client limiting is best-effort because
   callers who reach the backend directly can spoof the forwarding headers.
   The "auto" group has its own total (LLM_AUTO_DAILY_CAP) that only signed-out
   requests count toward and are refused by; a verified signed-in caller of an auto
   route is counted in `total` and the per-client bucket only.

If MongoDB fails, the daily checks do NOT let everything through: they fall back to
an in-memory per-process daily counter whose caps are the configured ones divided by
RATE_LIMIT_MAX_INSTANCES (Cloud Run max instances), and a warning is logged.
Settings are read at call time so tests can monkeypatch them.

Clients are identified by sha256(ip)[:16]; raw IPs are never stored or logged.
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
from backend.app.services.auth import optional_user, require_ai_user
from backend.app.services.errors import ApiError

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
    reset_memory_daily()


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


def _day(now: datetime) -> str:
    return f"{now:%Y-%m-%d}"


def _expires_at(now: datetime) -> datetime:
    """When a day's counters may be deleted: the end of the UTC day plus one day of slack."""
    return (now + timedelta(days=2)).replace(hour=0, minute=0, second=0, microsecond=0)


def client_doc_id(group: str, key: str, now: datetime) -> str:
    return f"llm:{_day(now)}:{group}:{key}"


def total_doc_id(now: datetime) -> str:
    return f"llm_total:{_day(now)}"


# --- in-memory daily fallback (used only while MongoDB is failing) -------------------------
_MEM_MAX_CLIENTS = 100_000
_mem_day: str = ""
_mem_clients: dict[tuple[str, str], int] = {}
_mem_totals: dict[str, int] = {"total": 0, "auto_total": 0}


def _instances() -> int:
    return max(1, settings.RATE_LIMIT_MAX_INSTANCES)


def _share(cap: int) -> int:
    """This process's share of a daily cap: cap / max instances, rounded up, at least 1."""
    return max(1, -(-cap // _instances()))


def _mem_roll(day: str) -> None:
    global _mem_day
    if day != _mem_day:
        _mem_day = day
        _mem_clients.clear()
        _mem_totals.update(total=0, auto_total=0)


def _mem_check(group: str, key: str, per_day: int, now: datetime, count_auto: bool) -> str | None:
    """Same decision as the Mongo path, against per-process counters and shared-down caps."""
    _mem_roll(_day(now))
    bucket = (group, key)
    if bucket not in _mem_clients and len(_mem_clients) >= _MEM_MAX_CLIENTS:
        count = _share(per_day) + 1  # table full: an unseen client is refused
    else:
        count = _mem_clients.get(bucket, 0) + 1
        _mem_clients[bucket] = count
    if count > _share(per_day):
        if bucket in _mem_clients:
            _mem_clients[bucket] -= 1
        return "day"
    _mem_totals["total"] += 1
    if count_auto:
        _mem_totals["auto_total"] += 1
    kind = None
    if count_auto and _mem_totals["auto_total"] > _share(settings.LLM_AUTO_DAILY_CAP):
        kind = "auto_global"
    elif _mem_totals["total"] > _share(settings.LLM_DAILY_CAP):
        kind = "global"
    if kind:
        _mem_undo(group, key, count_auto)
    return kind


def _mem_undo(group: str, key: str, count_auto: bool) -> None:
    if _mem_clients.get((group, key), 0) > 0:
        _mem_clients[(group, key)] -= 1
    _mem_totals["total"] = max(0, _mem_totals["total"] - 1)
    if count_auto:
        _mem_totals["auto_total"] = max(0, _mem_totals["auto_total"] - 1)


def reset_memory_daily() -> None:
    """Clear the in-memory daily fallback counters (used by tests)."""
    global _mem_day
    _mem_day = ""
    _mem_clients.clear()
    _mem_totals.update(total=0, auto_total=0)


async def _mongo_daily(group: str, key: str, per_day: int, now: datetime,
                       count_auto: bool) -> str | None:
    """Count in Mongo (two atomic upserts, each returning only counters); undo on refusal.

    The per-client counter goes first so a refused client never touches the totals.
    """
    coll = get_db()[COLLECTION]
    cid, gid = client_doc_id(group, key, now), total_doc_id(now)
    expires = _expires_at(now)
    cdoc = await coll.find_one_and_update(
        {"_id": cid}, {"$inc": {"count": 1}, "$set": {"expires_at": expires}},
        upsert=True, return_document=True, projection={"count": 1})
    if cdoc.get("count", 0) > per_day:
        await coll.update_one({"_id": cid}, {"$inc": {"count": -1}})
        return "day"
    inc = {"total": 1}
    if count_auto:
        inc["auto_total"] = 1
    try:
        gdoc = await coll.find_one_and_update(
            {"_id": gid}, {"$inc": inc, "$set": {"expires_at": expires}},
            upsert=True, return_document=True,
            projection={"total": 1, "auto_total": 1})
    except Exception:
        await _best_effort(coll.update_one({"_id": cid}, {"$inc": {"count": -1}}))
        raise
    kind = None
    if count_auto and gdoc.get("auto_total", 0) > settings.LLM_AUTO_DAILY_CAP:
        kind = "auto_global"
    elif gdoc.get("total", 0) > settings.LLM_DAILY_CAP:
        kind = "global"
    if kind:
        await coll.update_one({"_id": gid}, {"$inc": {k: -v for k, v in inc.items()}})
        await coll.update_one({"_id": cid}, {"$inc": {"count": -1}})
    return kind


async def _best_effort(awaitable) -> None:
    try:
        await awaitable
    except Exception:
        pass


async def _check_daily(group: str, key: str, per_day: int, now: datetime,
                       count_auto: bool = False) -> tuple[str | None, str]:
    """Return (kind, store): kind is 'day'/'auto_global'/'global' when over, else None;
    store is 'mongo' or 'memory' (where the count was kept, so a refund can undo it)."""
    try:
        return await _mongo_daily(group, key, per_day, now, count_auto), "mongo"
    except Exception as exc:
        logger.warning("rate_limit daily check failed, using per-process counters "
                       "(caps / %d instances): %s", _instances(), type(exc).__name__)
        return _mem_check(group, key, per_day, now, count_auto), "memory"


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
    now = q["now"]
    if q["daily"] == "memory":
        if _day(now) == _mem_day:
            _mem_undo(q["group"], q["key"], q["count_auto"])
        return
    try:
        coll = get_db()[COLLECTION]
        inc = {"total": -1, **({"auto_total": -1} if q["count_auto"] else {})}
        await coll.update_one({"_id": total_doc_id(now)}, {"$inc": inc})
        await coll.update_one({"_id": client_doc_id(q["group"], q["key"], now)},
                              {"$inc": {"count": -1}})
    except Exception as exc:
        logger.warning("rate_limit refund failed: %s", type(exc).__name__)


async def _own_daily(group: str, key: str, per_day: int, now: datetime) -> bool:
    """Per-client daily count for a group with its own counters; True when over.

    One small document per (day, group, client) with a TTL, like the LLM groups. While
    MongoDB fails, a per-process counter with the limit divided by the max instances.
    """
    try:
        coll = get_db()[COLLECTION]
        doc_id = f"{group}:{_day(now)}:{key}"
        doc = await coll.find_one_and_update(
            {"_id": doc_id}, {"$inc": {"count": 1}, "$set": {"expires_at": _expires_at(now)}},
            upsert=True, return_document=True, projection={"count": 1})
        over = doc.get("count", 0) > per_day
        if over:
            await coll.update_one({"_id": doc_id}, {"$inc": {"count": -1}})
        return over
    except Exception as exc:
        logger.warning("%s daily check failed, using per-process counter: %s",
                       group, type(exc).__name__)
        _mem_roll(_day(now))
        bucket = (group, key)
        count = _mem_clients.get(bucket, 0) + 1
        if count > _share(per_day) or (bucket not in _mem_clients
                                       and len(_mem_clients) >= _MEM_MAX_CLIENTS):
            return True
        _mem_clients[bucket] = count
        return False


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
        over = await _own_daily(group, key, getattr(settings, day_name), now)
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


async def _signed_in(request: Request) -> bool:
    """True only for a verified Firebase identity; a missing, malformed or fake token is
    anonymous here (the route's own auth dependency still decides whether to reject it)."""
    if not request.headers.get("authorization"):
        return False
    try:
        return await optional_user(request) is not None
    except ApiError:
        return False
    except Exception as exc:  # cert fetch trouble etc.: treat as anonymous
        logger.warning("rate_limit identity check failed: %s", type(exc).__name__)
        return False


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

        # Only signed-out "auto" calls use (and are refused by) the auto total.
        count_auto = group == "auto" and not await _signed_in(request)

        # Remember what was counted so a route can refund it (see refund_quota).
        request.state.quota = {"group": group, "key": key, "now": now,
                               "window": int(_now() // 60), "daily": False,
                               "count_auto": count_auto}
        kind, store = await _check_daily(group, key, per_day, now, count_auto)
        request.state.quota["daily"] = store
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
