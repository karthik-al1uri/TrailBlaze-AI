"""Single entry point for the Stage 4.5a data-quality batches.

    python -m data_engineering.quality.run --steps lengths,elevation,geometry,bad_data,photos [--limit N]

Steps always run in dependency order (geometry, lengths, bad_data, elevation, photos) whatever the
order given. Everything is idempotent and resumable: finished trails are skipped, raw API responses
are cached under .cache/, results are written to new collections only (trail_metrics, trail_profiles,
trail_routes, trail_photos_v2). Prints a coverage report at the end.
"""

import argparse
import json
import logging
import sys
from typing import List, Optional

from data_engineering.quality import store
from data_engineering.quality.polite_http import PoliteClient

ORDER = ["geometry", "lengths", "bad_data", "elevation", "photos"]
logger = logging.getLogger("quality")


def coverage(db) -> dict:
    n_trails = db.trails.count_documents({})
    m = db[store.METRICS]
    return {
        "trails": n_trails,
        "metrics_docs": m.count_documents({}),
        "routes": db[store.ROUTES].count_documents({}),
        "routes_changed": db[store.ROUTES].count_documents({"changed": True}),
        "with_mapped_length": m.count_documents({"mapped_length_mi": {"$gt": 0}}),
        "length_primary_mapped": m.count_documents({"length_primary": "mapped"}),
        "length_primary_listed": m.count_documents({"length_primary": "listed"}),
        "length_none": m.count_documents({"length_primary": None}),
        "elevation_computed": m.count_documents({"elevation_gain_ft_computed": {"$ne": None}}),
        "elevation_any": m.count_documents({"elevation_gain_ft": {"$ne": None}}),
        "est_time": m.count_documents({"est_time_min": {"$ne": None}}),
        "low_confidence": m.count_documents({"low_confidence": True}),
        "exclude_from_map": m.count_documents({"exclude_from_map": True}),
        "profiles": db[store.PROFILES].count_documents({}),
        "trails_with_photos": db[store.PHOTOS].count_documents({"photos.0": {"$exists": True}}),
        "photos_by_source": {d["_id"]: d["n"] for d in db[store.PHOTOS].aggregate([
            {"$unwind": "$photos"}, {"$group": {"_id": "$photos.source", "n": {"$sum": 1}}}])},
    }


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--steps", default=",".join(ORDER))
    ap.add_argument("--limit", type=int, default=None, help="process at most N trails per step")
    ap.add_argument("--force", action="store_true", help="redo finished trails (geometry step)")
    ap.add_argument("--max-calls", type=int, default=None, help="stop the elevation step after N API calls")
    ap.add_argument("--photo-sample", type=int, default=None,
                    help="photos: only N trails (featured/popular first, then a spread)")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    wanted = [s.strip() for s in args.steps.split(",") if s.strip()]
    bad = [s for s in wanted if s not in ORDER]
    if bad:
        ap.error(f"unknown steps: {bad}")

    db = store.get_db()
    store.ensure_indexes(db)
    client = PoliteClient()
    report = {}
    for step in [s for s in ORDER if s in wanted]:
        logger.info("step %s", step)
        if step == "geometry":
            from data_engineering.quality.routes_step import run_geometry
            report[step] = run_geometry(db, args.limit, args.force)
        elif step == "lengths":
            from data_engineering.quality.routes_step import run_lengths
            report[step] = run_lengths(db, args.limit)
        elif step == "bad_data":
            from data_engineering.quality.bad_data_step import run_bad_data
            report[step] = run_bad_data(db, args.limit, client)
        elif step == "elevation":
            from data_engineering.quality.elevation_step import run_elevation
            report[step] = run_elevation(db, client, args.limit, max_calls=args.max_calls)
        elif step == "photos":
            from data_engineering.quality.photos_step import run_photos
            report[step] = run_photos(db, client, args.photo_sample or args.limit)
    # derived fields depend on every step: refresh them once more at the end
    refresh_derived(db)
    report["http"] = client.summary()
    report["coverage"] = coverage(db)
    print(json.dumps(report, indent=2, default=str))
    return 0


def refresh_derived(db) -> None:
    from pymongo import UpdateOne
    from data_engineering.quality import metrics
    ops = []
    for m in db[store.METRICS].find({}, {"_id": 0}):
        ops.append(UpdateOne({"trail_id": m["trail_id"]}, {"$set": metrics.compose(m)}))
        if len(ops) >= 1000:
            db[store.METRICS].bulk_write(ops, ordered=False)
            ops = []
    if ops:
        db[store.METRICS].bulk_write(ops, ordered=False)


if __name__ == "__main__":
    sys.exit(main())
