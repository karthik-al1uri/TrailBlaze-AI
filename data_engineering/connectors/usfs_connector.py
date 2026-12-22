"""
USDA Forest Service trail connector for ALL Colorado national forests.

Fetches trail data from the USFS EDW ArcGIS MapServer using a spatial
query (Colorado bounding box) and upserts into MongoDB.

Covers all Colorado NFs: Arapaho & Roosevelt, White River, Pike & San Isabel,
Rio Grande, San Juan, Grand Mesa / Uncompahgre / Gunnison, Routt.

Usage (from the repository root; writes only to a local MongoDB unless
--allow-remote is passed):
    python -m data_engineering.connectors.usfs_connector [--allow-remote]
    # or all loaders in order:
    python -m data_engineering.load_all --sources usfs

No API key required — public USFS open data.
"""

import asyncio
import json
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

from data_engineering.connectors.centroids import centroid_upsert
from data_engineering.connectors.mongo_guard import check_mongo_uri
from data_engineering.trail_ids import make_record, resolve_duplicates, usfs_trail_ids

_env_path = os.path.join(os.path.dirname(__file__), "..", "..", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

# Correct USFS endpoint — EDW_TrailNFSPublish_01 (not EDW_TrailNFS_01)
USFS_TRAILS_URL = (
    "https://apps.fs.usda.gov/arcx/rest/services/EDW"
    "/EDW_TrailNFSPublish_01/MapServer/0/query"
)

# Colorado bounding box as ArcGIS geometry envelope (NAD83 / WKID 4269)
CO_GEOMETRY = json.dumps({
    "xmin": -109.1, "ymin": 37.0,
    "xmax": -102.0, "ymax": 41.0,
    "spatialReference": {"wkid": 4269},
})

# Fields that actually exist on EDW_TrailNFSPublish_01
USFS_OUT_FIELDS = ",".join([
    "TRAIL_NAME", "TRAIL_NO", "TRAIL_CLASS", "TRAIL_SURFACE",
    "SEGMENT_LENGTH", "GIS_MILES", "ADMIN_ORG", "MANAGING_ORG",
    "HIKER_PEDESTRIAN_MANAGED", "PACK_SADDLE_MANAGED",
    "BICYCLE_MANAGED", "MOTORCYCLE_MANAGED", "ATV_MANAGED",
])

PAGE_SIZE = 500  # USFS server 500s on 2000 with geometry; 500 works reliably

# ADMIN_ORG 4-digit prefix → (forest name, region)
# Region 2 (Rocky Mountain) Colorado forests
ORG_TO_FOREST: Dict[str, Tuple[str, str]] = {
    "0204": ("Grand Mesa / Uncompahgre / Gunnison NF", "Western Slope"),
    "0206": ("Pike & San Isabel NF", "Front Range"),
    "0209": ("Arapaho & Roosevelt NF", "Northern Colorado"),
    "0210": ("Rio Grande NF", "Southern Colorado"),
    "0212": ("Routt NF", "Northern Colorado"),
    "0213": ("San Juan NF", "Southwest Colorado"),
    "0215": ("White River NF", "Western Slope"),
}

# Map USFS trail class to difficulty
# Class 1-2 = minimally developed → easy
# Class 3 = moderately developed → moderate
# Class 4-5 = highly developed (can be steep/technical) → hard
CLASS_TO_DIFFICULTY = {
    "1": "easy",
    "2": "easy",
    "3": "moderate",
    "4": "hard",
    "5": "hard",
}


def _fetch_page(batch_num: int, offset: int = 0) -> Tuple[List[Dict], bool]:
    """Fetch one page of USFS trail features using spatial query (POST)."""
    # USFS ArcGIS requires POST for spatial envelope queries
    data = {
        "geometry": CO_GEOMETRY,
        "geometryType": "esriGeometryEnvelope",
        "spatialRel": "esriSpatialRelIntersects",
        "outFields": USFS_OUT_FIELDS,
        "outSR": "4326",
        "returnGeometry": "true",
        "f": "json",
        "resultRecordCount": str(PAGE_SIZE),
        "resultOffset": str(offset),
    }

    for attempt in range(2):  # max 2 attempts (initial + 1 retry)
        try:
            t0 = time.time()
            resp = requests.post(USFS_TRAILS_URL, data=data, timeout=45)
            elapsed = time.time() - t0
            if elapsed > 20:
                print(f"  (batch {batch_num} took {elapsed:.1f}s — USFS API is slow)")
            resp.raise_for_status()
            result = resp.json()
            if "error" in result:
                logger.error(f"USFS API error: {result['error']}")
                return [], False
            features = result.get("features", [])
            exceeded = result.get("exceededTransferLimit", False)
            return features, exceeded
        except requests.exceptions.Timeout:
            if attempt == 0:
                print(f"WARNING: USFS API timed out on batch {batch_num}. Retrying once...")
                time.sleep(10)
            else:
                print(f"ERROR: USFS API failed after retry on batch {batch_num}. Skipping batch and "
                      f"continuing. If this keeps happening, the USFS server may be down — "
                      f"report the problem and stop the script.")
                return [], False
        except Exception as e:
            if attempt == 0:
                logger.warning(f"Batch {batch_num} attempt {attempt+1} failed: {e}. Retrying...")
                time.sleep(10)
            else:
                print(f"ERROR: USFS API failed after retry on batch {batch_num}: {e}. Skipping.")
                return [], False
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


def _get_forest_info(admin_org: str) -> Tuple[str, str]:
    """Map ADMIN_ORG code to (forest name, region) using 4-digit prefix."""
    org = str(admin_org or "").strip()
    prefix = org[:4]
    if prefix in ORG_TO_FOREST:
        return ORG_TO_FOREST[prefix]
    # Fallback: unknown Colorado forest
    return ("Colorado National Forest", "Colorado")


def _parse_trail(feature: Dict) -> Optional[Dict]:
    """Parse a USFS trail feature into our trail schema."""
    # The service has returned both TRAIL_NAME and trail_name over time
    # (lowercase as of 2026-12); match field names case-insensitively.
    attrs = {k.upper(): v for k, v in (feature.get("attributes") or {}).items()}
    name = (attrs.get("TRAIL_NAME") or "").strip()
    if not name:
        return None

    centroid = _compute_centroid(feature)
    if not centroid:
        return None

    # Verify it's in Colorado bounds
    lat, lng = centroid
    if not (37.0 <= lat <= 41.0 and -109.1 <= lng <= -102.0):
        return None

    forest_name, region = _get_forest_info(attrs.get("ADMIN_ORG"))

    trail_class = str(attrs.get("TRAIL_CLASS") or "").strip()
    difficulty = CLASS_TO_DIFFICULTY.get(trail_class, "moderate")

    # Use GIS_MILES (computed from geometry), fall back to SEGMENT_LENGTH
    gis_miles = attrs.get("GIS_MILES")
    seg_len = attrs.get("SEGMENT_LENGTH")
    length_miles = None
    if gis_miles and float(gis_miles) > 0:
        length_miles = round(float(gis_miles), 2)
    elif seg_len and float(seg_len) > 0:
        length_miles = round(float(seg_len), 2)

    surface = (attrs.get("TRAIL_SURFACE") or "").strip().lower() or None
    if surface == "native material":
        surface = "dirt"

    # USFS uses date ranges (e.g. "06/01-09/15") or empty for managed uses
    hiker = bool(attrs.get("HIKER_PEDESTRIAN_MANAGED"))
    horse = bool(attrs.get("PACK_SADDLE_MANAGED"))
    bike = bool(attrs.get("BICYCLE_MANAGED"))
    motorcycle = bool(attrs.get("MOTORCYCLE_MANAGED"))
    atv = bool(attrs.get("ATV_MANAGED"))

    return {
        "name": name,
        "difficulty": difficulty,
        "length_miles": length_miles,
        "surface": surface,
        "hiking": hiker,
        "horse": horse,
        "bike": bike,
        "motorcycle": motorcycle,
        "atv": atv,
        "dogs": "yes-leash",  # Generally allowed on-leash in national forests
        "manager": forest_name,
        "region": region,
        "source": "USFS",
        "url": None,
        "lat": lat,
        "lng": lng,
    }


def _trail_no(feature: Dict) -> str:
    attrs = {k.upper(): v for k, v in (feature.get("attributes") or {}).items()}
    return str(attrs.get("TRAIL_NO") or "").strip()


def fetch_all_features() -> List[Dict]:
    """Fetch every Colorado USFS trail segment (paginated)."""
    all_features: List[Dict] = []
    offset = 0
    batch_num = 0
    script_start = time.time()

    while True:
        batch_num += 1
        print(f"Fetching batch {batch_num} (offset {offset})... [this may take up to 45s]")

        features, exceeded = _fetch_page(batch_num, offset)
        if not features:
            if exceeded:
                # Empty response but more data — skip this batch
                offset += PAGE_SIZE
                continue
            break

        all_features.extend(features)
        print(f"Batch {batch_num}: Got {len(features)} trails. Total fetched so far: {len(all_features)}")

        if not exceeded:
            break

        offset += PAGE_SIZE
        time.sleep(1)  # Rate-limit between paginated calls

        # Elapsed time warning
        elapsed_min = (time.time() - script_start) / 60
        if elapsed_min > 10:
            print("WARNING: Script has been running for 10+ minutes. USFS may be "
                  "throttling. Consider running again later.")
    return all_features


def merge_features(all_features: List[Dict]) -> Tuple[Dict[str, Dict], int, int]:
    """Parse segments and merge them by trail name.

    Returns ({name: {"doc", "trail_nos", "paths", "segments"}}, skipped, errors).
    `doc` is the loader's trails document (still carrying lat/lng).
    """
    trail_map: Dict[str, Dict] = {}
    trail_segments: Dict[str, list] = defaultdict(list)
    errors = 0

    for feat in all_features:
        try:
            parsed = _parse_trail(feat)
        except Exception:
            errors += 1
            continue
        if not parsed:
            continue
        name = parsed["name"]
        trail_segments[name].append((
            parsed["lat"], parsed["lng"], parsed.get("length_miles") or 0
        ))
        if name not in trail_map:
            trail_map[name] = {"doc": parsed, "trail_nos": set(), "paths": [], "segments": 0}
        else:
            # Keep the harder difficulty if segments differ
            rank = {"easy": 0, "moderate": 1, "hard": 2}
            doc = trail_map[name]["doc"]
            if rank.get(parsed["difficulty"], 0) > rank.get(doc["difficulty"], 0):
                doc["difficulty"] = parsed["difficulty"]
        entry = trail_map[name]
        entry["segments"] += 1
        no = _trail_no(feat)
        if no:
            entry["trail_nos"].add(no)
        entry["paths"].extend((feat.get("geometry") or {}).get("paths") or [])

    # Merge segment data: sum lengths, average centroids
    for name, segs in trail_segments.items():
        if name not in trail_map:
            continue
        doc = trail_map[name]["doc"]
        total_len = round(sum(s[2] for s in segs), 2)
        doc["length_miles"] = total_len if total_len > 0 else doc.get("length_miles")
        doc["lat"] = round(sum(s[0] for s in segs) / len(segs), 6)
        doc["lng"] = round(sum(s[1] for s in segs) / len(segs), 6)

    skipped = len(all_features) - sum(len(s) for s in trail_segments.values())
    return trail_map, skipped, errors


def assign_trail_ids(merged: Dict[str, Dict]) -> Dict[str, str]:
    """{name: trail_id} for merged USFS trails, unique across the set."""
    ids = usfs_trail_ids({n: e["trail_nos"] for n, e in merged.items()})
    names = list(ids)
    return dict(zip(names, resolve_duplicates([ids[n] for n in names])))


def trail_records(merged: Dict[str, Dict]) -> List[Dict]:
    """Per-trail records (trail_id, source_ids, centroid, paths, length_mi)."""
    ids = assign_trail_ids(merged)
    out = []
    for name, e in merged.items():
        rec = make_record(
            ids[name], "USFS", name,
            {"trail_nos": sorted(e["trail_nos"])},
            e["paths"], e["doc"].get("length_miles"),
        )
        out.append(rec)
    return out


def fetch_trail_records() -> List[Dict]:
    """Fetch USFS and return one record per merged trail."""
    merged, _, _ = merge_features(fetch_all_features())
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

    # --- Fetch all Colorado USFS trails ---
    print("Starting USFS Colorado trail ingestion...")
    all_features = fetch_all_features()
    print(f"All batches done. Processing and upserting...")

    merged, skipped_noname, errors = merge_features(all_features)
    trails = [e["doc"] for e in merged.values()]
    if all_features and not trails:
        logger.error(f"Parsed 0 trails from {len(all_features)} segments; the USFS "
                     "field names or geometry may have changed. Nothing written.")
        client.close()
        sys.exit(1)
    print(f"Parsed {len(trails)} unique trails from {len(all_features)} segments "
          f"({skipped_noname} unnamed/skipped, {errors} errors)")
    trail_id_by_name = assign_trail_ids(merged)

    # --- Upsert into MongoDB ---
    trail_ops = []
    centroid_ops = []
    for t in trails:
        lat = t.pop("lat")
        lng = t.pop("lng")
        t["trail_id"] = trail_id_by_name[t["name"]]
        t["source_ids"] = {"trail_nos": sorted(merged[t["name"]]["trail_nos"])}
        trail_ops.append(UpdateOne(
            {"name": t["name"], "source": "USFS"},
            {"$set": t},
            upsert=True,
        ))
        centroid_ops.append(centroid_upsert(t["name"], lat, lng, "USFS"))

    inserted = 0
    modified = 0
    if trail_ops:
        total_chunks = (len(trail_ops) + 499) // 500
        for i in range(0, len(trail_ops), 500):
            chunk = trail_ops[i:i+500]
            result = await db.trails.bulk_write(chunk)
            inserted += result.upserted_count
            modified += result.modified_count
            print(f"  Inserting batch {i//500+1} of {total_chunks}...")

    if centroid_ops:
        for i in range(0, len(centroid_ops), 500):
            chunk = centroid_ops[i:i+500]
            await db.trail_centroids.bulk_write(chunk)

    # --- Summary ---
    total_usfs = await db.trails.count_documents({"source": "USFS"})
    total_all = await db.trails.count_documents({})

    # Check MongoDB size
    stats = await db.command("dbStats")
    storage_mb = stats.get("storageSize", 0) / (1024 * 1024)

    print("\n" + "=" * 60)
    print("USFS CONNECTOR — SUMMARY")
    print("=" * 60)
    print(f"  Trails fetched from USFS: {len(all_features)} segments")
    print(f"  Unique trails parsed:     {len(trails)}")
    print(f"  New trails inserted:      {inserted}")
    print(f"  Existing trails updated:  {modified}")
    print(f"  Duplicates skipped:       {skipped_noname}")
    print(f"  Errors:                   {errors}")
    print(f"  Total USFS trails in DB:  {total_usfs}")
    print(f"  Total trails in DB:       {total_all}")
    print(f"  MongoDB storage:          {storage_mb:.1f} MB")
    if storage_mb > 400:
        print("  WARNING: MongoDB M0 free tier is approaching 512MB limit. "
              "Consider pruning OSM data or upgrading tier.")
    print("=" * 60)

    client.close()


if __name__ == "__main__":
    import argparse

    _parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    _parser.add_argument("--allow-remote", action="store_true",
                         help="allow writing to a non-local MongoDB host")
    asyncio.run(main(allow_remote=_parser.parse_args().allow_remote))
