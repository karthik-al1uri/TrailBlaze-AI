"""Trail condition reports — crowdsourced trail status."""

from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.services.trail_lookup import resolve_trail, trail_ref_filter

router = APIRouter(prefix="/api/conditions", tags=["conditions"])

VALID_CONDITIONS = [
    "Clear", "Muddy", "Snow", "Icy",
    "Downed Tree", "Washed Out",
]


class ConditionReport(BaseModel):
    trail_name: str
    trail_id: Optional[str] = None
    condition: str
    note: Optional[str] = None


@router.post("/report")
async def submit_condition(report: ConditionReport):
    if report.condition not in VALID_CONDITIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid condition. Must be one of: {VALID_CONDITIONS}",
        )
    if report.note and len(report.note) > 200:
        raise HTTPException(
            status_code=400,
            detail="Note must be 200 characters or less",
        )
    db = get_db()
    trail = await resolve_trail(
        db, report.trail_id or report.trail_name, {"_id": 0, "trail_id": 1}
    )
    doc = {
        "trail_name": report.trail_name,
        "condition": report.condition,
        "note": report.note or "",
        "reported_at": datetime.now(timezone.utc),
    }
    if trail and trail.get("trail_id"):
        doc["trail_id"] = trail["trail_id"]
    result = await db.conditions.insert_one(doc)
    doc["id"] = str(result.inserted_id)
    doc.pop("_id", None)
    return doc


@router.get("/recent")
async def get_recent_conditions(limit: int = 15):
    db = get_db()
    reports = (
        await db.conditions.find({})
        .sort("reported_at", -1)
        .limit(limit)
        .to_list(limit)
    )
    for r in reports:
        r["id"] = str(r.pop("_id"))
        if hasattr(r.get("reported_at"), "isoformat"):
            r["reported_at"] = r["reported_at"].isoformat()
    return reports


@router.get("/{trail_ref}")
async def get_conditions(trail_ref: str, limit: int = 5):
    db = get_db()
    reports = (
        await db.conditions.find(await trail_ref_filter(db, trail_ref))
        .sort("reported_at", -1)
        .limit(limit)
        .to_list(limit)
    )
    for r in reports:
        r["id"] = str(r.pop("_id"))
    return reports
