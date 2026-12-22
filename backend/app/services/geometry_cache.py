"""
Trail route geometry with a MongoDB cache.

The first request for a trail name queries COTREX (polyline and trailheads)
and Open-Meteo (elevation at 10 points along the line) and stores the result
in the `trail_geometry` collection, keyed by the requested name. Later
requests are answered from MongoDB without any network call.

- A name COTREX does not know is cached as not found for NOT_FOUND_TTL.
- A COTREX network failure is never cached; it raises GeometryUnavailable.
- An elevation failure still caches the route (with an empty profile) and the
  profile is retried on a later request after ELEVATION_RETRY_AFTER.

Lookups are by name only, like the rest of the app, so a USFS or OSM trail is
matched to a COTREX line of the same name, if any (audit B8).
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
OPEN_METEO_ELEVATION_URL = "https://api.open-meteo.com/v1/elevation"

COTREX_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
ELEVATION_TIMEOUT = httpx.Timeout(4.0, connect=2.0)
NOT_FOUND_TTL = timedelta(hours=24)
ELEVATION_RETRY_AFTER = timedelta(hours=1)
ELEVATION_SAMPLES = 10
M_TO_FT = 3.28084

_indexed: set = set()


class GeometryUnavailable(Exception):
    """COTREX could not be reached or returned an error; nothing was cached."""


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


async def fetch_cotrex_trail(client: httpx.AsyncClient, name: str) -> Optional[dict]:
    """The first COTREX polyline with this name, or None if there is none."""
    data = await _arcgis_query(client, LAYER_TRAILS, {
        "where": f"name = '{_sql_quote(name)}'",
        "outFields": "FID,name,feature_id",
        "returnGeometry": "true",
        "outSR": "4326",
        "f": "json",
        "resultRecordCount": 1,
    })
    features = data.get("features", [])
    if not features:
        return None
    attrs = features[0].get("attributes", {})
    coords: List[List[float]] = []
    for path in features[0].get("geometry", {}).get("paths", []):
        coords.extend(path)
    if not coords:
        return None
    return {
        "name": attrs.get("name") or name,
        "feature_id": attrs.get("feature_id"),
        "coordinates": coords,
    }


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
    await db[COLLECTION].create_index("query_name", unique=True)
    _indexed.add(db.name)


async def _store(db, doc: dict) -> None:
    try:
        await db[COLLECTION].update_one(
            {"query_name": doc["query_name"]}, {"$set": doc}, upsert=True)
    except DuplicateKeyError:
        pass  # a concurrent request stored the same name first


def _public(doc: dict) -> dict:
    return {
        "name": doc["name"],
        "feature_id": doc.get("feature_id"),
        "coordinates": doc["coordinates"],
        "elevation_profile": doc.get("elevation_profile") or [],
        "trailheads": doc.get("trailheads") or [],
    }


async def _elevation_or_empty(client: httpx.AsyncClient, coords, name: str) -> Optional[List[dict]]:
    """The profile, or None if the elevation service failed."""
    try:
        return await fetch_elevation_profile(client, coords)
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("Elevation lookup failed for %r: %s: %s", name, type(e).__name__, e)
        return None


async def get_trail_geometry(db, name: str, client: httpx.AsyncClient) -> Optional[dict]:
    """Route geometry for a trail name, from the cache or fetched and cached.

    Returns {name, feature_id, coordinates, elevation_profile, trailheads},
    or None when COTREX has no trail with this name.
    Raises GeometryUnavailable when COTREX cannot be reached.
    """
    await _ensure_index(db)
    coll = db[COLLECTION]
    now = _now()
    doc = await coll.find_one({"query_name": name}, {"_id": 0})

    if doc and doc.get("found") is False:
        if now - _aware(doc["fetched_at"]) < NOT_FOUND_TTL:
            return None
        doc = None  # expired negative entry: look again

    if doc:
        # Cache hit. Retry a missing elevation profile now and then.
        if (not doc.get("elevation_profile") and not doc.get("elevation_complete")
                and now - _aware(doc.get("elevation_attempted_at") or doc["fetched_at"])
                > ELEVATION_RETRY_AFTER):
            profile = await _elevation_or_empty(client, doc["coordinates"], name)
            update = {"elevation_attempted_at": now}
            if profile is not None:
                update.update(elevation_profile=profile, elevation_complete=True)
                doc["elevation_profile"] = profile
            await coll.update_one({"query_name": name}, {"$set": update})
        return _public(doc)

    trail, trailheads = await asyncio.gather(
        fetch_cotrex_trail(client, name),
        fetch_cotrex_trailheads(client, name),
    )
    if trail is None:
        await _store(db, {"query_name": name, "found": False, "fetched_at": now})
        return None

    profile = await _elevation_or_empty(client, trail["coordinates"], name)
    doc = {
        "query_name": name,
        "found": True,
        "source": "cotrex",
        **trail,
        "trailheads": trailheads,
        "elevation_profile": profile or [],
        "elevation_source": "open-meteo",
        "elevation_complete": profile is not None,
        "elevation_attempted_at": now,
        "fetched_at": now,
    }
    await _store(db, doc)
    return _public(doc)


def _http_client() -> httpx.AsyncClient:
    """Shared-settings HTTP client (tests replace this with a mock transport)."""
    return httpx.AsyncClient()


async def get_many(db, names: List[str]) -> List[object]:
    """get_trail_geometry for several names concurrently.

    Each item is the result dict, None (not found) or an exception
    (GeometryUnavailable when COTREX was unreachable).
    """
    async with _http_client() as client:
        return await asyncio.gather(
            *(get_trail_geometry(db, n, client) for n in names),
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
