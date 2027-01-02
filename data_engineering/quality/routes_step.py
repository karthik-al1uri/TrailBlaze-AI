"""Steps `geometry` and `lengths`: stitched routes, mapped length, listed length, primary length."""

import logging
from typing import Dict, Optional

from data_engineering.quality import geo
from data_engineering.quality.store import METRICS, PROFILES, ROUTES, batched, now, save_metrics

MERGED_FLAG = "merged_same_name"

logger = logging.getLogger(__name__)


def _anchors(db) -> Dict[str, tuple]:
    """trail_id -> (lat, lng): metrics location_fix when present, else the stored trail location."""
    out = {l["trail_id"]: (l["lat"], l["lng"]) for l in db.trail_locations.find({}, {"_id": 0})
           if l.get("lat") is not None and l.get("lng") is not None}
    for m in db[METRICS].find({"location_fix": {"$ne": None}}, {"_id": 0, "trail_id": 1, "location_fix": 1}):
        fx = m["location_fix"]
        out[m["trail_id"]] = (fx["lat"], fx["lng"])
    return out


def _flags_with_merge(existing_flags, ambiguous: bool):
    flags = [f for f in (existing_flags or []) if f != MERGED_FLAG]
    return flags + [MERGED_FLAG] if ambiguous else flags


def run_geometry(db, limit: Optional[int] = None, force: bool = False) -> Dict:
    """Clean every stored route (order, orient, drop stray fragments) into trail_routes."""
    done = set() if force else {d["trail_id"] for d in db[ROUTES].find({}, {"trail_id": 1})}
    q = {"paths.0": {"$exists": True}, "found": {"$ne": False}}
    cur = db.trail_geometry.find(q, {"_id": 0, "trail_id": 1, "paths": 1, "source": 1, "name": 1})
    anchors = _anchors(db)
    listed = {t["trail_id"]: t.get("length_miles") or None
              for t in db.trails.find({}, {"_id": 0, "trail_id": 1, "length_miles": 1})}
    old_flags = {m["trail_id"]: m.get("flags") for m in db[METRICS].find({}, {"_id": 0, "trail_id": 1, "flags": 1})}
    old_len = {d["trail_id"]: d.get("length_mi") for d in db[ROUTES].find({}, {"trail_id": 1, "length_mi": 1})}
    stats = {"routes": 0, "changed": 0, "with_clusters_dropped": 0, "ambiguous_clusters": 0,
             "stale_profiles_cleared": 0, "reordered_only": 0, "with_fragments_dropped": 0,
             "fragments_dropped": 0, "skipped_done": 0}
    n = 0
    for chunk in batched(cur, 200):
        docs, updates, stale = [], {}, []
        for g in chunk:
            if g["trail_id"] in done:
                stats["skipped_done"] += 1
                continue
            if limit is not None and n >= limit:
                break
            n += 1
            raw = geo.clean_input(g["paths"])
            r = geo.clean_route(g["paths"], anchor=anchors.get(g["trail_id"]),
                               listed_mi=listed.get(g["trail_id"]))
            if not r["paths"]:
                continue
            stats["routes"] += 1
            stats["changed"] += bool(r["changed"])
            stats["with_fragments_dropped"] += r["fragments_dropped"] > 0
            stats["reordered_only"] += bool(r["changed"] and r["fragments_dropped"] == 0)
            stats["fragments_dropped"] += r["fragments_dropped"]
            docs.append({"trail_id": g["trail_id"], "source": g.get("source"), "paths": r["paths"],
                         "start": r["start"], "end": r["end"], "length_mi": round(r["length_mi"], 3),
                         "raw_length_mi": round(geo.paths_length_mi(raw), 3),
                         "raw_segments": len(raw), "fragments_dropped": r["fragments_dropped"],
                         "clusters_dropped": r["clusters_dropped"],
                         "dropped_length_mi": round(r["dropped_length_mi"], 3),
                         "ambiguous_cluster": r["ambiguous_cluster"],
                         "changed": r["changed"], "updated_at": now()})
            tid = g["trail_id"]
            upd = {"mapped_length_mi": round(r["length_mi"], 3), "start": r["start"], "end": r["end"],
                   "route_changed": r["changed"], "fragments_dropped": r["fragments_dropped"],
                   "clusters_dropped": r["clusters_dropped"],
                   "dropped_length_mi": round(r["dropped_length_mi"], 3)}
            if r["clusters_dropped"] or r["ambiguous_cluster"] or MERGED_FLAG in (old_flags.get(tid) or []):
                upd["flags"] = _flags_with_merge(old_flags.get(tid), r["ambiguous_cluster"])
            prev = old_len.get(tid)
            if r["clusters_dropped"] and (prev is None or abs(prev - round(r["length_mi"], 3)) > 0.001):
                # the route the elevation profile was sampled on is gone: clear it so the step redoes it
                upd.update({"elevation_gain_ft_computed": None, "elevation_source": None,
                            "profile_points": None, "min_elevation_ft": None, "max_elevation_ft": None,
                            "elevation_stale": True})
                stale.append(tid)
            stats["with_clusters_dropped"] += r["clusters_dropped"] > 0
            stats["ambiguous_clusters"] += bool(r["ambiguous_cluster"])
            updates[tid] = upd
        if docs:
            from pymongo import ReplaceOne
            db[ROUTES].bulk_write([ReplaceOne({"trail_id": d["trail_id"]}, d, upsert=True) for d in docs],
                                  ordered=False)
            save_metrics(db, updates)
            if stale:
                db[PROFILES].delete_many({"trail_id": {"$in": stale}})
                stats["stale_profiles_cleared"] += len(stale)
        if limit is not None and n >= limit:
            break
    logger.info("geometry: %s", stats)
    return stats


def run_lengths(db, limit: Optional[int] = None) -> Dict:
    """Listed length and the primary-length decision for every trail (25% rule)."""
    stats = {"trails": 0, "mapped_primary": 0, "listed_primary": 0, "no_length": 0,
             "mapped_only": 0, "by_source": {}}
    n = 0
    for chunk in batched(db.trails.find({}, {"_id": 0, "trail_id": 1, "source": 1, "length_miles": 1,
                                             "elevation_gain_ft": 1}), 500):
        updates = {}
        for t in chunk:
            if limit is not None and n >= limit:
                break
            n += 1
            updates[t["trail_id"]] = {
                "listed_length_mi": t.get("length_miles") or None,
                "listed_elevation_gain_ft": t.get("elevation_gain_ft") or None,
                "source": t.get("source"),
            }
        save_metrics(db, updates)
        if limit is not None and n >= limit:
            break
    for m in db[METRICS].find({}, {"_id": 0, "source": 1, "length_primary": 1, "listed_length_mi": 1}):
        stats["trails"] += 1
        p = m.get("length_primary")
        src = (m.get("source") or "?").lower()
        b = stats["by_source"].setdefault(src, {"mapped": 0, "listed": 0, "none": 0})
        b[p or "none"] += 1
        stats["mapped_primary"] += p == "mapped"
        stats["listed_primary"] += p == "listed"
        stats["no_length"] += p is None
        stats["mapped_only"] += p == "mapped" and not m.get("listed_length_mi")
    logger.info("lengths: %s", stats)
    return stats
