"""Trail and Trailhead API routes."""

from typing import Optional, List
from fastapi import APIRouter, Query, HTTPException
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.models.trail import (
    TrailResponse,
    TrailListResponse,
    TrailheadResponse,
    TrailheadListResponse,
)

router = APIRouter(prefix="/api/trails", tags=["trails"])


class MapTrail(BaseModel):
    name: str
    difficulty: Optional[str] = None
    length_miles: Optional[float] = None
    elevation_gain_ft: Optional[float] = None
    manager: Optional[str] = None
    region: Optional[str] = None
    source: Optional[str] = None
    location: Optional[str] = None
    nearby_city: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    hiking: Optional[bool] = None
    dogs: Optional[str] = None
    surface: Optional[str] = None
    avg_rating: Optional[float] = None
    review_count: int = 0
    hp_rating: Optional[float] = None
    hp_summary: Optional[str] = None
    hp_condition: Optional[str] = None


class MapTrailsResponse(BaseModel):
    trails: List[MapTrail]
    total: int


@router.get("/featured", response_model=MapTrailsResponse)
async def get_featured_trails(
    limit: int = Query(10000, ge=1, le=10000),
    difficulty: Optional[str] = Query(None),
):
    """Return ALL trails with coordinates from cached centroids."""
    from ai.services.geography import get_region_for_manager

    db = get_db()
    query = {
        "difficulty": {"$in": ["easy", "moderate", "hard"]},
    }
    if difficulty:
        query["difficulty"] = difficulty

    cursor = db.trails.find(query, {"_id": 0}).limit(limit)
    raw = await cursor.to_list(length=limit)

    # Batch-load cached COTREX centroids for all trail names
    trail_names = [t.get("name", "") for t in raw if t.get("name")]
    centroid_cursor = db.trail_centroids.find(
        {"name": {"$in": trail_names}}, {"_id": 0}
    )
    centroid_list = await centroid_cursor.to_list(length=len(trail_names))
    centroid_map = {c["name"]: (c["lat"], c["lng"]) for c in centroid_list}

    trails = []
    for t in raw:
        name = t.get("name", "")
        manager = t.get("manager", "")
        region = get_region_for_manager(manager)
        reviews = t.get("reviews", [])
        ratings = [r.get("rating", 0) for r in reviews if isinstance(r, dict) and r.get("rating")]
        avg = sum(ratings) / len(ratings) if ratings else None

        # Prefer COTREX centroid, fall back to manager region center
        coords = centroid_map.get(name)
        if coords:
            lat, lng = coords
        elif region:
            lat, lng = region[2], region[3]
        else:
            lat, lng = None, None

        trails.append(MapTrail(
            name=name,
            difficulty=t.get("difficulty"),
            length_miles=t.get("length_miles"),
            elevation_gain_ft=t.get("elevation_gain_ft"),
            manager=manager,
            region=t.get("region") or (region[0] if region else None),
            source=t.get("source", "cotrex"),
            location=region[0] if region else t.get("region") or manager,
            nearby_city=region[1] if region else "",
            lat=lat,
            lng=lng,
            hiking=t.get("hiking"),
            dogs=t.get("dogs"),
            surface=t.get("surface"),
            avg_rating=round(avg, 1) if avg else None,
            review_count=len(reviews),
            hp_rating=t.get("hp_rating"),
            hp_summary=t.get("hp_summary"),
            hp_condition=t.get("hp_condition"),
        ))

    # Filter to only trails that have coordinates
    trails = [t for t in trails if t.lat is not None]

    return MapTrailsResponse(trails=trails, total=len(trails))


@router.get("", response_model=TrailListResponse)
async def list_trails(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    difficulty: Optional[str] = Query(None, pattern="^(easy|moderate|hard|unknown)$"),
    hiking: Optional[bool] = None,
    bike: Optional[bool] = None,
    dogs: Optional[str] = None,
    search: Optional[str] = None,
):
    """
    List trails with pagination and optional filters.
    """
    db = get_db()
    query = {}

    if difficulty:
        query["difficulty"] = difficulty
    if hiking is not None:
        query["hiking"] = hiking
    if bike is not None:
        query["bike"] = bike
    if dogs:
        query["dogs"] = {"$regex": dogs, "$options": "i"}
    if search:
        query["name"] = {"$regex": search, "$options": "i"}

    total = await db.trails.count_documents(query)
    skip = (page - 1) * page_size

    cursor = db.trails.find(query, {"_id": 0}).skip(skip).limit(page_size)
    trails = await cursor.to_list(length=page_size)

    return TrailListResponse(
        trails=[TrailResponse(**t) for t in trails],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/nearby")
async def get_nearby_trails(
    lat: float,
    lng: float,
    radius_miles: float = 5.0,
    limit: int = 5,
    exclude_name: Optional[str] = None,
):
    """Returns trails within radius_miles of lat/lng using trail_centroids collection."""
    from math import radians, sin, cos, sqrt, atan2

    deg_radius = radius_miles / 69.0
    db = get_db()

    # Query centroids collection for nearby coordinates
    centroid_query: dict = {
        "lat": {"$gte": lat - deg_radius, "$lte": lat + deg_radius},
        "lng": {"$gte": lng - deg_radius, "$lte": lng + deg_radius},
    }
    if exclude_name:
        centroid_query["name"] = {"$ne": exclude_name}

    centroid_cursor = db.trail_centroids.find(centroid_query, {"_id": 0}).limit(limit * 5)
    centroids = await centroid_cursor.to_list(length=limit * 5)

    if not centroids:
        return []

    def haversine(lat1, lng1, lat2, lng2):
        R = 3959  # Earth radius in miles
        dlat = radians(lat2 - lat1)
        dlng = radians(lng2 - lng1)
        a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng / 2) ** 2
        return R * 2 * atan2(sqrt(a), sqrt(1 - a))

    # Filter by actual haversine distance and sort
    nearby_centroids = []
    for c in centroids:
        dist = haversine(lat, lng, c["lat"], c["lng"])
        if dist <= radius_miles:
            nearby_centroids.append({"name": c["name"], "lat": c["lat"], "lng": c["lng"], "dist": round(dist, 1)})
    nearby_centroids.sort(key=lambda x: x["dist"])
    nearby_centroids = nearby_centroids[:limit]

    if not nearby_centroids:
        return []

    # Fetch full trail docs for the nearby names
    names = [c["name"] for c in nearby_centroids]
    trail_cursor = db.trails.find({"name": {"$in": names}}, {"_id": 0})
    trail_docs = await trail_cursor.to_list(length=len(names))
    trail_map = {t["name"]: t for t in trail_docs}

    # Build response with distance field as plain dicts
    results = []
    for c in nearby_centroids:
        t = trail_map.get(c["name"])
        if t:
            resp = TrailResponse(**t).model_dump()
            resp["distance_from_here_miles"] = c["dist"]
            results.append(resp)
    return results


@router.get("/by-region/{region}")
async def get_trails_by_region(
    region: str,
    difficulty: Optional[str] = None,
    limit: int = 50,
    source: Optional[str] = None,
):
    """Return trails filtered by region, with optional difficulty and source filters."""
    db = get_db()
    query: dict = {"region": region}
    if difficulty:
        query["difficulty"] = difficulty
    if source:
        query["source"] = source
    cursor = db.trails.find(query, {"_id": 0}).limit(limit)
    trails = await cursor.to_list(length=limit)
    return [TrailResponse(**t) for t in trails]


@router.get("/search/{name}", response_model=TrailListResponse)
async def search_trails_by_name(
    name: str,
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    """Search trails by name (case-insensitive partial match)."""
    db = get_db()
    query = {"name": {"$regex": name, "$options": "i"}}
    total = await db.trails.count_documents(query)
    skip = (page - 1) * page_size

    cursor = db.trails.find(query, {"_id": 0}).skip(skip).limit(page_size)
    trails = await cursor.to_list(length=page_size)

    return TrailListResponse(
        trails=[TrailResponse(**t) for t in trails],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/{cotrex_fid}", response_model=TrailResponse)
async def get_trail(cotrex_fid: int):
    """Get a single trail by its COTREX FID."""
    db = get_db()
    trail = await db.trails.find_one({"cotrex_fid": cotrex_fid}, {"_id": 0})
    if not trail:
        raise HTTPException(status_code=404, detail="Trail not found")
    return TrailResponse(**trail)


# --- Trailheads ---

trailheads_router = APIRouter(prefix="/api/trailheads", tags=["trailheads"])


@trailheads_router.get("", response_model=TrailheadListResponse)
async def list_trailheads(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    search: Optional[str] = None,
):
    """List trailheads with pagination."""
    db = get_db()
    query = {}
    if search:
        query["name"] = {"$regex": search, "$options": "i"}

    total = await db.trailheads.count_documents(query)
    skip = (page - 1) * page_size

    cursor = db.trailheads.find(query, {"_id": 0}).skip(skip).limit(page_size)
    trailheads = await cursor.to_list(length=page_size)

    return TrailheadListResponse(
        trailheads=[TrailheadResponse(**th) for th in trailheads],
        total=total,
        page=page,
        page_size=page_size,
    )


@trailheads_router.get("/{cotrex_fid}", response_model=TrailheadResponse)
async def get_trailhead(cotrex_fid: int):
    """Get a single trailhead by its COTREX FID."""
    db = get_db()
    th = await db.trailheads.find_one({"cotrex_fid": cotrex_fid}, {"_id": 0})
    if not th:
        raise HTTPException(status_code=404, detail="Trailhead not found")
    return TrailheadResponse(**th)
