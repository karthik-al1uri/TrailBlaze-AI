"""Step `bad_data`: wrong locations, truncated routes, wrong manager fields.

Writes flags and fixes to trail_metrics only; trails and trail_locations stay untouched.

Rules (see also metrics.is_short_geometry):
- outside_colorado: the stored location is outside the Colorado bounding box. If the stored route has
  points inside Colorado, location_fix = centre of those points and no flag is set. Otherwise the
  trail gets the flag and is excluded from the map.
- no_location: the trail has no trail_locations row. location_fix comes from an in-Colorado route when
  there is one, else the flag is set (and the trail is excluded from the map).
- short_geometry: see metrics.is_short_geometry (mapped and listed both under 0.3 mi and a longer
  namesake within 10 mi, or an OSM destination-named fragment).
- manager (USFS only): the trail's `manager` comes from ADMIN_ORG code prefixes that are not reliable.
  The national forest is looked up from the trail's coordinates in the official USFS forest boundary
  polygons (EDW_ForestSystemBoundaries_01, cached); when it differs from the stored label, manager_fix
  is the real forest and the region follows it. If the polygons cannot be fetched, a neighbour vote is
  used (none of the 15 nearest USFS trails has the same manager and the nearest one is more than 40 mi
  away; fix only when 70% of the neighbours agree, else the manager is hidden).
"""

import logging
import math
from collections import Counter, defaultdict
from typing import Dict, List, Optional

from data_engineering.quality import geo, metrics
from data_engineering.quality.store import METRICS, ROUTES, batched, save_metrics

logger = logging.getLogger(__name__)

K_NEIGHBOURS = 15
SUSPECT_MIN_DIST_MI = 40.0
FIX_MIN_SHARE = 0.7
NAMESAKE_MIN_MI = 1.0
NAMESAKE_RADIUS_MI = 10.0


def _norm(name: str) -> str:
    return " ".join((name or "").lower().split())


def usfs_manager_checks(rows: List[Dict], forests: Optional[List[Dict]]) -> Dict[str, Dict]:
    """rows: {trail_id, manager, lat, lng} for USFS trails. Returns trail_id -> {suspect, fix}.

    With forest polygons: the trail is checked against the forest its coordinates fall in; a
    different label gives manager_fix = that forest. Without polygons (offline) the
    neighbour-vote rule is used (see module docstring).
    """
    out: Dict[str, Dict] = {}
    if forests:
        from data_engineering.quality.forests import forest_at
        for r in rows:
            if not r.get("manager") or r.get("lat") is None:
                continue
            real = forest_at(forests, r["lat"], r["lng"])
            if real and real != r["manager"]:
                out[r["trail_id"]] = {"suspect": True, "fix": real, "method": "forest_boundary"}
        return out
    return _neighbour_vote(rows)


def _neighbour_vote(rows: List[Dict]) -> Dict[str, Dict]:
    out: Dict[str, Dict] = {}
    pts = [r for r in rows if r.get("manager") and r.get("lat") is not None]
    for r in pts:
        others = sorted((geo.haversine_mi(r["lat"], r["lng"], o["lat"], o["lng"]), o["manager"])
                        for o in pts if o["trail_id"] != r["trail_id"])
        if not others:
            continue
        near = others[:K_NEIGHBOURS]
        if any(m == r["manager"] for _, m in near):
            continue
        same = [d for d, m in others if m == r["manager"]]
        if same and same[0] <= SUSPECT_MIN_DIST_MI:
            continue
        top, cnt = Counter(m for _, m in near).most_common(1)[0]
        out[r["trail_id"]] = {"suspect": True,
                              "fix": top if cnt / len(near) >= FIX_MIN_SHARE else None,
                              "method": "neighbour_vote"}
    return out


def run_bad_data(db, limit: Optional[int] = None, client=None) -> Dict:
    trails = {t["trail_id"]: t for t in db.trails.find(
        {}, {"_id": 0, "trail_id": 1, "name": 1, "source": 1, "manager": 1, "length_miles": 1})}
    locs = {l["trail_id"]: l for l in db.trail_locations.find({}, {"_id": 0})}
    routes = {r["trail_id"]: r for r in db[ROUTES].find({}, {"_id": 0, "trail_id": 1, "paths": 1,
                                                             "length_mi": 1, "ambiguous_cluster": 1})}
    ids = sorted(trails)
    if limit is not None:
        ids = ids[:limit]
    stats = Counter()

    # namesake index: normalized name -> [(lat, lng, mapped_len)]
    by_name = defaultdict(list)
    for tid, t in trails.items():
        loc, r = locs.get(tid), routes.get(tid)
        if loc and r:
            by_name[_norm(t["name"])].append((tid, loc["lat"], loc["lng"], r["length_mi"]))

    usfs_rows = [{"trail_id": tid, "manager": trails[tid].get("manager"),
                  "lat": locs[tid]["lat"], "lng": locs[tid]["lng"]}
                 for tid in trails if (trails[tid].get("source") or "").upper() == "USFS" and tid in locs]
    forests = None
    if client is not None:
        try:
            from data_engineering.quality.forests import fetch_forests
            forests = fetch_forests(client) or None
        except Exception as exc:  # offline or API down: fall back to the neighbour vote
            logger.warning("forest boundaries unavailable (%s); using neighbour vote", type(exc).__name__)
    manager_checks = usfs_manager_checks(usfs_rows, forests)

    for chunk in batched(ids, 500):
        updates = {}
        for tid in chunk:
            t, loc, r = trails[tid], locs.get(tid), routes.get(tid)
            flags: List[str] = []
            fields: Dict = {"location_fix": None, "manager_fix": None, "suspect_manager": False}
            in_co_pts = []
            if r:
                in_co_pts = [p for path in r["paths"] for p in path if metrics.in_colorado(p[1], p[0])]
            if loc is None:
                if in_co_pts:
                    mid = in_co_pts[len(in_co_pts) // 2]
                    fields["location_fix"] = {"lat": mid[1], "lng": mid[0], "method": "route_midpoint"}
                    stats["no_location_fixed_from_route"] += 1
                else:
                    flags.append("no_location")
                    stats["no_location_flagged"] += 1
            elif not metrics.in_colorado(loc["lat"], loc["lng"]):
                if in_co_pts:
                    mid = in_co_pts[len(in_co_pts) // 2]
                    fields["location_fix"] = {"lat": mid[1], "lng": mid[0], "method": "route_midpoint"}
                    stats["outside_co_fixed_from_route"] += 1
                else:
                    flags.append("outside_colorado")
                    stats[f"outside_co_flagged_{(t.get('source') or '?').lower()}"] += 1

            mapped = r["length_mi"] if r else None
            namesake = False
            if mapped is not None and loc and mapped < metrics.SHORT_MI:
                namesake = any(o != tid and ln >= NAMESAKE_MIN_MI
                               and geo.haversine_mi(loc["lat"], loc["lng"], la, lo) <= NAMESAKE_RADIUS_MI
                               for o, la, lo, ln in by_name.get(_norm(t["name"]), []))
            why = metrics.is_short_geometry(source=t.get("source"), name=t["name"], mapped_mi=mapped,
                                            listed_mi=t.get("length_miles") or None,
                                            longer_namesake_nearby=namesake)
            if why:
                flags.append("short_geometry")
                fields["short_geometry_rule"] = why
                stats[f"short_geometry_{why}"] += 1
            else:
                fields["short_geometry_rule"] = None

            mc = manager_checks.get(tid)
            if mc:
                fields["suspect_manager"] = True
                fields["manager_fix"] = mc["fix"]
                fields["manager_fix_method"] = mc.get("method")
                stats["suspect_manager_fixed" if mc["fix"] else "suspect_manager_hidden"] += 1
            if r and r.get("ambiguous_cluster"):   # set by the geometry step, kept across reruns
                flags.append("merged_same_name")
                stats["merged_same_name"] += 1
            fields["flags"] = flags
            stats["trails"] += 1
            updates[tid] = fields
        save_metrics(db, updates)
    logger.info("bad_data: %s", dict(stats))
    return dict(stats)
