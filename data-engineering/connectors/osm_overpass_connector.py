"""
OpenStreetMap Overpass API connector for Colorado hiking trails.

Fetches ALL hiking trails in Colorado from OSM and upserts into MongoDB.
This is the largest dataset — run LAST after NPS and USFS connectors.

Usage:
    python -m data-engineering.connectors.osm_overpass_connector
    # or from repo root:
    python data-engineering/connectors/osm_overpass_connector.py

No API key required — public Overpass API. Be a good citizen: 2s delay.
"""

import asyncio
import hashlib
import logging
import math
import os
import sys
import time
from typing import Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import UpdateOne

_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "ai", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

OVERPASS_URL = "https://overpass-api.de/api/interpreter"

# Colorado bounding box
CO_BBOX = (37.0, -109.1, 41.0, -102.0)

# SAC scale → difficulty mapping
SAC_TO_DIFFICULTY = {
    "hiking": "easy",
    "mountain_hiking": "moderate",
    "demanding_mountain_hiking": "hard",
    "alpine_hiking": "hard",
    "demanding_alpine_hiking": "hard",
    "difficult_alpine_hiking": "hard",
}

# Region bounding boxes for Colorado sub-regions
REGIONS = [
    ("Rocky Mountains",       40.1, -105.9, 40.7, -105.4),
    ("Boulder",               39.9, -105.5, 40.1, -105.1),
    ("Denver Foothills",      39.5, -105.4, 39.8, -105.0),
    ("Front Range",           38.7, -105.2, 39.5, -104.6),
    ("Central Mountains",     39.0, -107.2, 39.7, -106.0),
    ("San Juan Mountains",    37.5, -108.0, 38.0, -107.0),
    ("Western Slope",         38.5, -109.0, 39.5, -107.5),
    ("Steamboat & North",     40.2, -107.0, 41.0, -106.0),
    ("Southeast Colorado",    37.0, -105.5, 38.5, -102.0),
]


def _get_region(lat: float, lng: float) -> str:
    """Determine sub-region from coordinates."""
    for name, min_lat, min_lng, max_lat, max_lng in REGIONS:
        if min_lat <= lat <= max_lat and min_lng <= lng <= max_lng:
            return name
    return "Colorado"


def _query_overpass() -> Dict:
    """Query Overpass API for Colorado hiking trails."""
    s, w, n, e = CO_BBOX
    query = f"""
    [out:json][timeout:120];
    (
      way["highway"="path"]["sac_scale"]({s},{w},{n},{e});
      way["highway"="footway"]["name"]({s},{w},{n},{e});
      relation["route"="hiking"]["name"]({s},{w},{n},{e});
    );
    out geom;
    """

    logger.info("Sending Overpass query (this may take 30-90 seconds)...")
    for attempt in range(3):
        try:
            resp = requests.post(
                OVERPASS_URL,
                data={"data": query},
                timeout=150,
            )
            resp.raise_for_status()
            data = resp.json()
            elements = data.get("elements", [])
            logger.info(f"Overpass returned {len(elements)} elements")
            return data
        except requests.exceptions.Timeout:
            logger.warning(f"Attempt {attempt+1}/3: Overpass timed out, retrying...")
            time.sleep(10)
        except Exception as e:
            logger.warning(f"Attempt {attempt+1}/3 failed: {e}")
            time.sleep(5 * (attempt + 1))

    logger.error("Failed to query Overpass after 3 attempts")
    return {"elements": []}


def _compute_centroid_from_nodes(geometry: List[Dict]) -> Optional[Tuple[float, float]]:
    """Compute centroid from OSM geometry nodes."""
    if not geometry:
        return None
    lats = [n["lat"] for n in geometry if "lat" in n]
    lngs = [n["lon"] for n in geometry if "lon" in n]
    if not lats:
        return None
    return (round(sum(lats) / len(lats), 6), round(sum(lngs) / len(lngs), 6))


def _compute_length_miles(geometry: List[Dict]) -> Optional[float]:
    """Estimate trail length in miles from geometry using Haversine."""
    if not geometry or len(geometry) < 2:
        return None

    total_km = 0
    for i in range(len(geometry) - 1):
        lat1, lon1 = math.radians(geometry[i]["lat"]), math.radians(geometry[i]["lon"])
        lat2, lon2 = math.radians(geometry[i+1]["lat"]), math.radians(geometry[i+1]["lon"])
        dlat = lat2 - lat1
        dlon = lon2 - lon1
        a = math.sin(dlat/2)**2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon/2)**2
        c = 2 * math.asin(math.sqrt(a))
        total_km += 6371 * c

    miles = round(total_km * 0.621371, 2)
    return miles if miles > 0.05 else None  # Skip very short segments


def _parse_element(element: Dict) -> Optional[Dict]:
    """Parse an OSM element into our trail schema."""
    tags = element.get("tags", {})
    name = tags.get("name", "").strip()
    if not name:
        return None

    # Get geometry
    geom = element.get("geometry", [])
    if not geom:
        # For relations, collect member geometries
        members = element.get("members", [])
        for m in members:
            geom.extend(m.get("geometry", []))

    centroid = _compute_centroid_from_nodes(geom)
    if not centroid:
        return None

    lat, lng = centroid

    # Verify Colorado bounds
    if not (37.0 <= lat <= 41.0 and -109.1 <= lng <= -102.0):
        return None

    # Difficulty from sac_scale
    sac = tags.get("sac_scale", "").strip()
    difficulty = SAC_TO_DIFFICULTY.get(sac, "moderate")

    # Surface
    surface = tags.get("surface", "").strip().lower() or None

    # Length
    length_miles = _compute_length_miles(geom)

    # Dogs
    dogs_tag = tags.get("dog", tags.get("dogs", ""))
    dogs = "yes" if dogs_tag in ("yes", "leashed") else "unknown"

    region = _get_region(lat, lng)
    osm_id = f"{element['type']}/{element['id']}"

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
        "manager": tags.get("operator", ""),
        "region": region,
        "source": "OSM",
        "osm_id": osm_id,
        "url": f"https://www.openstreetmap.org/{osm_id}",
        "lat": lat,
        "lng": lng,
    }


async def main():
    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        logger.error("MONGO_URI not set. Add it to ai/.env")
        sys.exit(1)

    client = AsyncIOMotorClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # Fetch from Overpass
    data = _query_overpass()
    elements = data.get("elements", [])

    # Parse and deduplicate
    logger.info("Parsing OSM elements...")
    trail_map: Dict[str, Dict] = {}
    skipped_unnamed = 0
    skipped_no_geom = 0

    for elem in elements:
        parsed = _parse_element(elem)
        if not parsed:
            if not elem.get("tags", {}).get("name"):
                skipped_unnamed += 1
            else:
                skipped_no_geom += 1
            continue

        name = parsed["name"]
        # Deduplicate by name + approximate centroid (within 0.01 degree)
        key = f"{name}|{round(parsed['lat'],2)}|{round(parsed['lng'],2)}"
        if key not in trail_map:
            trail_map[key] = parsed
        else:
            existing = trail_map[key]
            if (parsed.get("length_miles") or 0) > (existing.get("length_miles") or 0):
                trail_map[key] = parsed

    trails = list(trail_map.values())
    logger.info(f"Parsed {len(trails)} unique OSM trails (skipped {skipped_unnamed} unnamed, {skipped_no_geom} no geometry)")

    # Upsert into MongoDB
    logger.info("Upserting into MongoDB...")
    trail_ops = []
    centroid_ops = []
    for t in trails:
        lat = t.pop("lat")
        lng = t.pop("lng")
        trail_ops.append(UpdateOne(
            {"name": t["name"], "source": "OSM", "osm_id": t.get("osm_id")},
            {"$set": t},
            upsert=True,
        ))
        # Only add centroid if no existing centroid for this trail name
        centroid_ops.append(UpdateOne(
            {"name": t["name"]},
            {"$setOnInsert": {"name": t["name"], "lat": lat, "lng": lng}},
            upsert=True,
        ))

    inserted = 0
    modified = 0
    if trail_ops:
        for i in range(0, len(trail_ops), 500):
            chunk = trail_ops[i:i+500]
            result = await db.trails.bulk_write(chunk)
            inserted += result.upserted_count
            modified += result.modified_count
            logger.info(f"  Trails chunk {i//500+1}: upserted {result.upserted_count}, modified {result.modified_count}")

    if centroid_ops:
        for i in range(0, len(centroid_ops), 500):
            chunk = centroid_ops[i:i+500]
            result = await db.trail_centroids.bulk_write(chunk)
            logger.info(f"  Centroids chunk {i//500+1}: upserted {result.upserted_count}")

    # Check MongoDB size
    total_osm = await db.trails.count_documents({"source": "OSM"})
    total_all = await db.trails.count_documents({})
    stats = await db.command("dbStats")
    storage_mb = stats.get("storageSize", 0) / (1024 * 1024)

    print("\n" + "=" * 60)
    print("OSM OVERPASS CONNECTOR — SUMMARY")
    print("=" * 60)
    print(f"  Raw elements fetched:    {len(elements)}")
    print(f"  Skipped (unnamed):       {skipped_unnamed}")
    print(f"  Skipped (no geometry):   {skipped_no_geom}")
    print(f"  Unique trails parsed:    {len(trails)}")
    print(f"  New trails inserted:     {inserted}")
    print(f"  Existing trails updated: {modified}")
    print(f"  Total OSM trails in DB:  {total_osm}")
    print(f"  Total trails in DB:      {total_all}")
    print(f"  MongoDB storage:         {storage_mb:.1f} MB")
    if storage_mb > 400:
        print("  ⚠️  WARNING: Approaching MongoDB M0 512MB limit!")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    asyncio.run(main())
