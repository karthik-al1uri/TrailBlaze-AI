"""MongoDB access for the quality batches (local only; results go to new collections)."""

import logging
import os
from datetime import datetime, timezone
from typing import Dict, Iterable, Optional

from pymongo import MongoClient, UpdateOne

from data_engineering.connectors.mongo_guard import check_mongo_uri
from data_engineering.quality import metrics

logger = logging.getLogger(__name__)

METRICS = "trail_metrics"
PROFILES = "trail_profiles"
ROUTES = "trail_routes"
PHOTOS = "trail_photos_v2"


def get_db(uri: Optional[str] = None, name: Optional[str] = None):
    uri = uri or os.environ.get("QUALITY_MONGO_URI") or "mongodb://127.0.0.1:27017"
    check_mongo_uri(uri)
    name = name or os.environ.get("QUALITY_DB_NAME") or "trailblaze"
    return MongoClient(uri, serverSelectionTimeoutMS=3000)[name]


def now() -> datetime:
    return datetime.now(timezone.utc)


def ensure_indexes(db) -> None:
    for coll in (METRICS, PROFILES, ROUTES, PHOTOS):
        db[coll].create_index("trail_id", unique=True)


def save_metrics(db, updates: Dict[str, Dict]) -> None:
    """Merge base fields into trail_metrics docs and refresh the derived fields.

    `updates` maps trail_id to the base fields to $set. Derived fields (compose) are recomputed
    from the merged doc, so steps can run in any order and be repeated.
    """
    if not updates:
        return
    existing = {d["trail_id"]: d for d in db[METRICS].find({"trail_id": {"$in": list(updates)}}, {"_id": 0})}
    ops = []
    for tid, fields in updates.items():
        merged = {**existing.get(tid, {}), **fields}
        derived = metrics.compose(merged)
        ops.append(UpdateOne({"trail_id": tid},
                             {"$set": {**fields, **derived, "updated_at": now()},
                              "$setOnInsert": {"trail_id": tid}}, upsert=True))
    db[METRICS].bulk_write(ops, ordered=False)


def batched(items: Iterable, n: int):
    buf = []
    for it in items:
        buf.append(it)
        if len(buf) >= n:
            yield buf
            buf = []
    if buf:
        yield buf


def priority_ids(db) -> list:
    """Trails that matter most, first: most viewed (top 150), reviewed, and NPS trails."""
    out = [r["_id"] for r in db.trail_views.aggregate([
        {"$group": {"_id": "$trail_id", "n": {"$sum": "$count"}}}, {"$sort": {"n": -1}}, {"$limit": 150}])
        if r["_id"]]
    out += [r["trail_id"] for r in db.reviews.find(
        {"hidden": {"$ne": True}, "trail_id": {"$ne": None}}, {"trail_id": 1})]
    out += [t["trail_id"] for t in db.trails.find({"source": "NPS"}, {"trail_id": 1})]
    return list(dict.fromkeys(out))
