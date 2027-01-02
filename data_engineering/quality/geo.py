"""Pure geometry helpers: lengths, stitching, fragment removal, resampling.

Coordinates are [lng, lat] lists (GeoJSON order), distances in miles unless named `_m`.
"""

import math
from typing import Dict, List, Optional, Tuple

Path = List[List[float]]

EARTH_MI = 3959.0
MI_TO_M = 1609.344

# Fragment rule: a segment shorter than FRAGMENT_MAX_MI whose nearest point is more than
# FRAGMENT_MIN_DIST_MI from the main line is a stray dash and is dropped.
FRAGMENT_MAX_MI = 0.1
FRAGMENT_MIN_DIST_MI = 0.5
# Segments whose ends are within this gap of the main chain count as part of the main line.
CONNECT_GAP_MI = 0.1
# A segment joins the start-to-end chain only when its nearer end is within this gap of a chain end.
LINK_GAP_MI = 0.25
# Same-named trails merged by name: clusters of segments further apart than this are different trails.
FAR_CLUSTER_GAP_MI = 1.0
# The cluster at the trail's own location is decisive when it is this close to it and the runner-up
# is at least ANCHOR_MARGIN_MI further away.
ANCHOR_NEAR_MI = 1.0
ANCHOR_MARGIN_MI = 1.0
# A cluster chosen by listed length is trusted (not flagged) when within this share of it.
LISTED_MATCH_SHARE = 0.25


def haversine_mi(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (math.sin(dlat / 2) ** 2
         + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlng / 2) ** 2)
    return EARTH_MI * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def pt_dist_mi(a: List[float], b: List[float]) -> float:
    return haversine_mi(a[1], a[0], b[1], b[0])


def path_length_mi(path: Path) -> float:
    return sum(pt_dist_mi(a, b) for a, b in zip(path, path[1:]))


def paths_length_mi(paths: List[Path]) -> float:
    """Sum of segment lengths; gaps between segments are not counted."""
    return sum(path_length_mi(p) for p in paths)


def clean_input(paths) -> List[Path]:
    """Float [lng, lat] points, segments with at least 2 points, consecutive duplicates removed."""
    out: List[Path] = []
    for p in paths or []:
        pts: Path = []
        for c in p or []:
            if len(c) < 2:
                continue
            pt = [float(c[0]), float(c[1])]
            if not pts or pt != pts[-1]:
                pts.append(pt)
        if len(pts) >= 2:
            out.append(pts)
    return out


def _local_xy(pt: List[float], lat0: float) -> Tuple[float, float]:
    """Equirectangular miles around lat0 (fine for distances of a few miles)."""
    x = math.radians(pt[0]) * math.cos(math.radians(lat0)) * EARTH_MI
    y = math.radians(pt[1]) * EARTH_MI
    return x, y


def point_to_path_mi(pt: List[float], path: Path) -> float:
    """Shortest distance from pt to the polyline, in miles."""
    lat0 = pt[1]
    px, py = _local_xy(pt, lat0)
    best = float("inf")
    prev = _local_xy(path[0], lat0)
    if len(path) == 1:
        return math.hypot(px - prev[0], py - prev[1])
    for c in path[1:]:
        cur = _local_xy(c, lat0)
        dx, dy = cur[0] - prev[0], cur[1] - prev[1]
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - prev[0]) * dx + (py - prev[1]) * dy) / seg2))
        d = math.hypot(px - (prev[0] + t * dx), py - (prev[1] + t * dy))
        if d < best:
            best = d
        prev = cur
    return best


def _bbox(path: Path):
    xs = [p[0] for p in path]
    ys = [p[1] for p in path]
    return min(xs), min(ys), max(xs), max(ys)


def _bbox_gap_mi(a, b) -> float:
    """Lower bound of the distance between two bounding boxes, in miles (0 when they overlap)."""
    dx = max(a[0] - b[2], b[0] - a[2], 0.0)
    dy = max(a[1] - b[3], b[1] - a[3], 0.0)
    lat = (a[1] + a[3]) / 2
    return math.hypot(dx * math.cos(math.radians(lat)), dy) * math.pi / 180 * EARTH_MI


def _thin(path: Path, n: int = 40) -> Path:
    if len(path) <= n:
        return path
    step = (len(path) - 1) / (n - 1)
    return [path[round(i * step)] for i in range(n)]


def path_to_path_mi(a: Path, b: Path) -> float:
    """Approximate distance between two polylines: up to 40 vertices of each against the other.

    Exact for ends and short paths; for long paths the vertex thinning can overstate the distance
    by up to half the thinned vertex spacing, which is fine for the 0.1 and 0.5 mile thresholds.
    """
    best = min(point_to_path_mi(p, b) for p in _thin(a))
    return min(best, min(point_to_path_mi(p, a) for p in _thin(b)))


def _end_gap(chain_end: List[float], seg: Path) -> Tuple[float, bool]:
    """(gap, reverse) for attaching seg after chain_end."""
    d_start = pt_dist_mi(chain_end, seg[0])
    d_end = pt_dist_mi(chain_end, seg[-1])
    return (d_start, False) if d_start <= d_end else (d_end, True)


def stitch(paths: List[Path]) -> List[Path]:
    """Chain every segment (nearest end first, whatever the gap). See stitch_chain."""
    chain, rest = stitch_chain(paths, max_gap_mi=None)
    return chain + rest


def stitch_chain(paths: List[Path], max_gap_mi: Optional[float] = LINK_GAP_MI) -> Tuple[List[Path], List[Path]]:
    """Order segments into one chain and orient each in the walking direction.

    Returns (chain, rest): `rest` are segments that never came within max_gap_mi of either end of the
    chain (side pieces touching the line mid-way); they are left in input order, unoriented.

    Start from the longest segment, then repeatedly attach the unused segment whose nearer
    end is closest to either end of the chain (reversing it when needed; prepending when the
    head is the closer end). Returns segments in chain order; no points are changed except
    that reversed segments are reversed.
    """
    segs = [list(p) for p in paths]
    if len(segs) <= 1:
        return segs, []
    start = max(range(len(segs)), key=lambda i: path_length_mi(segs[i]))
    chain = [segs[start]]
    left = [s for i, s in enumerate(segs) if i != start]
    while left:
        head, tail = chain[0][0], chain[-1][-1]
        best = None  # (gap, idx, at_tail, reverse)
        for i, s in enumerate(left):
            g, rev = _end_gap(tail, s)
            if best is None or g < best[0]:
                best = (g, i, True, rev)
            # prepend: the segment's end should meet head (reverse if its start is nearer to head)
            d_end = pt_dist_mi(s[-1], head)
            d_start = pt_dist_mi(s[0], head)
            g2, rev2 = (d_end, False) if d_end <= d_start else (d_start, True)
            if g2 < best[0]:
                best = (g2, i, False, rev2)
        gap, i, at_tail, rev = best
        if max_gap_mi is not None and gap > max_gap_mi:
            break
        seg = left.pop(i)
        if rev:
            seg = seg[::-1]
        if at_tail:
            chain.append(seg)
        else:
            chain.insert(0, seg)
    return chain, left


def main_line(paths: List[Path]) -> List[int]:
    """Indexes of the segments connected (end gaps <= CONNECT_GAP_MI, transitively) to the longest one."""
    if not paths:
        return []
    start = max(range(len(paths)), key=lambda i: path_length_mi(paths[i]))
    members = {start}
    boxes = [_bbox(p) for p in paths]
    changed = True
    while changed:
        changed = False
        for i, s in enumerate(paths):
            if i in members:
                continue
            for j in members:
                o = paths[j]
                if _bbox_gap_mi(boxes[i], boxes[j]) > CONNECT_GAP_MI:
                    continue
                ends = [(s[0], o[0]), (s[0], o[-1]), (s[-1], o[0]), (s[-1], o[-1])]
                if min(pt_dist_mi(a, b) for a, b in ends) <= CONNECT_GAP_MI \
                        or path_to_path_mi(s, o) <= CONNECT_GAP_MI:
                    members.add(i)
                    changed = True
                    break
    return sorted(members)


def far_groups(segs: List[Path], gap_mi: float = FAR_CLUSTER_GAP_MI) -> List[List[int]]:
    """Indexes of segments grouped into clusters: segments closer than gap_mi (transitively) share a group.

    Gaps below CONNECT_GAP_MI are always inside one group, since gap_mi is larger. Groups are sorted
    by their first segment index.
    """
    n = len(segs)
    boxes = [_bbox(p) for p in segs]
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i in range(n):
        for j in range(i + 1, n):
            if find(i) == find(j) or _bbox_gap_mi(boxes[i], boxes[j]) > gap_mi:
                continue
            if path_to_path_mi(segs[i], segs[j]) <= gap_mi:
                parent[find(j)] = find(i)
    groups: Dict[int, List[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    return sorted(groups.values(), key=lambda g: g[0])


def choose_cluster(segs: List[Path], groups: List[List[int]], anchor: Optional[Tuple[float, float]],
                   listed_mi: Optional[float]) -> Tuple[int, bool]:
    """(index of the group to keep, ambiguous). anchor is (lat, lng) of the trail's own location.

    1. The group nearest the anchor, when it is within ANCHOR_NEAR_MI and the runner-up is at least
       ANCHOR_MARGIN_MI further away.
    2. Else the group whose length is closest to the listed length (ambiguous unless within
       LISTED_MATCH_SHARE of it).
    3. Else the longest group (ambiguous).
    """
    lens = [sum(path_length_mi(segs[i]) for i in g) for g in groups]
    if anchor is not None:
        pt = [anchor[1], anchor[0]]
        ds = [min(point_to_path_mi(pt, segs[i]) for i in g) for g in groups]
        order = sorted(range(len(groups)), key=lambda k: ds[k])
        if ds[order[0]] <= ANCHOR_NEAR_MI and ds[order[1]] - ds[order[0]] >= ANCHOR_MARGIN_MI:
            return order[0], False
    if isinstance(listed_mi, (int, float)) and listed_mi > 0:
        k = min(range(len(groups)), key=lambda i: abs(lens[i] - listed_mi))
        return k, abs(lens[k] - listed_mi) / listed_mi > LISTED_MATCH_SHARE
    return max(range(len(groups)), key=lambda i: lens[i]), True


def clean_route(raw_paths, anchor: Optional[Tuple[float, float]] = None,
                listed_mi: Optional[float] = None) -> Dict:
    """Stitch and de-fragment a trail's segments.

    Returns {paths, start, end, length_mi, fragments_dropped, changed, clusters_dropped,
    dropped_length_mi, ambiguous_cluster}. `changed` is True when the order or orientation of any
    segment differs from the input or a fragment or cluster was dropped.
    Start/end are {lat, lng} of the first point of the first segment and the last point of the last.

    Routes matched by name can hold several different trails. When the segments form 2+ clusters more
    than FAR_CLUSTER_GAP_MI apart, only one is kept: the one at `anchor` (lat, lng), else the one
    closest to `listed_mi` (see choose_cluster). The others are counted in clusters_dropped. Nothing is
    dropped when the whole route is within LISTED_MATCH_SHARE of `listed_mi` (a long trail with gaps).
    """
    orig = clean_input(raw_paths)
    segs = orig
    if not segs:
        return {"paths": [], "start": None, "end": None, "length_mi": 0.0,
                "fragments_dropped": 0, "changed": False, "clusters_dropped": 0,
                "dropped_length_mi": 0.0, "ambiguous_cluster": False}
    main = set(main_line(segs))
    keep_main, extras, dropped = [], [], 0
    for i, s in enumerate(segs):
        if i in main:
            keep_main.append(s)
        elif path_length_mi(s) < FRAGMENT_MAX_MI and \
                min(path_to_path_mi(s, segs[j]) for j in main) > FRAGMENT_MIN_DIST_MI:
            dropped += 1
        else:
            extras.append(s)
    clusters_dropped, dropped_len, ambiguous = 0, 0.0, False
    kept = [s for i, s in enumerate(segs) if i in main or any(s is e for e in extras)]
    if len(kept) > 1:
        groups = far_groups(kept)
        whole = paths_length_mi(kept)
        whole_fits = isinstance(listed_mi, (int, float)) and listed_mi > 0 \
            and abs(whole - listed_mi) / listed_mi <= LISTED_MATCH_SHARE
        if len(groups) > 1 and not whole_fits:   # a long trail with gaps in the data is one trail
            k, ambiguous = choose_cluster(kept, groups, anchor, listed_mi)
            chosen = set(groups[k])
            clusters_dropped = len(groups) - 1
            dropped_len = sum(path_length_mi(kept[i]) for i in range(len(kept)) if i not in chosen)
            kept = [kept[i] for i in sorted(chosen)]
            main = set(main_line(kept))
            keep_main = [s for i, s in enumerate(kept) if i in main]
            extras = [s for i, s in enumerate(kept) if i not in main]
    ordered, side = stitch_chain(keep_main)
    first, last = ordered[0][0], ordered[-1][-1]  # real ends come from the end-to-end chain
    left = side + list(extras)
    while left:  # side pieces and detached real pieces follow the chain, nearest first
        tail = ordered[-1][-1]
        i = min(range(len(left)), key=lambda k: _end_gap(tail, left[k])[0])
        seg = left.pop(i)
        ordered.append(seg[::-1] if _end_gap(tail, seg)[1] else seg)
    changed = dropped > 0 or clusters_dropped > 0 or ordered != orig
    return {
        "paths": ordered,
        "start": {"lat": first[1], "lng": first[0]},
        "end": {"lat": last[1], "lng": last[0]},
        "length_mi": paths_length_mi(ordered),
        "fragments_dropped": dropped,
        "changed": changed,
        "clusters_dropped": clusters_dropped,
        "dropped_length_mi": dropped_len,
        "ambiguous_cluster": ambiguous,
    }


def resample(paths: List[Path], step_m: float = 100.0, min_points: int = 50,
             max_points: int = 250) -> List[Dict]:
    """Points along the stitched route at about step_m, with distance_mi from the route start.

    Segments are walked in order; the gap between two segments is not counted. Always includes
    the first and last point of the route. Count is clamped to [min_points, max_points].
    """
    total = paths_length_mi(paths)
    if total <= 0:
        return []
    n = int(round(total * MI_TO_M / step_m)) + 1
    n = max(min_points, min(max_points, n))
    targets = [total * i / (n - 1) for i in range(n)]
    out: List[Dict] = []
    ti = 0
    base = 0.0
    for seg in paths:
        seg_len = path_length_mi(seg)
        cum = 0.0
        for a, b in zip(seg, seg[1:]):
            d = pt_dist_mi(a, b)
            while ti < n and targets[ti] <= base + cum + d + 1e-12:
                f = 0.0 if d == 0 else max(0.0, min(1.0, (targets[ti] - base - cum) / d))
                out.append({"distance_mi": targets[ti],
                            "lat": a[1] + f * (b[1] - a[1]), "lng": a[0] + f * (b[0] - a[0])})
                ti += 1
            cum += d
        base += seg_len
    while len(out) < n:  # float slack at the very end
        last = paths[-1][-1]
        out.append({"distance_mi": total, "lat": last[1], "lng": last[0]})
    return out[:n]
