"""
Trail route geometry, keyed by stable trail_id, with a MongoDB cache.

`trail_geometry` holds one doc per trail: {trail_id, source, name, paths,
length_mi, origin, fetched_at, ...}. The data load writes most of them
(origin "load"). Anything missing is fetched on demand from the trail's OWN
source and stored with origin "on_demand":

- cotrex: COTREX trails layer, `name` AND `manager`, all segments.
- usfs: the Forest Service EDW trail layer, all features with that name.
- nps / osm: no on-demand source, so the geometry is "not found".

Derived data is computed lazily and stored in the same doc:
- elevation profile (Open-Meteo, one request, along the longest path); a
  failure is retried after ELEVATION_RETRY_AFTER;
- trailheads (COTREX trailhead layer, COTREX trails only).

A source that returns no features is cached as `{found: False}` for
NOT_FOUND_TTL. A source that cannot be reached raises GeometryUnavailable and
nothing is cached.
"""

import asyncio
import logging
import math
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

import httpx
from pymongo.errors import DuplicateKeyError

logger = logging.getLogger(__name__)

COLLECTION = "trail_geometry"

COTREX_URL = (
    "https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services"
    "/CPW_Trails_08222024/FeatureServer"
)
LAYER_TRAILS = 2
LAYER_TRAILHEADS = 0
USFS_URL = (
    "https://apps.fs.usda.gov/arcx/rest/services/EDW"
    "/EDW_TrailNFSPublish_01/MapServer/0/query"
)
OPEN_METEO_ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"
USER_AGENT = "TrailBlazeAI/1.0 (trail route cache; Colorado trail assistant)"

COTREX_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
ELEVATION_TIMEOUT = httpx.Timeout(4.0, connect=2.0)
NOT_FOUND_TTL = timedelta(hours=24)
ELEVATION_RETRY_AFTER = timedelta(hours=1)
ELEVATION_SAMPLES = 10
PAGE_SIZE = 1000
MAX_PAGES = 20
M_TO_FT = 3.28084

_indexed: set = set()


class GeometryUnavailable(Exception):
    """The trail's source could not be reached or returned an error; nothing was cached."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(dt: Optional[datetime]) -> Optional[datetime]:
    """MongoDB returns naive UTC datetimes; make them comparable with _now()."""
    if dt is not None and dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _sql_quote(value: str) -> str:
    return value.replace("'", "''")


def haversine_mi(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Haversine distance in miles."""
    r = 3959.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (math.sin(dlat / 2) ** 2
         + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2))
         * math.sin(dlng / 2) ** 2)
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def sample_points(coords: List[List[float]], n: int = ELEVATION_SAMPLES) -> List[dict]:
    """Sample n evenly spaced points along a polyline. coords are [lng, lat]."""
    if len(coords) < 2:
        return []
    cum_dist = [0.0]
    for i in range(1, len(coords)):
        d = haversine_mi(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0])
        cum_dist.append(cum_dist[-1] + d)
    total = cum_dist[-1]
    if total < 0.01:
        return []
    step = total / (n - 1) if n > 1 else total
    samples = []
    seg = 0
    for i in range(n):
        target = i * step
        while seg < len(cum_dist) - 2 and cum_dist[seg + 1] < target:
            seg += 1
        seg_len = cum_dist[seg + 1] - cum_dist[seg]
        frac = (target - cum_dist[seg]) / seg_len if seg_len > 0 else 0
        lat = coords[seg][1] + frac * (coords[seg + 1][1] - coords[seg][1])
        lng = coords[seg][0] + frac * (coords[seg + 1][0] - coords[seg][0])
        samples.append({"lat": lat, "lng": lng, "distance_mi": round(target, 2)})
    return samples


async def _arcgis_query(client: httpx.AsyncClient, layer: int, params: dict) -> dict:
    try:
        resp = await client.get(f"{COTREX_URL}/{layer}/query", params=params,
                                timeout=COTREX_TIMEOUT)
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        raise GeometryUnavailable(f"COTREX layer {layer}: {type(e).__name__}: {e}") from e
    if "error" in data:  # ArcGIS reports errors with HTTP 200
        raise GeometryUnavailable(f"COTREX layer {layer}: {data['error']}")
    return data


def path_length_mi(path: List[List[float]]) -> float:
    return sum(haversine_mi(a[1], a[0], b[1], b[0]) for a, b in zip(path, path[1:]))


def total_length_mi(paths: List[List[List[float]]]) -> float:
    """Sum of path lengths; no distance is added between separate paths."""
    return sum(path_length_mi(p) for p in paths)


def longest_path(paths: List[List[List[float]]]) -> List[List[float]]:
    return max(paths, key=path_length_mi) if paths else []


def _clean_paths(raw) -> List[List[List[float]]]:
    out = []
    for path in raw or []:
        pts = [[float(pt[0]), float(pt[1])] for pt in path if len(pt) >= 2]
        if len(pts) >= 2:
            out.append(pts)
    return out


async def fetch_cotrex_paths(client: httpx.AsyncClient, name: str,
                             manager: Optional[str]) -> List[List[List[float]]]:
    """Every COTREX segment with this name AND manager, one path per line."""
    where = f"name = '{_sql_quote(name)}'"
    if manager:
        where += f" AND manager = '{_sql_quote(manager)}'"
    else:
        where += " AND (manager IS NULL OR manager = '')"
    paths: List[List[List[float]]] = []
    for page in range(MAX_PAGES):
        data = await _arcgis_query(client, LAYER_TRAILS, {
            "where": where,
            "outFields": "FID,name,manager",
            "returnGeometry": "true",
            "outSR": "4326",
            "f": "json",
            "resultOffset": page * PAGE_SIZE,
            "resultRecordCount": PAGE_SIZE,
        })
        for feat in data.get("features", []):
            paths.extend(_clean_paths((feat.get("geometry") or {}).get("paths")))
        if not data.get("exceededTransferLimit"):
            break
    return paths


async def fetch_usfs_paths(client: httpx.AsyncClient, name: str) -> List[List[List[float]]]:
    """Every USFS EDW feature with TRAIL_NAME = name, merged (POST: GET gives 503 at times)."""
    try:
        resp = await client.post(USFS_URL, data={
            "where": f"TRAIL_NAME = '{_sql_quote(name)}'",
            "outFields": "TRAIL_NAME",
            "returnGeometry": "true",
            "outSR": "4326",
            "f": "json",
        }, timeout=COTREX_TIMEOUT)
        resp.raise_for_status()
        data = resp.json()
    except (httpx.HTTPError, ValueError) as e:
        raise GeometryUnavailable(f"USFS: {type(e).__name__}: {e}") from e
    if "error" in data:
        raise GeometryUnavailable(f"USFS: {data['error']}")
    paths: List[List[List[float]]] = []
    for feat in data.get("features", []):
        paths.extend(_clean_paths((feat.get("geometry") or {}).get("paths")))
    return paths


async def fetch_cotrex_trailheads(client: httpx.AsyncClient, name: str) -> List[dict]:
    """Up to 5 COTREX trailheads whose name contains the trail name."""
    search = name.replace("Trail", "").replace("Loop", "").strip()
    data = await _arcgis_query(client, LAYER_TRAILHEADS, {
        "where": f"name LIKE '%{_sql_quote(search)}%'",
        "outFields": "name,FID",
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "json",
        "resultRecordCount": 5,
    })
    points = []
    for feat in data.get("features", []):
        geom = feat.get("geometry") or {}
        if "x" in geom and "y" in geom:
            points.append({
                "name": feat.get("attributes", {}).get("name") or "Trailhead",
                "latitude": geom["y"],
                "longitude": geom["x"],
            })
    return points


async def fetch_elevation_profile(client: httpx.AsyncClient,
                                  coords: List[List[float]]) -> List[dict]:
    """Elevation in feet at evenly spaced points, from one Open-Meteo request.

    Raises httpx.HTTPError or ValueError on failure.
    """
    samples = sample_points(coords)
    if not samples:
        return []
    resp = await client.get(OPEN_METEO_ELEVATION_URL, params={
        "latitude": ",".join(f"{p['lat']:.5f}" for p in samples),
        "longitude": ",".join(f"{p['lng']:.5f}" for p in samples),
    }, timeout=ELEVATION_TIMEOUT)
    resp.raise_for_status()
    elevations = resp.json().get("elevation") or []
    profile = []
    for pt, elev_m in zip(samples, elevations):
        if elev_m is None or (isinstance(elev_m, float) and math.isnan(elev_m)):
            continue
        profile.append({"distance_mi": pt["distance_mi"],
                        "elev_ft": round(float(elev_m) * M_TO_FT, 0)})
    return profile


async def _ensure_index(db) -> None:
    if db.name in _indexed:
        return
    await db[COLLECTION].create_index("trail_id", unique=True)
    _indexed.add(db.name)


async def _store(db, trail_id: str, doc: dict) -> None:
    try:
        await db[COLLECTION].update_one({"trail_id": trail_id}, {"$set": doc}, upsert=True)
    except DuplicateKeyError:
        pass  # a concurrent request stored the same trail first


def _public(doc: dict) -> dict:
    paths = doc.get("paths") or []
    out = {
        "trail_id": doc["trail_id"],
        "name": doc.get("name") or "",
        "source": doc.get("source"),
        "paths": paths,
        "coordinates": [pt for path in paths for pt in path],
        "elevation_profile": doc.get("elevation_profile") or [],
        "trailheads": doc.get("trailheads") or [],
    }
    out.update(doc.get("_quality") or {})
    return out


async def _apply_quality(db, doc: dict) -> None:
    """Overlay the Stage 4.5a batch results (stitched route, elevation profile, flags) on a doc.

    Reads trail_routes, trail_profiles and trail_metrics (written by data_engineering.quality.run);
    a trail without them is left exactly as stored. Nothing is fetched or written here.
    """
    tid = doc["trail_id"]
    route, prof, m = await asyncio.gather(
        db.trail_routes.find_one({"trail_id": tid}, {"_id": 0}),
        db.trail_profiles.find_one({"trail_id": tid}, {"_id": 0, "points": 1}),
        db.trail_metrics.find_one({"trail_id": tid}, {"_id": 0}),
    )
    q: dict = {}
    if route and route.get("paths"):
        doc["paths"] = route["paths"]
        q.update(start=route.get("start"), end=route.get("end"),
                 length_mi=route.get("length_mi"), fragments_dropped=route.get("fragments_dropped", 0))
    if m:
        from backend.app.services.trail_metrics import effective_hidden
        hidden = effective_hidden(m)
        q.update(low_confidence=bool(m.get("low_confidence")),
                 low_confidence_reasons=list(m.get("low_confidence_reasons") or []),
                 hidden_fields=hidden, exclude_from_map=bool(m.get("exclude_from_map")),
                 elevation_gain_ft=None if "elevation" in hidden else m.get("elevation_gain_ft"))
        if "length" in hidden:
            q["length_mi"] = None
        if "elevation" in hidden:
            doc["elevation_profile"], doc["elevation_complete"] = [], True
    if prof and prof.get("points") and "elevation" not in (q.get("hidden_fields") or []):
        doc["elevation_profile"], doc["elevation_complete"] = prof["points"], True
    if q:
        doc["_quality"] = q


async def _elevation_or_none(client: httpx.AsyncClient, paths, trail_id: str) -> Optional[List[dict]]:
    """The profile along the longest path, or None if the elevation service failed."""
    try:
        return await fetch_elevation_profile(client, longest_path(paths))
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("Elevation lookup failed for %s: %s: %s", trail_id, type(e).__name__, e)
        return None


async def _trailheads_or_none(client: httpx.AsyncClient, name: str, trail_id: str) -> Optional[List[dict]]:
    try:
        return await fetch_cotrex_trailheads(client, name)
    except GeometryUnavailable as e:
        logger.warning("Trailhead lookup failed for %s: %s", trail_id, e)
        return None


async def _fetch_on_demand(client: httpx.AsyncClient, trail: dict) -> Optional[List[List[List[float]]]]:
    """Paths from the trail's own source; None when that source has no on-demand lookup."""
    source = (trail.get("source") or "cotrex").lower()
    if source == "cotrex":
        return await fetch_cotrex_paths(client, trail["name"], trail.get("manager"))
    if source == "usfs":
        return await fetch_usfs_paths(client, trail["name"])
    return None


async def _fill_derived(db, client: httpx.AsyncClient, doc: dict, now: datetime) -> None:
    """Compute and store a missing elevation profile and (COTREX) trailheads."""
    trail_id = doc["trail_id"]
    update: dict = {}

    need_th = doc.get("source") == "cotrex" and "trailheads" not in doc
    need_elev = (not doc.get("elevation_profile") and not doc.get("elevation_complete")
                 and bool(doc.get("paths"))
                 and (doc.get("elevation_attempted_at") is None
                      or now - _aware(doc["elevation_attempted_at"]) > ELEVATION_RETRY_AFTER))
    if not (need_th or need_elev):
        return

    th, profile = await asyncio.gather(
        _trailheads_or_none(client, doc["name"], trail_id) if need_th else _none(),
        _elevation_or_none(client, doc["paths"], trail_id) if need_elev else _none(),
    )
    if need_th and th is not None:
        update["trailheads"] = th
    if need_elev:
        update["elevation_attempted_at"] = now
        if profile is not None:
            update.update(elevation_profile=profile, elevation_complete=True,
                          elevation_source="open-meteo")
    if update:
        await db[COLLECTION].update_one({"trail_id": trail_id}, {"$set": update})
        doc.update(update)


async def _none():
    return None


async def get_trail_geometry(db, trail: dict, client: httpx.AsyncClient) -> Optional[dict]:
    """Route geometry for a trail doc ({trail_id, name, source, manager}).

    Returns {trail_id, name, source, paths, coordinates, elevation_profile,
    trailheads}, or None when the trail has no geometry.
    Raises GeometryUnavailable when the trail's source cannot be reached.
    """
    await _ensure_index(db)
    trail_id = trail["trail_id"]
    source = (trail.get("source") or "cotrex").lower()
    now = _now()
    doc = await db[COLLECTION].find_one({"trail_id": trail_id}, {"_id": 0})

    if doc and doc.get("found") is False:
        if now - _aware(doc["fetched_at"]) < NOT_FOUND_TTL:
            return None
        doc = None  # expired negative entry: look again

    if doc is None:
        paths = await _fetch_on_demand(client, trail)
        if not paths:
            if paths is not None:  # source answered with nothing
                await _store(db, trail_id, {"trail_id": trail_id, "found": False,
                                            "fetched_at": now})
            return None
        doc = {
            "trail_id": trail_id,
            "source": source,
            "name": trail["name"],
            "paths": paths,
            "length_mi": round(total_length_mi(paths), 2),
            "origin": "on_demand",
            "found": True,
            "fetched_at": now,
        }
        await _store(db, trail_id, doc)

    doc.setdefault("source", source)
    doc.setdefault("name", trail.get("name"))
    await _apply_quality(db, doc)  # batch route, profile and flags (no network)
    await _fill_derived(db, client, doc, now)
    return _public(doc)


def _http_client() -> httpx.AsyncClient:
    """Shared-settings HTTP client (tests replace this with a mock transport)."""
    return httpx.AsyncClient(headers={"User-Agent": USER_AGENT})


async def get_many(db, trails: List[dict]) -> List[object]:
    """get_trail_geometry for several trail docs concurrently.

    Each item is the result dict, None (no geometry) or an exception
    (GeometryUnavailable when the source was unreachable).
    """
    async with _http_client() as client:
        return await asyncio.gather(
            *(get_trail_geometry(db, t, client) for t in trails),
            return_exceptions=True,
        )


def elevation_stats(profile: List[Dict]) -> Dict[str, Optional[float]]:
    gain = loss = 0.0
    for prev, cur in zip(profile, profile[1:]):
        diff = cur["elev_ft"] - prev["elev_ft"]
        if diff > 0:
            gain += diff
        else:
            loss -= diff
    elevs = [p["elev_ft"] for p in profile]
    return {
        "elevation_gain_ft": round(gain, 0),
        "elevation_loss_ft": round(loss, 0),
        "min_elevation_ft": round(min(elevs), 0) if elevs else None,
        "max_elevation_ft": round(max(elevs), 0) if elevs else None,
    }
