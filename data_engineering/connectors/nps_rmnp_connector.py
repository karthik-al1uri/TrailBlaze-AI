"""
NPS Rocky Mountain National Park trail connector.

Fetches trail data from the NPS ArcGIS FeatureServer for RMNP and upserts
into MongoDB `trailblaze.trails` and `trailblaze.trail_centroids`.

Usage (from the repository root; writes only to a local MongoDB unless
--allow-remote is passed):
    python -m data_engineering.connectors.nps_rmnp_connector [--allow-remote]
    # or all loaders in order:
    python -m data_engineering.load_all --sources nps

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

from data_engineering.connectors.centroids import centroid_upsert
from data_engineering.connectors.mongo_guard import check_mongo_uri
from data_engineering.trail_ids import make_record, nps_trail_ids, resolve_duplicates

# Load the repository-root .env (variables already set always win)
_env_path = os.path.join(os.path.dirname(__file__), "..", "..", ".env")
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
# Class 1/2 = minimally developed (backcountry) → hard
# Class 3 = developed → moderate
# Class 4/5 = highly/fully developed (paved, boardwalk) → easy
TRLCLASS_TO_DIFFICULTY = {
    "Class 1": "hard",
    "Class 2": "hard",
    "Class 3": "moderate",
    "Class 4": "easy",
    "Class 5": "easy",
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
            t0 = time.time()
            resp = requests.get(url, params=params, timeout=30)
            elapsed = time.time() - t0
            if elapsed > 15:
                print(f"WARNING: NPS API is taking too long — responded in {elapsed:.1f}s. "
                      f"If this continues past 60s, press Ctrl+C and report the issue.")
            resp.raise_for_status()
            data = resp.json()
            if "error" in data:
                logger.error(f"API error: {data['error']}")
                return [], False
            features = data.get("features", [])
            exceeded = data.get("exceededTransferLimit", False)
            return features, exceeded
        except requests.exceptions.Timeout:
            print(f"WARNING: NPS API is taking too long — possible timeout or rate limit. "
                  f"Waited 30s. If this continues past 60s, press Ctrl+C and report the issue.")
            logger.warning(f"Attempt {attempt+1}/3 timed out after 30s")
            time.sleep(2 * (attempt + 1))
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


def merge_features(raw_features: List[Dict]) -> Tuple[Dict[str, Dict], int, int]:
    """Parse segments and merge them by trail name (sum lengths, average centroids).

    Returns ({name: {"doc", "feature_ids", "object_ids", "paths"}}, skipped, errors).
    """
    merged: Dict[str, Dict] = {}
    trail_segments: Dict[str, list] = defaultdict(list)  # name -> [(lat,lng,length), ...]
    errors = 0
    for feat in raw_features:
        try:
            parsed = _parse_trail(feat)
        except Exception as e:
            logger.warning(f"Error parsing feature: {e}")
            errors += 1
            continue
        if not parsed:
            continue
        name = parsed["name"]
        trail_segments[name].append((
            parsed["lat"], parsed["lng"], parsed.get("length_miles") or 0
        ))
        if name not in merged:
            merged[name] = {"doc": parsed, "feature_ids": set(), "object_ids": [], "paths": []}
        else:
            # Keep the harder difficulty if segments differ
            rank = {"easy": 0, "moderate": 1, "hard": 2}
            doc = merged[name]["doc"]
            if rank.get(parsed["difficulty"], 0) > rank.get(doc["difficulty"], 0):
                doc["difficulty"] = parsed["difficulty"]
        entry = merged[name]
        attrs = feat.get("attributes") or {}
        fid = str(attrs.get("FEATUREID") or "").strip()
        if fid:
            entry["feature_ids"].add(fid)
        oid = attrs.get("OBJECTID_12", attrs.get("OBJECTID"))
        if oid is not None:
            entry["object_ids"].append(oid)
        entry["paths"].extend((feat.get("geometry") or {}).get("paths") or [])

    for name, segs in trail_segments.items():
        doc = merged[name]["doc"]
        total_len = round(sum(s[2] for s in segs), 2)
        doc["length_miles"] = total_len if total_len > 0 else doc.get("length_miles")
        doc["lat"] = round(sum(s[0] for s in segs) / len(segs), 6)
        doc["lng"] = round(sum(s[1] for s in segs) / len(segs), 6)

    skipped = len(raw_features) - sum(len(s) for s in trail_segments.values())
    return merged, skipped, errors


def assign_trail_ids(merged: Dict[str, Dict]) -> Dict[str, str]:
    """{name: trail_id} for merged NPS trails, unique across the set."""
    ids = nps_trail_ids({n: e["feature_ids"] for n, e in merged.items()})
    names = list(ids)
    return dict(zip(names, resolve_duplicates([ids[n] for n in names])))


def _source_ids(entry: Dict) -> Dict:
    return {"feature_ids": sorted(entry["feature_ids"]), "object_ids": entry["object_ids"]}


def trail_records(merged: Dict[str, Dict]) -> List[Dict]:
    """Per-trail records (trail_id, source_ids, centroid, paths, length_mi)."""
    ids = assign_trail_ids(merged)
    return [
        make_record(ids[name], "NPS", name, _source_ids(e), e["paths"],
                    e["doc"].get("length_miles"))
        for name, e in merged.items()
    ]


def fetch_trail_records() -> List[Dict]:
    """Fetch RMNP trails from NPS and return one record per merged trail."""
    merged, _, _ = merge_features(_fetch_all(RMNP_TRAILS_URL))
    return trail_records(merged)


async def main(allow_remote: bool = False):
    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        logger.error("MONGO_URI not set. Add it to the root .env")
        sys.exit(1)
    check_mongo_uri(mongo_uri, allow_remote)

    client = AsyncIOMotorClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # --- Fetch RMNP trails ---
    logger.info("Fetching Rocky Mountain National Park trails from NPS ArcGIS...")
    raw_features = _fetch_all(RMNP_TRAILS_URL)
    logger.info(f"Raw features fetched: {len(raw_features)}")

    merged, skipped, errors = merge_features(raw_features)
    trails = [e["doc"] for e in merged.values()]
    logger.info(f"Parsed {len(trails)} unique RMNP trails from {len(raw_features)} segments ({skipped} skipped, {errors} errors)")
    trail_id_by_name = assign_trail_ids(merged)

    # --- Upsert into MongoDB ---
    logger.info("Upserting into MongoDB...")

    # Trails collection
    trail_ops = []
    centroid_ops = []
    for t in trails:
        lat = t.pop("lat")
        lng = t.pop("lng")
        t["trail_id"] = trail_id_by_name[t["name"]]
        t["source_ids"] = _source_ids(merged[t["name"]])

        trail_ops.append(UpdateOne(
            {"name": t["name"], "source": "NPS"},
            {"$set": t},
            upsert=True,
        ))
        centroid_ops.append(centroid_upsert(t["name"], lat, lng, "NPS"))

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
    print(f"  Trails fetched from NPS: {len(raw_features)} segments")
    print(f"  Unique trails parsed:    {len(trails)}")
    print(f"  New trails inserted:     {inserted}")
    print(f"  Existing trails updated: {modified}")
    print(f"  Duplicates skipped:      {skipped}")
    print(f"  Errors:                  {errors}")
    print(f"  Trailheads fetched:      {len(th_features)}")
    print(f"  Total NPS trails in DB:  {total_trails}")
    print(f"  Total centroids in DB:   {total_centroids}")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    import argparse

    _parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    _parser.add_argument("--allow-remote", action="store_true",
                         help="allow writing to a non-local MongoDB host")
    asyncio.run(main(allow_remote=_parser.parse_args().allow_remote))
