"""Add deterministic trail_geometry docs to ci_seed.json.

    python -m backend.tests.fixtures.make_ci_geometry

Why: without a cached geometry doc the backend fetches the route live from
ArcGIS/USFS and the elevation profile from Open-Meteo, so CI e2e runs would
depend on third-party availability. Every seed trail that has a trail_locations
entry gets a doc in the same shape as the Mesa Trail doc: a simple wiggly
polyline that starts at the trail's lat/lng and is scaled to the trail's
length_miles (1.0 mi when the trail lists none), plus a gentle 6-point
elevation profile (elevation_source "ci-fixture").

Trails with no trail_locations entry (no coordinates) get no doc. They are all
OSM trails, which have no on-demand source, so the backend answers "not found"
without any network call.

Deterministic (no randomness, no clock) and idempotent: docs already present
(Mesa's, or ones from an earlier run) are kept as they are. To change a doc,
delete it from ci_seed.json and rerun. The file keeps its dump format: indent 1,
sorted keys, ASCII, no trailing newline.
"""

import json
import math
import zlib
from pathlib import Path

_FIXTURE = Path(__file__).with_name("ci_seed.json")
_R_MI = 3959.0  # same radius as geometry_cache.haversine_mi
_POINTS = 8
_PROFILE_POINTS = 6


def _haversine_mi(lat1, lng1, lat2, lng2):
    dlat, dlng = math.radians(lat2 - lat1), math.radians(lng2 - lng1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2
    return _R_MI * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def _path_len(path):
    return sum(_haversine_mi(a[1], a[0], b[1], b[0]) for a, b in zip(path, path[1:]))


def _build_path(trail_id, lat, lng, target_mi):
    """Wiggly polyline from (lat, lng), rescaled so its length is target_mi."""
    h = zlib.crc32(trail_id.encode())
    bearing = math.radians(h % 360)
    wiggle = 0.35 + (h >> 9) % 30 / 100  # radians of sideways swing
    step = 1.0  # unit steps in miles, rescaled below
    pts = [(0.0, 0.0)]  # (east_mi, north_mi)
    for i in range(1, _POINTS):
        b = bearing + wiggle * math.sin(i * 1.3)
        e, n = pts[-1]
        pts.append((e + step * math.sin(b), n + step * math.cos(b)))
    scale = target_mi / sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
    path = []
    for e, n in pts:
        path.append([round(lng + e * scale / (69.0 * math.cos(math.radians(lat))), 4),
                     round(lat + n * scale / 69.0, 4)])
    # Rounding shifts the length slightly; one correction pass keeps it within ~1%.
    factor = target_mi / _path_len(path)
    return [[round(lng + (p[0] - lng) * factor, 4), round(lat + (p[1] - lat) * factor, 4)] for p in path]


def _profile(trail, length_mi, trail_id):
    h = zlib.crc32(trail_id.encode())
    base = trail.get("min_elevation_ft") or (5200 + h % 40 * 100)
    top = trail.get("max_elevation_ft")
    rise = (top - base) if top and top > base else max(60, round(length_mi * 90))
    return [{"distance_mi": round(length_mi * i / (_PROFILE_POINTS - 1), 2),
             "elev_ft": int(round(base + rise * i / (_PROFILE_POINTS - 1)))}
            for i in range(_PROFILE_POINTS)]


def build(data):
    locs = {d["trail_id"]: d for d in data["trail_locations"]}
    have = {d["trail_id"] for d in data["trail_geometry"]}
    added = []
    for trail in data["trails"]:
        tid = trail["trail_id"]
        loc = locs.get(tid)
        if tid in have or not loc:
            continue
        target = trail.get("length_miles") or 1.0
        path = _build_path(tid, loc["lat"], loc["lng"], target)
        length = round(_path_len(path), 2)
        added.append({
            "trail_id": tid,
            "source": (trail.get("source") or "").lower(),
            "name": trail.get("name") or "",
            "paths": [path],
            "length_mi": length,
            "found": True,
            "origin": "load",
            "trailheads": [],
            "elevation_profile": _profile(trail, length, tid),
            "elevation_complete": True,
            "elevation_source": "ci-fixture",
        })
    data["trail_geometry"].extend(added)
    data["trail_geometry"].sort(key=lambda d: d["trail_id"])
    return added


def main():
    data = json.loads(_FIXTURE.read_text())
    added = build(data)
    _FIXTURE.write_text(json.dumps(data, indent=1, sort_keys=True, ensure_ascii=True))
    print(f"Added {len(added)} trail_geometry docs; total {len(data['trail_geometry'])}")


if __name__ == "__main__":
    main()
