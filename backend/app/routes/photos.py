"""
Trail photos endpoint: serves photos cached in MongoDB, zero external calls at request time.

Main source (Stage 4.5a): `trail_photos_v2`, one doc per trail_id with up to 6 photos taken near the
route (Wikimedia Commons, Mapillary, NPS), each with credit and a reusable licence. Filled by
    python -m data_engineering.quality.run --steps photos
Fallback: the legacy Unsplash cache (`trail_photos`, python -m backend.scripts.cache_trail_photos).
"""

import logging
import math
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


# Same relevance limit as the batch (data_engineering.quality.photo_rules.MAX_DISTANCE_M).
MAX_DISTANCE_M = 300.0
_M_PER_DEG = 111_320.0


def _dist_to_paths_m(paths: list, lat: float, lng: float) -> float:
    """Metres from (lat, lng) to the nearest point on any polyline of [lng, lat] points.

    Local equirectangular projection around the photo (exact enough within a few km).
    """
    kx = math.cos(math.radians(lat)) * _M_PER_DEG
    best = math.inf
    for path in paths:
        pts = [((c[0] - lng) * kx, (c[1] - lat) * _M_PER_DEG) for c in path if len(c) >= 2]
        if len(pts) == 1:
            best = min(best, math.hypot(*pts[0]))
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            dx, dy = bx - ax, by - ay
            L = dx * dx + dy * dy
            t = 0.0 if L == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L))
            best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def _near_current_route(photos: list, paths: Optional[list], loc: Optional[dict]) -> list:
    """Drop stored photos that sit farther than MAX_DISTANCE_M from the trail's CURRENT route.

    Covers routes that changed after the photo batch ran. NPS park-level photos and photos with no
    coordinates keep their own rule; with neither a route nor a location nothing can be checked.
    """
    has_loc = bool(loc) and loc.get("lat") is not None and loc.get("lng") is not None
    if not paths and not has_loc:
        return photos
    out = []
    for p in photos:
        if p.get("source") == "nps" or p.get("lat") is None or p.get("lng") is None:
            out.append(p)
            continue
        if paths:
            d = _dist_to_paths_m(paths, p["lat"], p["lng"])
        else:
            d = _dist_to_paths_m([[[loc["lng"], loc["lat"]]]], p["lat"], p["lng"])
        if d <= MAX_DISTANCE_M:
            out.append(p)
    return out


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
            # One route read (or the location when no route exists): re-check relevance at read time.
            route = await db.trail_routes.find_one({"trail_id": trail_id}, {"_id": 0, "paths": 1})
            paths = route.get("paths") if route else None
            loc = None if paths else await db.trail_locations.find_one(
                {"trail_id": trail_id}, {"_id": 0, "lat": 1, "lng": 1})
            live = _near_current_route(live, paths, loc)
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
