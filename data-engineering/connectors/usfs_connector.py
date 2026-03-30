"""
USDA Forest Service trail connector for Colorado national forests.

Fetches trail data from the USFS ArcGIS MapServer and upserts into MongoDB.
Covers: Arapaho & Roosevelt, White River, Pike & San Isabel national forests.

Usage:
    python -m data-engineering.connectors.usfs_connector
    # or from repo root:
    python data-engineering/connectors/usfs_connector.py

No API key required — public USFS open data.
"""

import asyncio
import logging
import os
import sys
import time
from collections import defaultdict
from typing import Dict, List, Optional, Tuple

import requests
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import UpdateOne

_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "ai", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

USFS_TRAILS_URL = (
    "https://apps.fs.usda.gov/arcx/rest/services/EDW"
    "/EDW_TrailNFSPublish_01/MapServer/0/query"
)

# Colorado Region 2 forests — ADMIN_ORG prefix 0202
# 020201 = Arapaho & Roosevelt NF
# 020203 = White River NF (Aspen, Vail, Breckenridge)
# 020206 = Pike & San Isabel NF (Colorado Springs, South Park)
CO_WHERE = "ADMIN_ORG LIKE '0202%'"

USFS_OUT_FIELDS = [
    "OBJECTID", "TRAIL_NAME", "TRAIL_CN", "TRAIL_CLASS", "TRAIL_SURFACE",
    "SEGMENT_LENGTH", "ADMIN_ORG", "MANAGING_ORG",
    "HIKER_PEDESTRIAN_MANAGED", "PACK_SADDLE_MANAGED", "BICYCLE_MANAGED",
    "ALLOWED_TERRA_USE",
]

PAGE_SIZE = 1000

# Map ADMIN_ORG to forest name and region
ORG_TO_FOREST = {
    "020201": ("Arapaho & Roosevelt National Forest", "Rocky Mountains"),
    "020203": ("White River National Forest", "Central Mountains"),
    "020206": ("Pike & San Isabel National Forest", "Front Range"),
}

# Map USFS trail class to difficulty
CLASS_TO_DIFFICULTY = {
    "1": "easy",
    "2": "easy",
    "3": "moderate",
    "4": "hard",
    "5": "hard",
}


def _fetch_page(offset: int = 0) -> Tuple[List[Dict], bool]:
    """Fetch one page of USFS trail features."""
    params = {
        "where": CO_WHERE,
        "outFields": ",".join(USFS_OUT_FIELDS),
        "outSR": "4326",
        "returnGeometry": "true",
        "f": "json",
        "resultRecordCount": PAGE_SIZE,
        "resultOffset": offset,
    }
    for attempt in range(3):
        try:
            resp = requests.get(USFS_TRAILS_URL, params=params, timeout=60)
            resp.raise_for_status()
            data = resp.json()
            if "error" in data:
                logger.error(f"USFS API error: {data['error']}")
                return [], False
            features = data.get("features", [])
            exceeded = data.get("exceededTransferLimit", False)
            return features, exceeded
        except Exception as e:
            logger.warning(f"Attempt {attempt+1}/3 failed: {e}")
            time.sleep(3 * (attempt + 1))
    return [], False


def _compute_centroid(feature: Dict) -> Optional[Tuple[float, float]]:
    """Compute (lat, lng) centroid from polyline geometry."""
    geom = feature.get("geometry", {})
    paths = geom.get("paths", [])
    all_pts = [pt for p in paths for pt in p]
    if not all_pts:
        return None
    avg_lng = sum(p[0] for p in all_pts) / len(all_pts)
    avg_lat = sum(p[1] for p in all_pts) / len(all_pts)
    return (round(avg_lat, 6), round(avg_lng, 6))


def _parse_trail(feature: Dict) -> Optional[Dict]:
    """Parse a USFS trail feature into our trail schema."""
    attrs = feature.get("attributes", {})
    name = (attrs.get("TRAIL_NAME") or "").strip()
    if not name:
        return None

    centroid = _compute_centroid(feature)
    if not centroid:
        return None

    # Verify it's in Colorado bounds (lat 37-41, lng -109 to -102)
    lat, lng = centroid
    if not (37.0 <= lat <= 41.0 and -109.1 <= lng <= -102.0):
        return None

    admin_org = (attrs.get("ADMIN_ORG") or "")[:6]
    forest_info = ORG_TO_FOREST.get(admin_org, ("National Forest", "Colorado"))
    forest_name, region = forest_info

    trail_class = str(attrs.get("TRAIL_CLASS") or "").strip()
    difficulty = CLASS_TO_DIFFICULTY.get(trail_class, "moderate")

    segment_length = attrs.get("SEGMENT_LENGTH")
    length_miles = round(float(segment_length), 2) if segment_length else None

    surface = (attrs.get("TRAIL_SURFACE") or "").strip().lower() or None

    hiker = (attrs.get("HIKER_PEDESTRIAN_MANAGED") or "").strip().upper()
    horse = (attrs.get("PACK_SADDLE_MANAGED") or "").strip().upper()
    bike = (attrs.get("BICYCLE_MANAGED") or "").strip().upper()

    return {
        "name": name,
        "difficulty": difficulty,
        "length_miles": length_miles,
        "surface": surface,
        "hiking": hiker in ("Y", "YES"),
        "horse": horse in ("Y", "YES"),
        "bike": bike in ("Y", "YES"),
        "motorcycle": False,
        "atv": False,
        "dogs": "yes-leash",
        "manager": forest_name,
        "region": region,
        "source": "USFS",
        "url": None,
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

    # Fetch all Colorado USFS trails
    logger.info("Fetching USFS Colorado National Forest trails...")
    all_features = []
    offset = 0
    while True:
        features, exceeded = _fetch_page(offset)
        if not features:
            break
        all_features.extend(features)
        logger.info(f"  Fetched {len(all_features)} features so far...")
        if not exceeded:
            break
        offset += len(features)
        time.sleep(2)

    logger.info(f"Raw features fetched: {len(all_features)}")

    # Parse and deduplicate by name (keep longest segment)
    trail_map: Dict[str, Dict] = {}
    for feat in all_features:
        parsed = _parse_trail(feat)
        if not parsed:
            continue
        name = parsed["name"]
        if name not in trail_map:
            trail_map[name] = parsed
        else:
            existing = trail_map[name]
            if (parsed.get("length_miles") or 0) > (existing.get("length_miles") or 0):
                trail_map[name] = parsed

    trails = list(trail_map.values())
    logger.info(f"Parsed {len(trails)} unique USFS trails")

    # Upsert into MongoDB
    logger.info("Upserting into MongoDB...")
    trail_ops = []
    centroid_ops = []
    for t in trails:
        lat = t.pop("lat")
        lng = t.pop("lng")
        trail_ops.append(UpdateOne(
            {"name": t["name"], "source": "USFS"},
            {"$set": t},
            upsert=True,
        ))
        centroid_ops.append(UpdateOne(
            {"name": t["name"]},
            {"$set": {"name": t["name"], "lat": lat, "lng": lng}},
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
            logger.info(f"  Centroids chunk {i//500+1}: upserted {result.upserted_count}, modified {result.modified_count}")

    # Summary
    total_usfs = await db.trails.count_documents({"source": "USFS"})
    total_all = await db.trails.count_documents({})

    # Check MongoDB size
    stats = await db.command("dbStats")
    storage_mb = stats.get("storageSize", 0) / (1024 * 1024)

    print("\n" + "=" * 60)
    print("USFS CONNECTOR — SUMMARY")
    print("=" * 60)
    print(f"  Raw features fetched:    {len(all_features)}")
    print(f"  Unique trails parsed:    {len(trails)}")
    print(f"  New trails inserted:     {inserted}")
    print(f"  Existing trails updated: {modified}")
    print(f"  Total USFS trails in DB: {total_usfs}")
    print(f"  Total trails in DB:      {total_all}")
    print(f"  MongoDB storage:         {storage_mb:.1f} MB")
    if storage_mb > 400:
        print("  ⚠️  WARNING: Approaching MongoDB M0 512MB limit!")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    asyncio.run(main())
