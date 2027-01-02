"""Trail and Trailhead API routes."""

import asyncio
import re
from typing import Optional, List
import requests
from fastapi import APIRouter, Query, HTTPException, Response
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.models.trail import (
    TrailResponse,
    TrailListResponse,
    TrailheadResponse,
    TrailheadListResponse,
)
from backend.app.services import trail_metrics as tm
from backend.app.services.scoring import calculate_trailblaze_score
from backend.app.services.crowd_predictor import predict_crowd, parse_target_date
from backend.app.services.seasonal_analyzer import analyze_seasonal_scores
from backend.app.services.trail_lookup import find_by_trail_id, is_trail_id, resolve_trail, location_for, locations_for

router = APIRouter(prefix="/api/trails", tags=["trails"])


class MapTrail(BaseModel):
    trail_id: Optional[str] = None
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
    dogs: Optional[str] = None
    surface: Optional[str] = None
    avg_rating: Optional[float] = None
    review_count: int = 0
    hp_summary: Optional[str] = None
    trailblaze_score: Optional[float] = None
    wildlife_alert: Optional[bool] = None
    wildlife_alert_species: Optional[List[str]] = None
    # Stage 4.5a data quality (contract section 1)
    length_source: Optional[str] = None
    listed_length_miles: Optional[float] = None
    mapped_length_miles: Optional[float] = None
    elevation_gain_source: Optional[str] = None
    est_time_min: Optional[int] = None
    # Omitted from /featured when unset (response_model_exclude_none); absent means false / empty.
    low_confidence: Optional[bool] = None
    low_confidence_reasons: Optional[List[str]] = None
    hidden_fields: Optional[List[str]] = None
    exclude_from_map: Optional[bool] = None


class TrailByIdResponse(TrailResponse):
    lat: Optional[float] = None
    lng: Optional[float] = None
    resolved_from: Optional[str] = None  # set when the request used a legacy trail_id
    location: Optional[str] = None  # the manager's area (same as /featured), for the region line
    nearby_city: Optional[str] = None


class MapTrailsResponse(BaseModel):
    trails: List[MapTrail]
    total: int


def _with_trailblaze_score(trail_doc: dict) -> dict:
    """Score from real review stats only. The embedded (synthetic) `reviews` list is never read:
    a doc that was not enriched counts as having no reviews."""
    if trail_doc.get("trailblaze_score") is None:
        n = trail_doc.get("review_count") or 0
        review_summary = {"average_rating": (trail_doc.get("avg_rating") or 0) if n else 0, "total_reviews": n}
        trail_doc["trailblaze_score"] = calculate_trailblaze_score(
            trail_doc,
            reviews=review_summary,
            weather=None,
        )
    return trail_doc


async def _prepared(db, docs: List[dict]) -> List[dict]:
    """Quality fields and real review stats first, then the score (so it uses the corrected numbers)."""
    await tm.enrich(db, docs)
    return [_with_trailblaze_score(t) for t in docs]


def _round(value, digits: int):
    return round(value, digits) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _trimmed_quality(t: dict) -> dict:
    """Data-quality fields for /featured, trimmed like the rest of the payload: only set values,
    numbers rounded; exclude_from_map is never sent (those trails are skipped).

    Also omitted (absent means the default): mapped_length_miles / listed_length_miles when equal to
    length_miles, length_source when "listed", elevation_gain_source when "computed"."""
    out = {}
    for k in tm.QUALITY_FIELDS:
        v = t.get(k)
        if k == "exclude_from_map" or v is None or v is False or v == [] or v == "":
            continue
        out[k] = _round(v, 2) if isinstance(v, float) else v
    length = _round(t.get("length_miles"), 2)
    for k in ("mapped_length_miles", "listed_length_miles"):
        if k in out and length is not None and out[k] == length:
            del out[k]
    if out.get("length_source") == tm.DEFAULT_LENGTH_SOURCE:
        del out["length_source"]
    if out.get("elevation_gain_source") == tm.DEFAULT_ELEVATION_SOURCE:
        del out["elevation_gain_source"]
    return out


async def _map_trails(limit: int, difficulty: Optional[str]) -> List[MapTrail]:
    from ai.services.geography import get_region_for_manager

    db = get_db()
    query: dict = {}
    if difficulty:
        wanted = difficulty.strip().lower()
        if wanted in ("unrated", "unknown"):
            query["difficulty"] = {"$nin": ["easy", "moderate", "hard"]}
        else:
            query["difficulty"] = wanted

    cursor = db.trails.find(query, {"_id": 0}).limit(limit)
    raw = await cursor.to_list(length=limit)

    locations = await locations_for(db, [t.get("trail_id") for t in raw])
    metrics_docs = await tm.metrics_by_id(db, [t.get("trail_id") for t in raw])
    raw = await _prepared(db, raw)

    trails = []
    for t in raw:
        name = t.get("name", "")
        manager = t.get("manager")  # None when the data-quality batch hid a wrong manager
        region = get_region_for_manager(manager or "")

        # Per-trail location (or the data-quality location fix) first, then the manager region center
        m = metrics_docs.get(t.get("trail_id"))
        if m and m.get("exclude_from_map"):
            continue  # no believable in-Colorado location
        loc = tm.effective_location(locations.get(t.get("trail_id")), m)
        if loc:
            lat, lng = loc["lat"], loc["lng"]
        elif region:
            lat, lng = region[2], region[3]
        else:
            lat, lng = None, None

        region_name = t.get("region") or (region[0] if region else None)
        location_name = region[0] if region else t.get("region") or manager
        alert = bool(t.get("wildlife_alert"))
        species = t.get("wildlife_alert_species") or []
        trails.append(MapTrail(
            trail_id=t.get("trail_id"),
            name=name,
            difficulty=t.get("difficulty"),
            length_miles=_round(t.get("length_miles"), 2),
            elevation_gain_ft=_round(t.get("elevation_gain_ft"), 0),
            manager=manager or None,
            region=region_name if region_name != location_name else None,
            source=t.get("source", "cotrex"),
            location=location_name or None,
            nearby_city=(region[1] if region else "") or None,
            lat=_round(lat, 5),
            lng=_round(lng, 5),
            dogs=t.get("dogs"),
            surface=t.get("surface"),
            avg_rating=_round(t.get("avg_rating"), 1) or None,
            review_count=t.get("review_count") or 0,
            hp_summary=t.get("hp_summary") or None,
            trailblaze_score=_round(t.get("trailblaze_score"), 1),
            wildlife_alert=True if alert else None,
            wildlife_alert_species=list(species) if alert and species else None,
            **_trimmed_quality(t),
        ))

    # Filter to only trails that have coordinates
    trails = [t for t in trails if t.lat is not None]

    return trails




@router.get("/featured", response_model=MapTrailsResponse, response_model_exclude_none=True)
async def get_featured_trails(
    limit: int = Query(10000, ge=1, le=10000),
    difficulty: Optional[str] = Query(None),
):
    """Return ALL trails with coordinates, including unrated ones.

    Trails whose difficulty is `unknown` (or missing) are returned too; the UI
    shows them as "Unrated". `difficulty` filters to one value; `unrated` is an
    alias for `unknown`.

    The payload is trimmed to the fields the client reads (map pins, search engine, cards, detail):
    null values are omitted, coordinates are rounded to 5 decimals, scores to 1 decimal, the
    wildlife alert fields appear only when an alert is active, and `region` is omitted when it equals
    `location`. Other fields are dropped because no client code reads them.
    """
    trails = await _map_trails(limit, difficulty)
    return MapTrailsResponse(trails=trails, total=len(trails))


# --- /featured/cards: the few trails of the home's Featured row, without the whole list ---

_CARDS_TTL_S = 60
_cards_cache: dict = {"at": 0.0, "trails": None}  # in-process, read-only: nothing is written anywhere
_PLAIN_NAME = re.compile(r"\b(road|rd|route|county|cr|fr|fs|hwy|highway|bikeway|ditch|access|connector|spur|street)\b|\d{3,}", re.I)
_SHARED_POINT = 6  # this many trails on one point = the region-center fallback, not a trail location
_CO_BOX = (36.9, 41.1, -109.2, -101.9)


_cards_lock_state: dict = {"loop": None, "lock": None}


def _cards_lock() -> asyncio.Lock:
    """The build lock of the cards cache (one per event loop: a lock is bound to the loop that uses it)."""
    loop = asyncio.get_running_loop()
    if _cards_lock_state["loop"] is not loop:
        _cards_lock_state["loop"], _cards_lock_state["lock"] = loop, asyncio.Lock()
    return _cards_lock_state["lock"]


def _norm_name(s: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def pick_featured(trails: List[MapTrail], n: int = 12) -> List[MapTrail]:
    """Good, well spread trails (no roads or route numbers), best score first. The same rule as the
    client's pickFeatured (src/lib/search/engine.ts): a real map point, length >= 1 mi, a known
    difficulty, one trail per name and per half-degree cell."""
    def in_co(t):
        return t.lat is not None and t.lng is not None and _CO_BOX[0] <= t.lat <= _CO_BOX[1] and _CO_BOX[2] <= t.lng <= _CO_BOX[3]
    key = lambda t: f"{t.lat:.4f},{t.lng:.4f}"
    shared: dict = {}
    for t in trails:
        if in_co(t):
            shared[key(t)] = shared.get(key(t), 0) + 1
    pool = [t for t in trails
            if in_co(t) and shared[key(t)] < _SHARED_POINT and not _PLAIN_NAME.search(t.name)
            and isinstance(t.length_miles, (int, float)) and t.length_miles >= 1]
    pool.sort(key=lambda t: (-(t.trailblaze_score if t.trailblaze_score is not None else -1), t.name))
    cells, seen, out = set(), set(), []
    for t in pool:
        name = _norm_name(t.name)
        if name in seen or (t.difficulty or "") == "unknown":
            continue
        cell = (round(t.lat * 2), round(t.lng * 2))
        if cell in cells:
            continue
        cells.add(cell)
        seen.add(name)
        out.append(t)
        if len(out) == n:
            break
    return out


@router.get("/featured/cards", response_model=MapTrailsResponse, response_model_exclude_none=True)
async def get_featured_cards(response: Response, n: int = Query(12, ge=1, le=24)):
    """The trails for the home's Featured row: the best `n` (default 12), same record shape as
    /featured but a few KB instead of the whole list. The list is built in process and reused for
    60 s, so repeat calls are cheap; the answer is cacheable by the browser and CDN for 60 s."""
    import time

    def fresh() -> bool:
        return _cards_cache["trails"] is not None and time.monotonic() - _cards_cache["at"] <= _CARDS_TTL_S

    if not fresh():
        # Single flight: concurrent misses wait for the one build instead of each running it.
        async with _cards_lock():
            if not fresh():
                _cards_cache["trails"] = await _map_trails(10000, None)
                _cards_cache["at"] = time.monotonic()
    picks = pick_featured(_cards_cache["trails"], n)
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=300"
    return MapTrailsResponse(trails=picks, total=len(picks))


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
    trails = await _prepared(db, trails)

    return TrailListResponse(
        trails=[TrailResponse(**t) for t in trails],
        total=total,
        page=page,
        page_size=page_size,
    )


def _score_forecast_day(temp_max_f: float, rain_in: float, snow_in: float, wind_mph: float) -> int:
    score = 100.0

    if temp_max_f < 30 or temp_max_f > 90:
        score -= 30
    elif temp_max_f < 40 or temp_max_f > 85:
        score -= 15

    score -= rain_in * 40
    score -= snow_in * 60

    if wind_mph > 30:
        score -= 25
    elif wind_mph > 20:
        score -= 10

    return int(max(0, round(score)))


def _build_best_day_reason(day: dict) -> str:
    reasons: List[str] = []
    temp_max = day["temp_max_f"]
    rain = day["rain_in"]
    snow = day["snow_in"]
    wind = day["wind_mph"]

    if 45 <= temp_max <= 80:
        reasons.append("mild temperatures")
    elif temp_max < 45:
        reasons.append("cool but manageable temperatures")
    else:
        reasons.append("warm conditions")

    if rain < 0.1 and snow == 0:
        reasons.append("dry trails expected")
    elif rain < 0.25 and snow < 0.25:
        reasons.append("low precipitation risk")

    if wind < 15:
        reasons.append("light winds")
    elif wind < 25:
        reasons.append("moderate winds")

    if not reasons:
        return "best balance of forecast conditions this week"
    return ", ".join(reasons)


async def _coords_for(db, trail: Optional[dict], ref: str) -> Optional[dict]:
    """Location for a resolved trail: trail_locations, else legacy name centroid.

    The centroid fallback is only used when the trail has no trail_locations row.
    """
    tid = (trail or {}).get("trail_id")
    loc = await location_for(db, tid)
    if loc:
        return loc
    if trail is None and is_trail_id(ref):
        return None
    # Legacy name centroids are COTREX-only; never use them for another source's trail.
    if trail is not None and (trail.get("source") or "cotrex") != "cotrex":
        return None
    name = (trail or {}).get("name") or ref
    c = await db.trail_centroids.find_one({"name": name}, {"_id": 0, "lat": 1, "lng": 1})
    if not c:
        c = await db.trail_centroids.find_one(
            {"name": {"$regex": f"^{re.escape(name)}$", "$options": "i"}},
            {"_id": 0, "lat": 1, "lng": 1},
        )
    return c


@router.get("/best-day/{trail_ref:path}")
async def get_best_day_for_trail(trail_ref: str):
    """Find the best hiking day in the next 7 days for a trail (trail_id or name)."""
    db = get_db()

    trail = await resolve_trail(db, trail_ref)
    trail_name = (trail or {}).get("name") or trail_ref
    centroid = await _coords_for(db, trail, trail_ref)
    if not centroid:
        raise HTTPException(status_code=404, detail="Trail coordinates not found")

    params = {
        "latitude": centroid["lat"],
        "longitude": centroid["lng"],
        "daily": [
            "temperature_2m_max",
            "precipitation_sum",
            "snowfall_sum",
            "wind_speed_10m_max",
        ],
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "forecast_days": 7,
        "timezone": "America/Denver",
    }

    try:
        resp = await run_in_threadpool(
            requests.get, "https://api.open-meteo.com/v1/forecast", params=params, timeout=10
        )
        resp.raise_for_status()
        data = resp.json()
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Weather service error: {e}")

    daily = data.get("daily", {})
    dates = daily.get("time", [])
    if not dates:
        raise HTTPException(status_code=502, detail="No forecast data available")

    scored_days = []
    for i, date in enumerate(dates):
        day = {
            "date": date,
            "temp_max_f": daily.get("temperature_2m_max", [0] * len(dates))[i],
            "rain_in": daily.get("precipitation_sum", [0] * len(dates))[i],
            "snow_in": daily.get("snowfall_sum", [0] * len(dates))[i],
            "wind_mph": daily.get("wind_speed_10m_max", [0] * len(dates))[i],
        }
        day["score"] = _score_forecast_day(
            day["temp_max_f"],
            day["rain_in"],
            day["snow_in"],
            day["wind_mph"],
        )
        scored_days.append(day)

    best = max(scored_days, key=lambda d: d["score"])
    reason = _build_best_day_reason(best)

    return {
        "trail_id": (trail or {}).get("trail_id"),
        "trail_name": trail_name,
        "best_date": best["date"],
        "score": best["score"],
        "reason": reason,
        "daily_scores": [{"date": d["date"], "score": d["score"]} for d in scored_days],
    }


@router.get("/crowd/{trail_ref:path}")
async def get_crowd_prediction(trail_ref: str, date: Optional[str] = None):
    """Predict trail crowd level for target date and next 7 days."""
    db = get_db()
    trail_name = trail_ref

    trail = await resolve_trail(db, trail_ref)
    if not trail:
        raise HTTPException(status_code=404, detail="Trail not found")

    centroid = await _coords_for(db, trail, trail_ref)
    if not centroid:
        raise HTTPException(status_code=404, detail="Trail coordinates not found")

    params = {
        "latitude": centroid["lat"],
        "longitude": centroid["lng"],
        "daily": [
            "temperature_2m_max",
            "precipitation_sum",
            "wind_speed_10m_max",
        ],
        "temperature_unit": "fahrenheit",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "forecast_days": 7,
        "timezone": "America/Denver",
    }

    forecast_days = []
    try:
        resp = await run_in_threadpool(
            requests.get, "https://api.open-meteo.com/v1/forecast", params=params, timeout=10
        )
        resp.raise_for_status()
        data = resp.json().get("daily", {})
        dates = data.get("time", [])
        temps = data.get("temperature_2m_max", [])
        prec = data.get("precipitation_sum", [])
        winds = data.get("wind_speed_10m_max", [])

        for i, day in enumerate(dates):
            forecast_days.append({
                "date": day,
                "temp_high_f": temps[i] if i < len(temps) else 0,
                "precipitation_sum_in": prec[i] if i < len(prec) else 0,
                "wind_max_mph": winds[i] if i < len(winds) else 0,
            })
    except Exception:
        forecast_days = []

    target_date = parse_target_date(date)
    target_date_iso = target_date.isoformat()
    target_forecast = next((d for d in forecast_days if d["date"] == target_date_iso), None)
    today_prediction = predict_crowd(trail, target_date, target_forecast)

    weekly = []
    for d in forecast_days:
        pred = predict_crowd(trail, parse_target_date(d["date"]), d)
        weekly.append({
            "date": d["date"],
            "score": pred["score"],
            "level": pred["level"],
        })

    return {
        "trail_id": trail.get("trail_id"),
        "trail_name": trail.get("name", trail_name),
        "target_date": target_date_iso,
        "score": today_prediction["score"],
        "level": today_prediction["level"],
        "best_time": today_prediction["best_time"],
        "weekly_forecast": weekly,
    }


@router.get("/seasonal/{trail_ref:path}")
async def get_seasonal_heatmap(trail_ref: str):
    """Return monthly trail quality scores from weather + review seasonality."""
    db = get_db()
    trail_name = trail_ref

    trail = await resolve_trail(db, trail_ref, {"_id": 0, "name": 1, "trail_id": 1, "source": 1})
    if not trail:
        raise HTTPException(status_code=404, detail="Trail not found")

    centroid = await _coords_for(db, trail, trail_ref)
    if not centroid:
        raise HTTPException(status_code=404, detail="Trail coordinates not found")

    try:
        seasonal = await analyze_seasonal_scores(
            db,
            trail_name=trail.get("name", trail_name),
            lat=float(centroid["lat"]),
            lng=float(centroid["lng"]),
            trail_id=trail.get("trail_id"),
        )
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Seasonal analysis failed: {e}")

    match = {"trail_id": trail["trail_id"]} if trail.get("trail_id") else {"name": trail.get("name", trail_name)}
    await db.trails.update_one(
        match,
        {"$set": {
            "best_months": seasonal["best_months"],
            "worst_months": seasonal["worst_months"],
            "monthly_scores": seasonal["monthly_scores"],
        }},
    )

    return {
        "trail_id": trail.get("trail_id"),
        "trail_name": trail.get("name", trail_name),
        **seasonal,
    }


@router.get("/nearby")
async def get_nearby_trails(
    lat: float,
    lng: float,
    radius_miles: float = 5.0,
    limit: int = 5,
    exclude_name: Optional[str] = None,
    exclude_trail_id: Optional[str] = None,
):
    """Returns trails within radius_miles of lat/lng using the trail_locations collection."""
    from math import radians, sin, cos, sqrt, atan2

    deg_radius = radius_miles / 69.0
    db = get_db()

    loc_query: dict = {
        "lat": {"$gte": lat - deg_radius, "$lte": lat + deg_radius},
        "lng": {"$gte": lng - deg_radius, "$lte": lng + deg_radius},
    }
    if exclude_trail_id:
        loc_query["trail_id"] = {"$ne": exclude_trail_id}
    if exclude_name:
        loc_query["name"] = {"$ne": exclude_name}

    # Over-fetch: the bbox is a square and results are re-sorted by distance.
    fetch = max(limit * 5, 50)
    locs = await db.trail_locations.find(loc_query, {"_id": 0}).limit(fetch).to_list(length=fetch)

    if not locs:
        return []

    def haversine(lat1, lng1, lat2, lng2):
        R = 3959  # Earth radius in miles
        dlat = radians(lat2 - lat1)
        dlng = radians(lng2 - lng1)
        a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlng / 2) ** 2
        return R * 2 * atan2(sqrt(a), sqrt(1 - a))

    nearby = []
    for c in locs:
        dist = haversine(lat, lng, c["lat"], c["lng"])
        if dist <= radius_miles:
            nearby.append({"trail_id": c["trail_id"], "dist": round(dist, 1)})
    nearby.sort(key=lambda x: x["dist"])
    nearby = nearby[:limit]

    if not nearby:
        return []

    ids = [c["trail_id"] for c in nearby]
    trail_docs = await db.trails.find({"trail_id": {"$in": ids}}, {"_id": 0}).to_list(length=len(ids))
    trail_map = {t["trail_id"]: t for t in await _prepared(db, trail_docs)}

    results = []
    for c in nearby:
        t = trail_map.get(c["trail_id"])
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
    trails = await _prepared(db, trails)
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
    trails = await _prepared(db, trails)

    return TrailListResponse(
        trails=[TrailResponse(**t) for t in trails],
        total=total,
        page=page,
        page_size=page_size,
    )


@router.get("/surprise")
async def surprise_trail(
    difficulty: Optional[str] = Query(None, description="Filter by difficulty"),
):
    """Return a random 'hidden gem' trail — prefers trails with good scores."""
    import random

    db = get_db()
    query: dict = {}
    if difficulty:
        query["difficulty"] = difficulty.lower()

    pipeline = [
        {"$match": query},
        {"$sample": {"size": 5}},
        {"$project": {"_id": 0}},
    ]
    results = await db.trails.aggregate(pipeline).to_list(length=5)
    if not results:
        raise HTTPException(status_code=404, detail="No trails found")

    # Pick the one with the best trailblaze score, or random if no scores
    scored = await _prepared(db, results)
    scored.sort(key=lambda t: t.get("trailblaze_score") or 0, reverse=True)
    pick = scored[0]

    return {
        "trail": {
            "trail_id": pick.get("trail_id"),
            "source": pick.get("source"),
            "name": pick.get("name", "Unknown"),
            "difficulty": pick.get("difficulty"),
            "length_miles": pick.get("length_miles"),
            "elevation_gain_ft": pick.get("elevation_gain_ft"),
            "location": pick.get("location"),
            "nearby_city": pick.get("nearby_city"),
            "trailblaze_score": pick.get("trailblaze_score"),
            "surface": pick.get("surface"),
            "manager": pick.get("manager"),
            **{k: pick.get(k) for k in tm.QUALITY_FIELDS},
            "avg_rating": pick.get("avg_rating"),
            "review_count": pick.get("review_count") or 0,
        },
        "tagline": "Hidden gem picked just for you!",
    }


@router.get("/by-id/{trail_id:path}", response_model=TrailByIdResponse)
async def get_trail_by_id(trail_id: str):
    """Get a single trail by its stable trail_id."""
    db = get_db()
    trail = await find_by_trail_id(db, trail_id, {"_id": 0})
    if not trail:
        raise HTTPException(status_code=404, detail="Trail not found")
    resolved_from = trail.pop("resolved_from", None)
    loc = await location_for(db, trail.get("trail_id") or trail_id)
    m = (await tm.metrics_by_id(db, [trail.get("trail_id")])).get(trail.get("trail_id"))
    loc = tm.effective_location(loc, m) if m else loc
    (trail,) = await _prepared(db, [trail])
    out = TrailResponse(**trail).model_dump()
    out["resolved_from"] = resolved_from
    from ai.services.geography import get_region_for_manager
    area = get_region_for_manager(trail.get("manager") or "")  # manager_fix already applied above
    out["location"] = area[0] if area else None
    out["nearby_city"] = area[1] if area else None
    out["lat"] = loc["lat"] if loc else None
    out["lng"] = loc["lng"] if loc else None
    return out


@router.get("/{cotrex_fid}", response_model=TrailResponse)
async def get_trail(cotrex_fid: int):
    """Get a single trail by its COTREX FID."""
    db = get_db()
    trail = await db.trails.find_one({"cotrex_fid": cotrex_fid}, {"_id": 0})
    if not trail:
        raise HTTPException(status_code=404, detail="Trail not found")
    (trail,) = await _prepared(db, [trail])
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
