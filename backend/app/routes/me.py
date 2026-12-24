"""Current account: profile, quota and account deletion."""

from datetime import datetime, timedelta, timezone

from typing import Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services.auth import require_user
from backend.app.services.rate_limit import feedback_rate_limit, user_quota_id
from backend.app.services.timefmt import iso_utc

router = APIRouter(prefix="/api/me", tags=["me"])


@router.get("")
async def get_me(user: dict = Depends(require_user)):
    now = datetime.now(timezone.utc)
    quota = await get_db().user_quota.find_one({"_id": user_quota_id(user["uid"], now)})
    req = await get_db().ai_access_requests.find_one({"_id": user["uid"]})
    access = "approved" if user["ai_enabled"] else (req or {}).get("status", "none")
    resets = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return {
        "uid": user["uid"],
        "name": user["name"],
        "email": user["email"],
        "photo_url": user["photo_url"],
        "ai_enabled": user["ai_enabled"],
        "is_admin": user["is_admin"],
        "ai_access": access,
        "ai_quota": {
            "limit": settings.USER_AI_DAILY_QUOTA,
            "used": (quota or {}).get("count", 0),
            "resets_at": iso_utc(resets),
        },
    }


class AccessRequest(BaseModel):
    note: Optional[str] = Field(None, max_length=300)


@router.post("/ai-access-request", dependencies=[Depends(feedback_rate_limit())])
async def request_ai_access(body: AccessRequest = AccessRequest(),
                            user: dict = Depends(require_user)):
    if user["ai_enabled"]:
        return {"status": "approved"}
    now = datetime.now(timezone.utc)
    await get_db().ai_access_requests.update_one(
        {"_id": user["uid"]},
        {"$set": {"uid": user["uid"], "note": body.note or "", "status": "pending",
                  "decided_at": None, "decided_by": None},
         "$setOnInsert": {"created_at": now}},
        upsert=True)
    return {"status": "pending"}


@router.delete("", status_code=204)
async def delete_me(user: dict = Depends(require_user)):
    """Delete everything stored for this user; anonymous cost rows are kept."""
    db = get_db()
    uid = user["uid"]
    session_ids = [s["session_id"] async for s in db.sessions.find(
        {"uid": uid}, {"session_id": 1})]
    if session_ids:
        await db.chat_history.delete_many({"session_id": {"$in": session_ids}})
    await db.sessions.delete_many({"uid": uid})
    await db.ai_feedback.delete_many({"uid": uid})
    await db.reviews.delete_many({"uid": uid})
    await db.conditions.delete_many({"uid": uid})
    await db.itineraries.delete_many({"uid": uid})
    await db.ai_access_requests.delete_many({"uid": uid})
    await db.user_quota.delete_many({"uid": uid})
    await db.ai_usage.update_many({"uid": uid}, {"$unset": {"uid": ""}})
    await db.users.delete_one({"_id": uid})
    return Response(status_code=204)
