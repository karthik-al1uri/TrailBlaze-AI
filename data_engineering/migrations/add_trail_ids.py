"""
One-off, idempotent migration: stable trail ids, per-trail locations/geometry.

    python -m data_engineering.migrations.add_trail_ids [--skip-fetch] [--sources cotrex,usfs,nps,osm]

Local MongoDB only (MONGO_URI from the environment, default mongodb://127.0.0.1:27017).

Steps: trails.trail_id/source_ids (+ unique index); trail_locations (own_paths
from the trail's own geometry, else name_centroid from trail_centroids only if
that centroid belongs to the same source); trail_geometry keyed by trail_id;
trail_id backfill on reviews, conditions, trail_photos and itineraries.

A source whose fetch fails is reported as pending: its trails keep an existing
trail_id (or get the slug fallback) and same-source fallback locations. Re-run
later to fill it in.
"""

import argparse
import logging
import os
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Dict, List, Tuple

from data_engineering.connectors import (
    cotrex_geometry, nps_rmnp_connector, osm_overpass_connector, usfs_connector,
)
from data_engineering.connectors.mongo_guard import check_mongo_uri
from data_engineering.trail_ids import (
    cotrex_trail_id, nps_trail_ids, osm_trail_id, resolve_duplicates, slug, usfs_trail_ids,
)

logger = logging.getLogger(__name__)

DEFAULT_URI = "mongodb://127.0.0.1:27017"
DEFAULT_DB = "trailblaze"
ALL_SOURCES = ("cotrex", "usfs", "nps", "osm")
MIN_MATCH = 0.9  # USFS/NPS: share of DB trails that must have a fetched record
BACKFILL = (("reviews", "trail_name"), ("conditions", "trail_name"), ("trail_photos", "trail_name"))


def _src(doc) -> str:
    return (doc.get("source") or "cotrex").lower()


def _fetch(sources, trails) -> Tuple[Dict[str, Dict], Dict[str, str]]:
    """Return ({source: {trail_id or (name): record}}, {source: error})."""
    records: Dict[str, Dict] = {}
    errors: Dict[str, str] = {}
    for s in sources:
        try:
            if s == "cotrex":
                triples = [(d.get("name"), d.get("manager"), d.get("feature_id"))
                           for d in trails if _src(d) == "cotrex" and d.get("feature_id")]
                records[s] = cotrex_geometry.fetch_records(triples)
            elif s == "osm":
                ids = [d["osm_id"] for d in trails if _src(d) == "osm" and d.get("osm_id")]
                records[s] = osm_overpass_connector.fetch_records_by_ids(ids)
            else:
                mod = usfs_connector if s == "usfs" else nps_rmnp_connector
                recs = {(r["name"]): r for r in mod.fetch_trail_records()}
                # the USFS/NPS fetchers skip failed batches instead of raising
                have = sum(1 for d in trails if _src(d) == s)
                matched = sum(1 for d in trails if _src(d) == s and d.get("name") in recs)
                if have and matched < MIN_MATCH * have:
                    raise RuntimeError(f"incomplete fetch: {matched} of {have} {s} trails matched")
                records[s] = recs
        except Exception as e:  # SystemExit is not caught on purpose
            errors[s] = f"{type(e).__name__}: {str(e)[:200]}"
            logger.error("Fetch failed for %s: %s", s, errors[s])
    return records, errors


def _assign_ids(trails: List[Dict], records: Dict[str, Dict]):
    """Per trails doc: (trail_id, source_ids, record|None); ids unique."""
    trails = sorted(trails, key=lambda d: (_src(d), d.get("name") or "", str(d["_id"])))
    rows = []
    for d in trails:
        s, name = _src(d), d.get("name") or ""
        rec = None
        if s == "cotrex":
            fid = d.get("feature_id")
            tid = cotrex_trail_id(fid) if fid else f"cotrex:n-{slug(name)}"
            rec = records.get("cotrex", {}).get(tid)
            sids = {"feature_id": str(fid)} if fid else {}
            if d.get("cotrex_fid"):
                sids["cotrex_fid"] = str(d["cotrex_fid"])
        elif s == "osm":
            tid = osm_trail_id(d["osm_id"]) if d.get("osm_id") else f"osm:n-{slug(name)}"
            rec = records.get("osm", {}).get(tid)
            sids = {"osm_id": str(d["osm_id"])} if d.get("osm_id") else {}
        else:
            rec = records.get(s, {}).get(name)
            if rec:
                tid, sids = rec["trail_id"], rec["source_ids"]
            elif d.get("trail_id"):  # keep what an earlier run assigned
                tid, sids = d["trail_id"], d.get("source_ids") or {}
            else:
                fn = usfs_trail_ids if s == "usfs" else nps_trail_ids
                tid, sids = fn({name: []})[name], {}
        if rec and s in ("cotrex", "osm"):
            sids = {**sids, **rec["source_ids"]}
        rows.append([d, tid, sids, rec])
    final = resolve_duplicates([r[1] for r in rows])
    for r, tid in zip(rows, final):
        r[1] = tid
    return rows


def _upsert_changed(coll, existing: Dict[str, Dict], doc: Dict, stamp_field: str, now) -> bool:
    """Upsert by trail_id; refresh the timestamp only when something changed."""
    old = existing.get(doc["trail_id"])
    if old and all(old.get(k) == v for k, v in doc.items()):
        return False
    coll.update_one({"trail_id": doc["trail_id"]},
                    {"$set": {**doc, stamp_field: now}}, upsert=True)
    return True


def run(db, sources=ALL_SOURCES, skip_fetch: bool = False) -> Dict:
    now = datetime.now(timezone.utc)
    sources = [s for s in ALL_SOURCES if s in set(sources)]
    trails = list(db.trails.find({}, {"name": 1, "source": 1, "feature_id": 1, "cotrex_fid": 1,
                                      "osm_id": 1, "manager": 1, "trail_id": 1, "source_ids": 1,
                                      "legacy_trail_ids": 1}))
    report: Dict = {"total_trails": len(trails), "pending": {}}

    # 1. fetch
    records, errors = ({}, {}) if skip_fetch else _fetch(sources, trails)
    for s in sources:
        if skip_fetch:
            report["pending"][s] = "skipped (--skip-fetch)"
        elif s in errors:
            report["pending"][s] = errors[s]

    # 2. trail ids
    rows = _assign_ids(trails, records)
    if "trail_id_1" in db.trails.index_information():
        db.trails.drop_index("trail_id_1")  # ids may be reassigned; recreate below
    ops = []
    from pymongo import UpdateOne
    legacy_added = 0
    for d, tid, sids, _ in rows:
        old_id = d.get("trail_id")
        if old_id != tid or d.get("source_ids") != sids:
            upd = {"$set": {"trail_id": tid, "source_ids": sids}}
            if old_id and old_id != tid:  # keep the previous id as an alias
                upd["$addToSet"] = {"legacy_trail_ids": old_id}
                legacy_added += 1
            ops.append(UpdateOne({"_id": d["_id"]}, upd))
        if tid in (d.get("legacy_trail_ids") or []):  # the current id is never an alias
            ops.append(UpdateOne({"_id": d["_id"]}, {"$pull": {"legacy_trail_ids": tid}}))
    if ops:
        db.trails.bulk_write(ops, ordered=True)
    db.trails.create_index("trail_id", unique=True)
    db.trails.create_index("legacy_trail_ids")
    report["legacy_ids_added"] = legacy_added
    current_ids = {tid for _, tid, _, _ in rows}

    # 3. trail_locations
    cent = {c["name"]: c for c in db.trail_centroids.find({}, {"_id": 0})}
    loc = db.trail_locations
    loc.create_index("trail_id", unique=True)
    existing = {x["trail_id"]: x for x in loc.find({}, {"_id": 0})}
    keep_ids = set()
    for d, tid, _, rec in rows:
        s = _src(d)
        label = d.get("source") or "cotrex"
        name = d.get("name") or ""
        new = None
        if rec and rec.get("centroid"):
            lat, lng = rec["centroid"]
            new = {"lat": lat, "lng": lng, "method": "own_paths"}
        elif (old := existing.get(tid)) and old.get("method") == "own_paths" and s not in records:
            new = {k: old[k] for k in ("lat", "lng", "method")}  # keep, source not refetched
        else:
            c = cent.get(name)
            if c and (c.get("source") or "cotrex").lower() == s and c.get("lat") is not None:
                new = {"lat": c["lat"], "lng": c["lng"], "method": "name_centroid"}
        if new:
            keep_ids.add(tid)
            _upsert_changed(loc, existing, {"trail_id": tid, "source": label, "name": name, **new},
                            "updated_at", now)
    loc.delete_many({"trail_id": {"$nin": list(keep_ids)}})

    # 4. trail_geometry
    geo = db.trail_geometry
    if "query_name_1" in geo.index_information():
        geo.drop_index("query_name_1")
    report["geometry_old_deleted"] = geo.delete_many({"trail_id": {"$exists": False}}).deleted_count
    geo.create_index("trail_id", unique=True)
    gexisting = {x["trail_id"]: x for x in geo.find({"origin": "load"}, {"_id": 0})}
    for d, tid, _, rec in rows:
        if rec and rec.get("paths"):
            _upsert_changed(geo, gexisting, {
                "trail_id": tid, "source": d.get("source") or "cotrex", "name": d.get("name") or "",
                "paths": rec["paths"], "length_mi": rec.get("length_mi"), "origin": "load"},
                "fetched_at", now)
    # drop load-origin geometry whose trail_id no longer exists
    geo.delete_many({"origin": "load", "trail_id": {"$nin": list(current_ids)}})

    # 5. backfill
    by_name = defaultdict(list)
    for d, tid, _, _ in rows:
        by_name[d.get("name") or ""].append(tid)
    bf = {}
    for cname, field in BACKFILL:
        coll = db[cname]
        counts = Counter({"set": 0, "ambiguous": 0, "unmatched": 0})
        for g in coll.aggregate([{"$group": {"_id": f"${field}", "n": {"$sum": 1}}}]):
            ids = by_name.get(g["_id"] or "", [])
            if len(ids) == 1:
                coll.update_many({field: g["_id"]}, {"$set": {"trail_id": ids[0]}})
                counts["set"] += g["n"]
            else:
                coll.update_many({field: g["_id"], "trail_id": {"$exists": True}},
                                 {"$unset": {"trail_id": ""}})  # clear stale id
                counts["ambiguous" if ids else "unmatched"] += g["n"]
        coll.create_index("trail_id")
        bf[cname] = dict(counts)
    counts = Counter({"set": 0, "ambiguous": 0, "unmatched": 0})
    for it in db.itineraries.find({}, {"trails": 1}):
        tl, changed = it.get("trails") or [], False
        for t in tl:
            ids = by_name.get(t.get("name") or "", [])
            if len(ids) == 1:
                counts["set"] += 1
                if t.get("trail_id") != ids[0]:
                    t["trail_id"], changed = ids[0], True
            else:
                counts["ambiguous" if ids else "unmatched"] += 1
                if "trail_id" in t:
                    del t["trail_id"]
                    changed = True
        if changed:
            db.itineraries.update_one({"_id": it["_id"]}, {"$set": {"trails": tl}})
    db.itineraries.create_index("trails.trail_id")
    bf["itineraries.trails"] = dict(counts)
    report["backfill"] = bf

    # 6. report
    label = {}
    per = defaultdict(lambda: {"trails": 0, "with_trail_id": 0, "locations": 0,
                               "own_paths": 0, "name_centroid": 0, "geometry": 0})
    for d, tid, _, _ in rows:
        label[tid] = d.get("source") or "cotrex"
        per[label[tid]]["trails"] += 1
        per[label[tid]]["with_trail_id"] += 1
    for x in loc.find({}, {"_id": 0, "trail_id": 1, "method": 1}):
        p = per[label.get(x["trail_id"], "?")]
        p["locations"] += 1
        p[x["method"]] += 1
    for x in geo.find({"origin": "load"}, {"_id": 0, "trail_id": 1}):
        per[label.get(x["trail_id"], "?")]["geometry"] += 1
    report["per_source"] = {k: dict(v) for k, v in per.items()}
    report["locations_total"] = loc.count_documents({})
    report["unique_trail_ids"] = len(current_ids)
    return report


def format_report(r: Dict) -> str:
    out = ["", "=== Trail id migration report ===",
           f"trails: {r['total_trails']}  unique trail_ids: {r['unique_trail_ids']}"]
    for s, p in sorted(r["per_source"].items()):
        pct = 100 * p["locations"] / p["trails"] if p["trails"] else 0
        out.append(f"{s:7} trails={p['trails']} trail_id={p['with_trail_id']} "
                   f"locations={p['locations']} (own_paths={p['own_paths']}, "
                   f"name_centroid={p['name_centroid']}) coverage={pct:.1f}% geometry={p['geometry']}")
    tot = r["total_trails"] or 1
    out.append(f"TOTAL locations={r['locations_total']} coverage={100 * r['locations_total'] / tot:.1f}%")
    out.append(f"trail ids changed (legacy alias recorded): {r.get('legacy_ids_added', 0)}")
    out.append(f"old trail_geometry docs deleted: {r['geometry_old_deleted']}")
    for k, v in r["backfill"].items():
        out.append(f"backfill {k}: {v}")
    out.append("pending: " + (", ".join(f"{s} ({e})" for s, e in r["pending"].items()) or "none"))
    return "\n".join(out)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--skip-fetch", action="store_true", help="no network; keep/fallback ids")
    ap.add_argument("--sources", default=",".join(ALL_SOURCES))
    ap.add_argument("--db", default=DEFAULT_DB)
    args = ap.parse_args(argv)
    sources = [s.strip().lower() for s in args.sources.split(",") if s.strip()]
    bad = set(sources) - set(ALL_SOURCES)
    if bad:
        raise SystemExit(f"Unknown source(s): {', '.join(sorted(bad))}")
    uri = os.environ.get("MONGO_URI") or DEFAULT_URI
    check_mongo_uri(uri)  # local only, no --allow-remote on purpose
    from pymongo import MongoClient
    client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    client.admin.command("ping")
    print(format_report(run(client[args.db], sources, args.skip_fetch)))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
