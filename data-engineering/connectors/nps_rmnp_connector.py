"""
NPS Rocky Mountain National Park trail connector.

Fetches trail data from the NPS ArcGIS FeatureServer for RMNP and upserts
into MongoDB `trailblaze.trails` and `trailblaze.trail_centroids`.

Usage:
    python -m data-engineering.connectors.nps_rmnp_connector
    # or from repo root:
    python data-engineering/connectors/nps_rmnp_connector.py

No API key required — public NPS open data.
"""

import asyncio
import logging
import math
import os
import sys
import time
from collections import defaultdict
from typing import List, Dict, Any, Optional, Tuple

import requests
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import UpdateOne

# Load .env from ai/ directory (shared secrets)
_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "ai", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

# NPS ArcGIS FeatureServer for RMNP trails
RMNP_TRAILS_URL = (
    "https://services1.arcgis.com/fBc8EJBxQRMcHlei/arcgis/rest/services"
    "/ROMO_TRANS_Trails_OfficialVisitorMap_ln_NAD83_1/FeatureServer/0/query"
)

# NPS ArcGIS FeatureServer for RMNP trailheads
RMNP_TRAILHEADS_URL = (
    "https://services1.arcgis.com/fBc8EJBxQRMcHlei/arcgis/rest/services"
    "/ROMO_TRANS_Trailheads_public_VIEW/FeatureServer/0/query"
)

PAGE_SIZE = 1000

# Difficulty mapping from NPS trail class
TRLCLASS_TO_DIFFICULTY = {
    "Class 1": "easy",
    "Class 2": "easy",
    "Class 3": "moderate",
    "Class 4": "hard",
    "Class 5": "hard",
}


def _fetch_page(url: str, offset: int = 0) -> Tuple[List[Dict], bool]:
    """Fetch one page of features from NPS ArcGIS."""
    params = {
        "where": "1=1",
        "outFields": "*",
        "outSR": "4326",
        "f": "json",
        "resultRecordCount": PAGE_SIZE,
        "resultOffset": offset,
        "returnGeometry": "true",
    }
    for attempt in range(3):
        try:
            resp = requests.get(url, params=params, timeout=30)
            resp.raise_for_status()
            data = resp.json()
            if "error" in data:
                logger.error(f"API error: {data['error']}")
                return [], False
            features = data.get("features", [])
            exceeded = data.get("exceededTransferLimit", False)
            return features, exceeded
        except Exception as e:
            logger.warning(f"Attempt {attempt+1}/3 failed: {e}")
            time.sleep(2 * (attempt + 1))
    return [], False


def _fetch_all(url: str) -> List[Dict]:
    """Fetch all features with pagination."""
    all_features = []
    offset = 0
    while True:
        features, exceeded = _fetch_page(url, offset)
        if not features:
            break
        all_features.extend(features)
        logger.info(f"  Fetched {len(all_features)} features so far...")
        if not exceeded:
            break
        offset += len(features)
        time.sleep(1)
    return all_features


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


def _estimate_difficulty(attrs: Dict) -> str:
    """Estimate difficulty from trail class, length, and elevation."""
    trl_class = (attrs.get("TRLCLASS") or "").strip()
    if trl_class in TRLCLASS_TO_DIFFICULTY:
        return TRLCLASS_TO_DIFFICULTY[trl_class]

    # Fallback: estimate from length
    length_mi = attrs.get("Lngth_Mile") or 0
    if length_mi > 8:
        return "hard"
    elif length_mi > 3:
        return "moderate"
    return "easy"


def _parse_trail(feature: Dict) -> Optional[Dict]:
    """Parse a single NPS trail feature into our trail schema."""
    attrs = feature.get("attributes", {})
    name = (attrs.get("TRLNAME") or "").strip()
    if not name or name in (" ", ""):
        return None

    # Skip non-existing trails
    status = (attrs.get("TRLSTATUS") or "").strip()
    if status and status.lower() != "existing":
        return None

    centroid = _compute_centroid(feature)
    if not centroid:
        return None

    length_mi = attrs.get("Lngth_Mile")
    if length_mi:
        length_mi = round(float(length_mi), 2)

    surface = (attrs.get("TRLSURFACE") or "").strip() or None
    trl_use = (attrs.get("TRLUSE") or "").lower()
    hiking = "hiker" in trl_use or "pedestrian" in trl_use
    horse = "saddle" in trl_use or "horse" in trl_use

    difficulty = _estimate_difficulty(attrs)

    return {
        "name": name,
        "difficulty": difficulty,
        "length_miles": length_mi,
        "surface": surface.lower() if surface else None,
        "hiking": hiking,
        "horse": horse,
        "bike": False,
        "motorcycle": False,
        "atv": False,
        "dogs": "no",  # Dogs not allowed in RMNP
        "manager": "Rocky Mountain National Park",
        "region": "Rocky Mountains",
        "source": "NPS",
        "nps_id": attrs.get("FEATUREID") or str(attrs.get("OBJECTID_12", "")),
        "url": "https://www.nps.gov/romo/planyourvisit/hiking.htm",
        "lat": centroid[0],
        "lng": centroid[1],
    }


async def main():
    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        logger.error("MONGO_URI not set. Add it to ai/.env")
        sys.exit(1)

    client = AsyncIOMotorClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # --- Fetch RMNP trails ---
    logger.info("Fetching Rocky Mountain National Park trails from NPS ArcGIS...")
    raw_features = _fetch_all(RMNP_TRAILS_URL)
    logger.info(f"Raw features fetched: {len(raw_features)}")

    # Parse and deduplicate by name (take longest segment if duplicates)
    trail_map: Dict[str, Dict] = {}
    for feat in raw_features:
        parsed = _parse_trail(feat)
        if not parsed:
            continue
        name = parsed["name"]
        if name not in trail_map:
            trail_map[name] = parsed
        else:
            # Keep the longer segment
            existing = trail_map[name]
            if (parsed.get("length_miles") or 0) > (existing.get("length_miles") or 0):
                trail_map[name] = parsed

    trails = list(trail_map.values())
    logger.info(f"Parsed {len(trails)} unique RMNP trails")

    # --- Upsert into MongoDB ---
    logger.info("Upserting into MongoDB...")

    # Trails collection
    trail_ops = []
    centroid_ops = []
    for t in trails:
        lat = t.pop("lat")
        lng = t.pop("lng")

        trail_ops.append(UpdateOne(
            {"name": t["name"], "source": "NPS"},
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

    # --- Fetch RMNP trailheads ---
    logger.info("Fetching RMNP trailheads...")
    try:
        th_features = _fetch_all(RMNP_TRAILHEADS_URL)
        logger.info(f"Trailheads fetched: {len(th_features)}")
    except Exception as e:
        logger.warning(f"Trailhead fetch failed (non-critical): {e}")
        th_features = []

    # --- Summary ---
    total_trails = await db.trails.count_documents({"source": "NPS"})
    total_centroids = await db.trail_centroids.count_documents({})

    print("\n" + "=" * 60)
    print("NPS RMNP CONNECTOR — SUMMARY")
    print("=" * 60)
    print(f"  Raw features fetched:    {len(raw_features)}")
    print(f"  Unique trails parsed:    {len(trails)}")
    print(f"  New trails inserted:     {inserted}")
    print(f"  Existing trails updated: {modified}")
    print(f"  Skipped (duplicates):    {len(raw_features) - len(trails)}")
    print(f"  Trailheads fetched:      {len(th_features)}")
    print(f"  Total NPS trails in DB:  {total_trails}")
    print(f"  Total centroids in DB:   {total_centroids}")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    asyncio.run(main())
