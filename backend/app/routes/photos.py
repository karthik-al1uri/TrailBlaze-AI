"""
Trail photos endpoint: serves photos cached in MongoDB, zero external calls at request time.

Main source (Stage 4.5a): `trail_photos_v2`, one doc per trail_id with up to 6 photos taken near the
route (Wikimedia Commons, Mapillary, NPS), each with credit and a reusable licence. Filled by
    python -m data_engineering.quality.run --steps photos
Fallback: the legacy Unsplash cache (`trail_photos`, python -m backend.scripts.cache_trail_photos).
"""

import logging
import time
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.services.trail_lookup import resolve_trail, trail_ref_filter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/photos", tags=["photos"])


PHOTO_LABEL = "Photo near this trail"
MAX_PHOTOS = 6


class TrailPhoto(BaseModel):
    title: str
    url: str
    thumb_url: str
    description: str = ""
    photographer: Optional[str] = None
    photographer_url: Optional[str] = None
    unsplash_link: Optional[str] = None
    # Stage 4.5a (contract section 3)
    credit: Optional[str] = None
    license: Optional[str] = None
    license_url: Optional[str] = None
    source: Optional[str] = None  # wikimedia | mapillary | nps
    source_page_url: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None
    distance_m: Optional[float] = None
    lat: Optional[float] = None
    lng: Optional[float] = None


def _live(photos: list) -> list:
    """Drop photos whose signed url has expired (Mapillary `expires_at`, unix seconds)."""
    now = time.time()
    return [p for p in photos if not p.get("expires_at") or p["expires_at"] > now]


class PhotoResponse(BaseModel):
    trail_name: str
    photos: List[TrailPhoto]
    label: str = PHOTO_LABEL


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
        if not name:
            name = trail["name"] if trail else trail_id
        v2 = await db.trail_photos_v2.find_one({"trail_id": trail_id}, {"_id": 0, "photos": 1})
        live = _live(v2["photos"]) if v2 and v2.get("photos") else []
        if live:
            return PhotoResponse(trail_name=name, photos=[
                TrailPhoto(**{**p, "description": p.get("description") or p.get("title") or ""})
                for p in live[:MAX_PHOTOS]])
        cached = await db.trail_photos.find_one({"trail_id": trail_id}, {"_id": 0})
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
