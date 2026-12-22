"""
OpenStreetMap Overpass API connector for Colorado hiking trails.

Fetches ALL named hiking trails in Colorado from OSM and upserts into
MongoDB with 3-layer deduplication against existing COTREX/NPS/USFS data.

Usage (from the repository root; writes only to a local MongoDB unless
--allow-remote is passed):
    python -m data_engineering.connectors.osm_overpass_connector [--allow-remote]
    # or all loaders in order:
    python -m data_engineering.load_all --sources osm

No API key required — public Overpass API.
"""

import asyncio
import logging
import math
import os
import sys
import time
from difflib import SequenceMatcher
from typing import Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import UpdateOne

from data_engineering.connectors.centroids import centroid_upsert
from data_engineering.connectors.mongo_guard import check_mongo_uri
from data_engineering.trail_ids import make_record, osm_trail_id

_env_path = os.path.join(os.path.dirname(__file__), "..", "..", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

OVERPASS_PRIMARY = "https://overpass-api.de/api/interpreter"
OVERPASS_MIRROR = "https://overpass.kumi.systems/api/interpreter"
OVERPASS_THIRD = "https://overpass.private.coffee/api/interpreter"
# Endpoint order for the id-based fetch.
OVERPASS_ENDPOINTS = [OVERPASS_PRIMARY, OVERPASS_MIRROR, OVERPASS_THIRD]
ID_CHUNK_SIZE = 200
ATTEMPTS_PER_ENDPOINT = 2
RETRY_SLEEP_SECONDS = 5

# Overpass rejects anonymous clients (HTTP 406 for the default python-requests
# User-Agent as of 2026-12), so identify the app as its usage policy asks.
OVERPASS_HEADERS = {
    "User-Agent": "TrailBlaze-AI/1.0 (contact: GitHub karthik-al1uri)",
    "Accept": "application/json",
}

OVERPASS_QUERY = """
[out:json][timeout:90];
(
  way["highway"="path"]["sac_scale"](37.0,-109.1,41.0,-102.0);
  way["highway"="footway"]["trail_visibility"](37.0,-109.1,41.0,-102.0);
  relation["route"="hiking"](37.0,-109.1,41.0,-102.0);
);
out geom;
"""

# SAC scale → difficulty mapping
SAC_TO_DIFFICULTY = {
    "hiking": "easy",
    "mountain_hiking": "moderate",
    "demanding_mountain_hiking": "hard",
    "alpine_hiking": "hard",
    "demanding_alpine_hiking": "hard",
    "difficult_alpine_hiking": "hard",
}

# Region bounding boxes: (name, min_lat, min_lng, max_lat, max_lng)
REGIONS = [
    ("Rocky Mountains",    40.1, -105.9, 40.7, -105.4),
    ("Boulder",            39.9, -105.4, 40.1, -105.0),
    ("Denver Foothills",   39.6, -105.3, 39.9, -104.9),
    ("Colorado Springs",   38.7, -105.0, 39.0, -104.6),
    ("Aspen",              39.0, -107.0, 39.3, -106.6),
    ("Telluride",          37.8, -108.0, 38.0, -107.6),
    ("Durango",            37.2, -108.0, 37.4, -107.6),
    ("Steamboat Springs",  40.4, -107.0, 40.6, -106.6),
]


def _get_region(lat: float, lng: float) -> str:
    """Determine sub-region from coordinates."""
    for name, min_lat, min_lng, max_lat, max_lng in REGIONS:
        if min_lat <= lat <= max_lat and min_lng <= lng <= max_lng:
            return name
    return "Colorado"


def _query_overpass() -> List[Dict]:
    """Query Overpass API with automatic mirror fallback."""
    for url, label in [(OVERPASS_PRIMARY, "primary"), (OVERPASS_MIRROR, "mirror")]:
        try:
            print(f"Sending query to Overpass API ({label})... This may take 60-120 seconds.\n"
                  f"Please wait.")
            t0 = time.time()
            resp = requests.post(url, data={"data": OVERPASS_QUERY},
                                 headers=OVERPASS_HEADERS, timeout=120)
            elapsed = time.time() - t0
            resp.raise_for_status()
            data = resp.json()
            elements = data.get("elements", [])
            print(f"Response received in {elapsed:.1f}s. Found {len(elements)} elements total.")
            return elements
        except requests.exceptions.Timeout:
            print(f"ERROR: Overpass API timed out on {label} server.")
            if label == "primary":
                print("Primary server failed. Retrying on mirror...")
                time.sleep(5)
                continue
            else:
                print("ERROR: Overpass API timed out.\n"
                      "Options:\n"
                      "  1. Try again in a few minutes\n"
                      "  2. Use mirror: https://overpass.kumi.systems/api/interpreter\n"
                      "  3. Split into N/S Colorado sub-queries\n"
                      "Report this problem if it keeps failing.")
                sys.exit(1)
        except Exception as e:
            print(f"ERROR: Overpass {label} failed: {e}")
            if label == "primary":
                print("Primary server failed. Retrying on mirror...")
                time.sleep(5)
                continue
            else:
                print("Both Overpass servers failed. Exiting.")
                sys.exit(1)
    return []


def _get_geometry(element: Dict) -> List[Dict]:
    """Extract geometry points from a way or relation."""
    geom = element.get("geometry", [])
    if geom:
        return [p for p in geom if "lat" in p and "lon" in p]
    # For relations, collect member geometries
    members = element.get("members", [])
    pts = []
    for m in members:
        for p in m.get("geometry", []):
            if "lat" in p and "lon" in p:
                pts.append(p)
    return pts


def _compute_centroid(geometry: List[Dict]) -> Optional[Tuple[float, float]]:
    """Compute centroid from OSM geometry nodes."""
    if not geometry:
        return None
    avg_lat = sum(p["lat"] for p in geometry) / len(geometry)
    avg_lng = sum(p["lon"] for p in geometry) / len(geometry)
    return (round(avg_lat, 6), round(avg_lng, 6))


def _haversine_miles(geometry: List[Dict]) -> Optional[float]:
    """Compute trail length in miles using Haversine between consecutive points."""
    if not geometry or len(geometry) < 2:
        return None
    total_km = 0.0
    for i in range(len(geometry) - 1):
        lat1 = math.radians(geometry[i]["lat"])
        lon1 = math.radians(geometry[i]["lon"])
        lat2 = math.radians(geometry[i + 1]["lat"])
        lon2 = math.radians(geometry[i + 1]["lon"])
        dlat = lat2 - lat1
        dlon = lon2 - lon1
        a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
        total_km += 6371 * 2 * math.asin(math.sqrt(a))
    miles = round(total_km * 0.621371, 2)
    return miles if miles > 0.05 else None


def _parse_element(element: Dict) -> Optional[Dict]:
    """Parse an OSM element into our trail schema."""
    tags = element.get("tags", {})
    name = tags.get("name", "").strip()
    if not name:
        return None

    geom = _get_geometry(element)
    centroid = _compute_centroid(geom)
    if not centroid:
        return None

    lat, lng = centroid
    if not (37.0 <= lat <= 41.0 and -109.1 <= lng <= -102.0):
        return None

    sac = tags.get("sac_scale", "").strip()
    difficulty = SAC_TO_DIFFICULTY.get(sac, "moderate")
    surface = tags.get("surface", "").strip().lower() or "unknown"
    length_miles = _haversine_miles(geom)
    dogs_tag = tags.get("dog", tags.get("dogs", ""))
    dogs = "yes" if dogs_tag in ("yes", "leashed") else "unknown"
    osm_id = str(element["id"])

    return {
        "name": name,
        "difficulty": difficulty,
        "length_miles": length_miles,
        "surface": surface,
        "hiking": True,
        "horse": tags.get("horse") == "yes",
        "bike": tags.get("bicycle") in ("yes", "designated"),
        "motorcycle": False,
        "atv": False,
        "dogs": dogs,
        "manager": "OpenStreetMap Contributors",
        "region": _get_region(lat, lng),
        "source": "OSM",
        "osm_id": osm_id,
        "trail_id": osm_trail_id(element["id"], element.get("type", "way")),
        "source_ids": {"osm_id": osm_id, "osm_type": element.get("type", "way")},
        "url": f"https://www.openstreetmap.org/{element['type']}/{element['id']}",
        "lat": lat,
        "lng": lng,
    }


def _element_paths(element: Dict) -> List[List[List[float]]]:
    """OSM element geometry as [[ [lng, lat], ...], ...] (one path per way/member)."""
    def pts(geom):
        return [[p["lon"], p["lat"]] for p in geom if "lat" in p and "lon" in p]

    if element.get("geometry"):
        return [pts(element["geometry"])]
    return [pts(m["geometry"]) for m in element.get("members", []) if m.get("geometry")]


def element_record(element: Dict) -> Optional[Dict]:
    """Per-trail record for one Overpass element (`out geom`); None without geometry."""
    paths = [p for p in _element_paths(element) if p]
    if not paths:
        return None
    etype = element.get("type", "way")
    name = (element.get("tags", {}).get("name") or "").strip()
    return make_record(
        osm_trail_id(element["id"], etype), "OSM", name,
        {"osm_id": str(element["id"]), "osm_type": etype}, paths,
    )


def records_from_elements(elements: List[Dict]) -> Dict[str, Dict]:
    """{trail_id: record} for every element that has geometry."""
    out = {}
    for el in elements:
        rec = element_record(el)
        if rec:
            out[rec["trail_id"]] = rec
    return out


class OverpassError(RuntimeError):
    """Every Overpass endpoint failed for a request."""


def _post_with_fallback(query: str, timeout: int = 90) -> List[Dict]:
    """POST a query: per endpoint at most ATTEMPTS_PER_ENDPOINT tries, then next."""
    failures = []
    for url in OVERPASS_ENDPOINTS:
        for attempt in range(ATTEMPTS_PER_ENDPOINT):
            try:
                resp = requests.post(url, data={"data": query},
                                     headers=OVERPASS_HEADERS, timeout=timeout)
                resp.raise_for_status()
                return resp.json().get("elements", [])
            except Exception as e:  # network, HTTP status or bad JSON
                failures.append(f"{url} attempt {attempt + 1}: {type(e).__name__}: {e}")
                if attempt + 1 < ATTEMPTS_PER_ENDPOINT:
                    time.sleep(RETRY_SLEEP_SECONDS)
    raise OverpassError("All Overpass endpoints failed: " + "; ".join(failures))


def fetch_records_by_ids(osm_ids) -> Dict[str, Dict]:
    """Fetch OSM ways by id (200 per request); returns {"osm:<id>": record}."""
    ids = list(dict.fromkeys(str(i).strip() for i in osm_ids if str(i).strip()))
    out: Dict[str, Dict] = {}
    for i in range(0, len(ids), ID_CHUNK_SIZE):
        chunk = ids[i:i + ID_CHUNK_SIZE]
        query = f"[out:json][timeout:60];way(id:{','.join(chunk)});out geom;"
        out.update(records_from_elements(_post_with_fallback(query, timeout=90)))
    return out


def fetch_trail_records() -> Dict[str, Dict]:
    """Full Colorado query; returns {trail_id: record} for named trails."""
    named = [e for e in _query_overpass() if (e.get("tags", {}).get("name") or "").strip()]
    return records_from_elements(named)


def _name_similarity(a: str, b: str) -> float:
    """Return 0-1 similarity ratio between two trail names."""
    return SequenceMatcher(None, a.lower(), b.lower()).ratio()


async def main(allow_remote: bool = False):
    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        logger.error("MONGO_URI not set. Add it to the root .env")
        sys.exit(1)
    check_mongo_uri(mongo_uri, allow_remote)

    client = AsyncIOMotorClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # Show current DB state
    current_total = await db.trails.count_documents({})
    src_counts = {}
    for src in ["cotrex", "NPS", "USFS", "OSM"]:
        src_counts[src] = await db.trails.count_documents({"source": src})
    print("Starting OSM Colorado trail ingestion...")
    print(f"Current DB state: {current_total} trails across "
          f"COTREX({src_counts['cotrex']})/NPS({src_counts['NPS']})/USFS({src_counts['USFS']})"
          f"/OSM({src_counts['OSM']}) sources")

    # --- Fetch from Overpass ---
    elements = _query_overpass()
    if not elements:
        print("No elements returned. Exiting.")
        client.close()
        return

    # --- Parse named elements ---
    named_count = 0
    unnamed_count = 0
    parsed_trails: List[Dict] = []

    for elem in elements:
        tags = elem.get("tags", {})
        if not tags.get("name", "").strip():
            unnamed_count += 1
            continue
        named_count += 1
        try:
            parsed = _parse_element(elem)
        except Exception:
            continue
        if parsed:
            parsed_trails.append(parsed)

    print(f"Named elements to process: {named_count} (skipping {unnamed_count} unnamed)")

    # --- Build existing trail index for dedup ---
    print("Loading existing trails for deduplication...")
    existing_cursor = db.trails.find(
        {},
        {"name": 1, "source": 1, "osm_id": 1, "lat": 1, "lng": 1, "_id": 0},
    )
    existing_trails: List[Dict] = []
    async for doc in existing_cursor:
        existing_trails.append(doc)

    # Also load centroids for coordinate matching
    centroid_cursor = db.trail_centroids.find({}, {"name": 1, "lat": 1, "lng": 1, "_id": 0})
    centroid_map: Dict[str, Tuple[float, float]] = {}
    async for doc in centroid_cursor:
        if doc.get("lat") and doc.get("lng"):
            centroid_map[doc["name"]] = (doc["lat"], doc["lng"])

    # Build lookup structures
    existing_osm_ids = {doc.get("osm_id") for doc in existing_trails if doc.get("osm_id")}
    existing_name_coords = set()
    for doc in existing_trails:
        name = doc.get("name", "")
        coords = centroid_map.get(name)
        if coords:
            key = f"{name}|{round(coords[0], 2)}|{round(coords[1], 2)}"
            existing_name_coords.add(key)

    # Build list for fuzzy matching: (name_lower, lat, lng, name_orig, source)
    fuzzy_index: List[Tuple[str, float, float, str, str]] = []
    for doc in existing_trails:
        name = doc.get("name", "")
        coords = centroid_map.get(name)
        if coords:
            fuzzy_index.append((name.lower(), coords[0], coords[1], name, doc.get("source", "")))

    print(f"Loaded {len(existing_trails)} existing trails, {len(centroid_map)} centroids for dedup")

    # --- 3-layer dedup + collect upserts ---
    trail_ops = []
    centroid_ops = []
    dup_osm_id = 0
    dup_name_coords = 0
    dup_fuzzy = 0
    errors = 0
    upserted_count = 0

    for i, t in enumerate(parsed_trails):
        if (i + 1) % 200 == 0:
            print(f"  Processing element {i + 1} of {len(parsed_trails)}: {t['name']}")

        lat = t["lat"]
        lng = t["lng"]

        # Layer 1: exact osm_id match
        if t["osm_id"] in existing_osm_ids:
            dup_osm_id += 1
            continue

        # Layer 2: name + centroid within 0.01 degree
        key = f"{t['name']}|{round(lat, 2)}|{round(lng, 2)}"
        if key in existing_name_coords:
            dup_name_coords += 1
            continue

        # Layer 3: fuzzy name match >85% within 0.05 degree
        skip = False
        name_lower = t["name"].lower()
        for ex_name_lower, ex_lat, ex_lng, ex_name_orig, ex_source in fuzzy_index:
            if abs(lat - ex_lat) < 0.05 and abs(lng - ex_lng) < 0.05:
                sim = _name_similarity(t["name"], ex_name_orig)
                if sim > 0.85:
                    print(f"  Skipping OSM trail '{t['name']}' — likely duplicate of "
                          f"existing '{ex_name_orig}' (source: {ex_source})")
                    dup_fuzzy += 1
                    skip = True
                    break
        if skip:
            continue

        # Not a duplicate — prepare upsert
        lat_val = t.pop("lat")
        lng_val = t.pop("lng")

        trail_ops.append(UpdateOne(
            {"osm_id": t["osm_id"], "source": "OSM"},
            {"$set": t},
            upsert=True,
        ))
        centroid_ops.append(centroid_upsert(t["name"], lat_val, lng_val, "OSM"))

        # Add to existing index so intra-batch dupes are caught
        existing_osm_ids.add(t["osm_id"])
        existing_name_coords.add(key)
        fuzzy_index.append((name_lower, lat_val, lng_val, t["name"], "OSM"))

    # --- Bulk write ---
    inserted = 0
    modified = 0
    if trail_ops:
        total_chunks = (len(trail_ops) + 499) // 500
        for i in range(0, len(trail_ops), 500):
            chunk = trail_ops[i:i + 500]
            result = await db.trails.bulk_write(chunk)
            inserted += result.upserted_count
            modified += result.modified_count
            print(f"  Inserting batch {i // 500 + 1} of {total_chunks}...")

    if centroid_ops:
        for i in range(0, len(centroid_ops), 500):
            chunk = centroid_ops[i:i + 500]
            await db.trail_centroids.bulk_write(chunk)

    print(f"\nUpserted {inserted} | Duplicate (osm_id): {dup_osm_id} | "
          f"Duplicate (name+coords): {dup_name_coords} | "
          f"Fuzzy duplicate: {dup_fuzzy} | Errors: {errors}")

    # --- Summary with source breakdown ---
    total_by_source = {}
    for src in ["cotrex", "NPS", "USFS", "OSM"]:
        total_by_source[src] = await db.trails.count_documents({"source": src})
    total_all = await db.trails.count_documents({})

    stats = await db.command("dbStats")
    storage_mb = stats.get("storageSize", 0) / (1024 * 1024)

    print("\n" + "=" * 60)
    print("OSM OVERPASS CONNECTOR — SUMMARY")
    print("=" * 60)
    print(f"  Raw elements fetched:         {len(elements)}")
    print(f"  Named elements:               {named_count}")
    print(f"  Parsed (with geometry):        {len(parsed_trails)}")
    print(f"  Duplicate (osm_id):            {dup_osm_id}")
    print(f"  Duplicate (name+coords):       {dup_name_coords}")
    print(f"  Fuzzy duplicate:               {dup_fuzzy}")
    print(f"  New trails inserted:           {inserted}")
    print(f"  Existing OSM trails updated:   {modified}")
    print(f"  Errors:                        {errors}")
    print()
    print("  Trail counts by source:")
    print(f"    COTREX:       {total_by_source['cotrex']}")
    print(f"    NPS:          {total_by_source['NPS']}")
    print(f"    USFS:         {total_by_source['USFS']}")
    print(f"    OSM:          {total_by_source['OSM']}")
    print(f"    TOTAL:        {total_all}")
    print()
    print(f"  MongoDB storage: {storage_mb:.1f} MB")
    if storage_mb > 400:
        print("  WARNING: MongoDB M0 approaching 512MB limit.")
        print(f"  Current: {storage_mb:.0f}MB. Consider pruning OSM geometry fields to save space.")
    print("=" * 60)
    print("OSM ingestion complete.")

    client.close()


if __name__ == "__main__":
    import argparse

    _parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    _parser.add_argument("--allow-remote", action="store_true",
                         help="allow writing to a non-local MongoDB host")
    asyncio.run(main(allow_remote=_parser.parse_args().allow_remote))
