"""
Trail photos endpoint — serves cached Unsplash photos from MongoDB.
Photos are pre-fetched by the one-time pipeline:
    python -m backend.scripts.cache_trail_photos

Zero API calls at request time — instant responses.
"""

import logging
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.services.trail_lookup import resolve_trail, trail_ref_filter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/photos", tags=["photos"])


class TrailPhoto(BaseModel):
    title: str
    url: str
    thumb_url: str
    description: str
    photographer: Optional[str] = None
    photographer_url: Optional[str] = None
    unsplash_link: Optional[str] = None


class PhotoResponse(BaseModel):
    trail_name: str
    photos: List[TrailPhoto]


@router.get("", response_model=PhotoResponse)
async def get_trail_photos(
    name: Optional[str] = Query(None, description="Legacy: trail name to search photos for"),
    trail_id: Optional[str] = Query(None, description="Stable trail_id"),
    location: str = Query("", description="Optional location hint"),
):
    """
    Get trail photos from the MongoDB cache (pre-fetched from Unsplash).
    Run `python -m backend.scripts.cache_trail_photos` to populate the cache.
    """
    db = get_db()
    if not name and not trail_id:
        raise HTTPException(status_code=422, detail="Provide trail_id or name")
    cached = None
    if trail_id:
        trail = await resolve_trail(db, trail_id, {"_id": 0, "name": 1, "trail_id": 1})
        if trail and trail.get("trail_id"):
            trail_id = trail["trail_id"]  # old ids resolve to the current one
        cached = await db.trail_photos.find_one({"trail_id": trail_id}, {"_id": 0})
        if not name:
            name = trail["name"] if trail else trail_id
    if not cached and name:
        # Legacy name lookup; skip docs already tagged with another trail's id.
        flt = {"trail_name": name}
        if trail_id:
            flt["trail_id"] = {"$exists": False}
        cached = await db.trail_photos.find_one(flt, {"_id": 0})

    if cached and cached.get("photos"):
        photos = [TrailPhoto(**p) for p in cached["photos"]]
        return PhotoResponse(trail_name=name, photos=photos)

    # No cached photos — return empty list (UI shows gradient placeholder)
    return PhotoResponse(trail_name=name, photos=[])
