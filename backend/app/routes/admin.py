"""Admin API (every route requires a uid listed in ADMIN_UIDS)."""

import re
import json
from collections import Counter
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.routes.reviews import accuracy_counts, public_filter
from backend.app.services.auth import is_admin_email, require_admin
from backend.app.services.errors import not_found
from backend.app.services.timefmt import iso_utc
from backend.app.services.rate_limit import user_quota_id

router = APIRouter(prefix="/api/admin", tags=["admin"],
                   dependencies=[Depends(require_admin)])


def _day(offset_days: int = 0) -> str:
    return f"{datetime.now(timezone.utc) - timedelta(days=offset_days):%Y-%m-%d}"


def _iso(value):
    return iso_utc(value) if isinstance(value, datetime) else value


def _real_reviews() -> dict:
    """Reviews written by accounts (sample/seeded ones excluded unless dev flag)."""
    if settings.SHOW_SAMPLE_REVIEWS:
        return {}
    return {"uid": {"$exists": True, "$ne": None}, "is_sample": {"$ne": True}}


async def _user_row(db, doc: dict) -> dict:
    uid = doc["_id"]
    today = await db.user_quota.find_one({"_id": user_quota_id(uid, datetime.now(timezone.utc))})
    return {
        "uid": uid,
        "name": doc.get("name"),
        "email": doc.get("email"),
        "photo_url": doc.get("photo_url"),
        "created_at": _iso(doc.get("created_at")),
        "last_seen_at": _iso(doc.get("last_seen_at")),
        "ai_enabled": bool(doc.get("ai_enabled")),
        "is_admin": is_admin_email(doc.get("email"), doc.get("email_verified")),
        "ai_calls_today": (today or {}).get("count", 0),
        "ai_calls_total": await db.ai_usage.count_documents({"uid": uid}),
        "reviews_count": await db.reviews.count_documents({"uid": uid}),
    }


@router.get("/overview")
async def overview(days: int = Query(14, ge=1, le=90)):
    db = get_db()
    since = _day(days - 1)
    rows = await db.ai_usage.aggregate([
        {"$match": {"day": {"$gte": since}}},
        {"$group": {"_id": "$day", "calls": {"$sum": 1},
                    "input_tokens": {"$sum": "$input_tokens"},
                    "output_tokens": {"$sum": "$output_tokens"},
                    "cost_usd": {"$sum": "$cost_usd"}}},
    ]).to_list(None)
    by_day = {r["_id"]: r for r in rows}
    ai_by_day = []
    for i in range(days - 1, -1, -1):
        d = _day(i)
        r = by_day.get(d, {})
        ai_by_day.append({
            "day": d, "calls": r.get("calls", 0),
            "input_tokens": r.get("input_tokens", 0),
            "output_tokens": r.get("output_tokens", 0),
            "cost_usd": round(r.get("cost_usd", 0.0), 6)})
    # Calls today per answering model (model name and a count only).
    models_today = await db.ai_usage.aggregate([
        {"$match": {"day": _day(0), "model": {"$ne": None}}},
        {"$group": {"_id": "$model", "calls": {"$sum": 1},
                    "fallbacks": {"$sum": {"$cond": [{"$ifNull": ["$fallback_reason", False]}, 1, 0]}}}},
        {"$sort": {"calls": -1}},
    ]).to_list(None)
    week_ago = datetime.now(timezone.utc) - timedelta(days=7)
    up = await db.ai_feedback.count_documents({"rating": "up"})
    down = await db.ai_feedback.count_documents({"rating": "down"})
    real = _real_reviews()
    return {
        "users_total": await db.users.count_documents({}),
        "users_ai_enabled": await db.users.count_documents({"ai_enabled": True}),
        "active_users_7d": await db.users.count_documents({"last_seen_at": {"$gte": week_ago}}),
        "ai_by_day": ai_by_day,
        "ai_models_today": [{"model": r["_id"], "calls": r["calls"], "fallbacks": r["fallbacks"]}
                            for r in models_today],
        "ai_cost_total_usd": round(sum(r["cost_usd"] for r in ai_by_day), 6),
        "thumbs": {"up": up, "down": down,
                   "up_rate": round(up / (up + down), 3) if up + down else 0},
        "reviews_total": await db.reviews.count_documents(real),
        "reviews_reported": await db.reviews.count_documents(
            {**real, "report_count": {"$gt": 0}}),
        "client_errors_7d": await db.client_errors.count_documents(
            {"created_at": {"$gte": week_ago}}),
        "feedback_new": await db.feedback.count_documents({"status": "new"}),
        "access_requests_pending": await db.ai_access_requests.count_documents(
            {"status": "pending"}),
    }


@router.get("/users")
async def users(limit: int = Query(500, ge=1, le=1000)):
    db = get_db()
    docs = await db.users.find({}).sort("created_at", -1).limit(limit).to_list(limit)
    return [await _user_row(db, d) for d in docs]


class UserPatch(BaseModel):
    ai_enabled: bool


@router.patch("/users/{uid}")
async def patch_user(uid: str, body: UserPatch, admin: dict = Depends(require_admin)):
    db = get_db()
    doc = await db.users.find_one_and_update(
        {"_id": uid}, {"$set": {"ai_enabled": body.ai_enabled}}, return_document=True)
    if not doc:
        raise not_found("User not found.")
    if body.ai_enabled:
        await db.ai_access_requests.update_one(
            {"_id": uid, "status": "pending"},
            {"$set": {"status": "approved", "decided_at": datetime.now(timezone.utc),
                      "decided_by": admin["uid"]}})
    return await _user_row(db, doc)


_WS = re.compile(r"\s+")


@router.get("/questions")
async def questions(days: int = Query(30, ge=1, le=365), limit: int = Query(20, ge=1, le=100)):
    db = get_db()
    since = datetime.now(timezone.utc) - timedelta(days=days)
    counter: Counter = Counter()
    async for m in db.chat_history.find(
            {"role": "user", "timestamp": {"$gte": since}}, {"content": 1}).limit(20000):
        q = _WS.sub(" ", (m.get("content") or "").strip().lower())
        if q:
            counter[q] += 1
    down = await db.ai_feedback.find(
        {"rating": "down", "created_at": {"$gte": since}}
    ).sort("created_at", -1).limit(limit).to_list(limit)
    # The latest answered questions with the model that answered (model name only).
    recent = []
    async for a in db.chat_history.find(
            {"role": "assistant", "model": {"$exists": True}, "timestamp": {"$gte": since}},
            {"session_id": 1, "timestamp": 1, "model": 1, "fallback_reason": 1}
    ).sort("timestamp", -1).limit(limit):
        prev = await db.chat_history.find_one(
            {"session_id": a["session_id"], "role": "user", "timestamp": {"$lte": a["timestamp"]}},
            {"content": 1}, sort=[("timestamp", -1)])
        recent.append({
            "question": _WS.sub(" ", ((prev or {}).get("content") or "").strip())[:300],
            "model": a.get("model"), "fallback_reason": a.get("fallback_reason"),
            "created_at": _iso(a.get("timestamp"))})
    return {
        "top": [{"question": q, "count": c} for q, c in counter.most_common(limit)],
        "recent": recent,
        "thumbs_down": [{
            "question": d.get("question", ""),
            "answer_snippet": d.get("answer_snippet", ""),
            "reason": d.get("reason"), "comment": d.get("comment"),
            "model": d.get("model"),
            "created_at": _iso(d.get("created_at"))} for d in down],
    }


@router.get("/reviews")
async def admin_reviews(filter: str = Query("all", pattern="^(all|reported|hidden)$"),
                        limit: int = Query(100, ge=1, le=500)):
    db = get_db()
    query = dict(_real_reviews())
    if filter == "reported":
        query["report_count"] = {"$gt": 0}
    elif filter == "hidden":
        query["hidden"] = True
    docs = await db.reviews.find(query).sort("reported_at", -1).limit(limit).to_list(limit)
    visible = await db.reviews.find({"$and": [_real_reviews(), public_filter()]}).to_list(None)
    return {
        "accuracy": accuracy_counts(visible),
        "reviews": [{
            "id": str(d["_id"]), "trail_id": d.get("trail_id"),
            "trail_name": d.get("trail_name"), "rating": d.get("rating"),
            "body": d.get("body", ""), "accuracy": d.get("accuracy", {}),
            "condition_tags": d.get("condition_tags", []),
            "report_count": d.get("report_count", 0),
            "hidden": bool(d.get("hidden")),
            "created_at": _iso(d.get("reported_at"))} for d in docs],
    }


class HideBody(BaseModel):
    hidden: bool


@router.post("/reviews/{review_id}/hide")
async def hide_review(review_id: str, body: HideBody):
    from bson import ObjectId
    from bson.errors import InvalidId
    try:
        oid = ObjectId(review_id)
    except (InvalidId, TypeError):
        raise not_found("Review not found.")
    res = await get_db().reviews.update_one({"_id": oid}, {"$set": {"hidden": body.hidden}})
    if res.matched_count == 0:
        raise not_found("Review not found.")
    return {"id": review_id, "hidden": body.hidden}


def _stored(doc: dict) -> dict:
    out = {}
    for k, v in doc.items():
        out["id" if k == "_id" else k] = _iso(v) if isinstance(v, datetime) else (
            str(v) if k == "_id" else v)
    return out


@router.get("/client-errors")
async def client_errors(limit: int = Query(100, ge=1, le=500)):
    docs = await get_db().client_errors.find({}).sort("created_at", -1).limit(limit).to_list(limit)
    return [_stored(d) for d in docs]


@router.get("/feedback")
async def feedback(limit: int = Query(100, ge=1, le=500)):
    docs = await get_db().feedback.find({}).sort("created_at", -1).limit(limit).to_list(limit)
    return [_stored(d) for d in docs]


@router.get("/top-trails")
async def top_trails(days: int = Query(30, ge=1, le=365), limit: int = Query(20, ge=1, le=100)):
    db = get_db()
    rows = await db.trail_views.aggregate([
        {"$match": {"day": {"$gte": _day(days - 1)}}},
        {"$group": {"_id": "$trail_id", "views": {"$sum": "$count"}}},
        {"$sort": {"views": -1}}, {"$limit": limit},
    ]).to_list(limit)
    names = {t["trail_id"]: t.get("name") async for t in db.trails.find(
        {"trail_id": {"$in": [r["_id"] for r in rows]}}, {"trail_id": 1, "name": 1})}
    return [{"trail_id": r["_id"], "name": names.get(r["_id"]), "views": r["views"]}
            for r in rows]


@router.get("/access-requests")
async def access_requests(status: str = Query("pending", pattern="^(pending|all)$"),
                          limit: int = Query(200, ge=1, le=500)):
    db = get_db()
    query = {"status": "pending"} if status == "pending" else {}
    docs = await db.ai_access_requests.find(query).sort("created_at", -1).limit(limit).to_list(limit)
    users = {u["_id"]: u async for u in db.users.find(
        {"_id": {"$in": [d["_id"] for d in docs]}}, {"name": 1, "email": 1})}
    return [{
        "uid": d["_id"], "name": users.get(d["_id"], {}).get("name"),
        "email": users.get(d["_id"], {}).get("email"), "note": d.get("note", ""),
        "status": d.get("status"), "created_at": _iso(d.get("created_at")),
        "decided_at": _iso(d.get("decided_at"))} for d in docs]


class Decision(BaseModel):
    decision: str = Field(pattern="^(approve|deny)$")


@router.post("/access-requests/{uid}")
async def decide_access_request(uid: str, body: Decision, admin: dict = Depends(require_admin)):
    db = get_db()
    status = "approved" if body.decision == "approve" else "denied"
    req = await db.ai_access_requests.find_one_and_update(
        {"_id": uid},
        {"$set": {"status": status, "decided_at": datetime.now(timezone.utc),
                  "decided_by": admin["uid"]}})
    if not req:
        raise not_found("Request not found.")
    if status == "approved":
        res = await db.users.update_one({"_id": uid}, {"$set": {"ai_enabled": True}})
        enabled = res.matched_count > 0
    else:
        user = await db.users.find_one({"_id": uid}, {"ai_enabled": 1})
        enabled = bool((user or {}).get("ai_enabled"))
    return {"uid": uid, "status": status, "ai_enabled": enabled}


def _jsonable(value):
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_jsonable(v) for v in value]
    if isinstance(value, datetime):
        return iso_utc(value)
    if type(value).__name__ == "ObjectId":
        return str(value)
    return value


@router.get("/export")
async def export_backup():
    """Full JSON backup for the owner (not anonymized)."""
    db = get_db()
    now = datetime.now(timezone.utc)
    data = {}
    for name in ("users", "reviews", "ai_feedback", "ai_access_requests"):
        data[name] = [_jsonable(d) async for d in db[name].find({})]
    payload = {"exported_at": iso_utc(now),
               "counts": {k: len(v) for k, v in data.items()}, **data}
    return Response(
        content=json.dumps(payload),
        media_type="application/json",
        headers={"Content-Disposition":
                 f'attachment; filename="trailblaze-backup-{now:%Y-%m-%d}.json"'})
