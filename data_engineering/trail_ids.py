"""
Stable trail ids and per-trail record helpers shared by all source connectors.

trail_id formats
    cotrex:<feature_id>
    osm:<way id>            (relations: osm:r<id>)
    usfs:<TRAIL_NO>         one distinct TRAIL_NO on the merged trail and no
                            other USFS trail (different name) uses it
    usfs:<TRAIL_NO>-<slug>  otherwise
    usfs:n-<slug>           no TRAIL_NO
    nps:<FEATUREID>         one non-empty FEATUREID, unique among NPS trails
    nps:n-<slug>            otherwise

Ids must be unique across the whole dataset. `resolve_duplicates` makes a list
of ids unique deterministically (-2, -3, ... in input order). It is needed for
NPS/USFS slug ids when two trails share a name after slugging (e.g. "A Trail"
and "A-Trail"); OSM (distinct osm_ids) and COTREX (unique feature_id) do not
need it, but running it over the final combined list is a cheap safety net.

Per-trail record (what every connector's record function returns)
    {trail_id, source, name, source_ids, centroid: (lat, lng) | None,
     paths: [[[lng, lat], ...], ...] (5 decimals), length_mi}
The centroid is the point halfway along the trail's own paths (by length,
paths taken in order), so it always lies on the trail. It is not the mean of
vertices, which drifts off winding trails.
"""

import math
import re
import unicodedata
from collections import Counter
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

PATH_DECIMALS = 5


def slug(text: str) -> str:
    """Lowercase ASCII; runs of non-alphanumerics become one '-'; stripped."""
    ascii_text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")


def _clean(value) -> str:
    return "" if value is None else str(value).strip()


def cotrex_trail_id(feature_id) -> str:
    return f"cotrex:{_clean(feature_id)}"


def osm_trail_id(osm_id, element_type: str = "way") -> str:
    prefix = "r" if element_type == "relation" else ""
    return f"osm:{prefix}{_clean(osm_id)}"


def usfs_trail_ids(trails: Dict[str, Iterable]) -> Dict[str, str]:
    """{merged trail name: set of TRAIL_NO values} -> {name: trail_id}."""
    nos = {name: sorted({_clean(n) for n in vals if _clean(n)}) for name, vals in trails.items()}
    usage = Counter(n for vals in nos.values() for n in vals)
    out = {}
    for name, vals in nos.items():
        if not vals:
            out[name] = f"usfs:n-{slug(name)}"
        elif len(vals) == 1 and usage[vals[0]] == 1:
            out[name] = f"usfs:{vals[0]}"
        elif len(vals) == 1:
            out[name] = f"usfs:{vals[0]}-{slug(name)}"
        else:  # several TRAIL_NOs on one merged trail: ambiguous, use the name
            out[name] = f"usfs:{vals[0]}-{slug(name)}"
    return out


def nps_trail_ids(trails: Dict[str, Iterable]) -> Dict[str, str]:
    """{merged trail name: iterable of FEATUREID values} -> {name: trail_id}."""
    ids = {name: sorted({_clean(f) for f in vals if _clean(f)}) for name, vals in trails.items()}
    usage = Counter(f for vals in ids.values() for f in vals)
    out = {}
    for name, vals in ids.items():
        if len(vals) == 1 and usage[vals[0]] == 1:
            out[name] = f"nps:{vals[0]}"
        else:
            out[name] = f"nps:n-{slug(name)}"
    return out


def resolve_duplicates(ids: Sequence[str]) -> List[str]:
    """Return ids made unique in input order: second 'x' -> 'x-2', third 'x-3'.

    A generated suffix never collides with another id in the list.
    """
    taken = set(ids)
    seen: Dict[str, int] = {}
    first = set()
    out = []
    for i in ids:
        if i not in first:
            first.add(i)
            out.append(i)
            continue
        n = seen.get(i, 1)
        while True:
            n += 1
            cand = f"{i}-{n}"
            if cand not in taken:
                break
        seen[i] = n
        taken.add(cand)
        out.append(cand)
    return out


# --- geometry helpers -------------------------------------------------------

def round_paths(paths: Iterable[Iterable[Sequence[float]]]) -> List[List[List[float]]]:
    """[[ [lng, lat], ...], ...] rounded to 5 decimals; drops empty paths."""
    out = []
    for p in paths or []:
        pts = [[round(pt[0], PATH_DECIMALS), round(pt[1], PATH_DECIMALS)] for pt in p]
        if pts:
            out.append(pts)
    return out


def _hav_mi(a: Sequence[float], b: Sequence[float]) -> float:
    lat1, lat2 = math.radians(a[1]), math.radians(b[1])
    dlat, dlng = lat2 - lat1, math.radians(b[0] - a[0])
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 3959.0 * 2 * math.asin(math.sqrt(h))


def paths_length_mi(paths) -> float:
    return sum(_hav_mi(p[i], p[i + 1]) for p in paths for i in range(len(p) - 1))


def centroid_from_paths(paths) -> Optional[Tuple[float, float]]:
    """(lat, lng) of the point halfway along the paths' total length."""
    pts_paths = [p for p in paths or [] if p]
    if not pts_paths:
        return None
    total = paths_length_mi(pts_paths)
    if total <= 0:  # single point or zero-length: fall back to the first vertex
        pt = pts_paths[0][0]
        return (round(pt[1], 6), round(pt[0], 6))
    target, run = total / 2, 0.0
    for p in pts_paths:
        for i in range(len(p) - 1):
            seg = _hav_mi(p[i], p[i + 1])
            if seg > 0 and run + seg >= target:
                f = (target - run) / seg
                lng = p[i][0] + f * (p[i + 1][0] - p[i][0])
                lat = p[i][1] + f * (p[i + 1][1] - p[i][1])
                return (round(lat, 6), round(lng, 6))
            run += seg
    last = pts_paths[-1][-1]
    return (round(last[1], 6), round(last[0], 6))


def make_record(trail_id: str, source: str, name: str, source_ids: dict,
                paths, length_mi: Optional[float] = None) -> dict:
    """Build the per-trail record. Computes length from paths if not given."""
    paths = round_paths(paths)
    if length_mi is None and paths:
        length_mi = paths_length_mi(paths)
    return {
        "trail_id": trail_id,
        "source": source,
        "name": name,
        "source_ids": source_ids,
        "centroid": centroid_from_paths(paths),
        "paths": paths,
        "length_mi": round(length_mi, 2) if length_mi is not None else None,
    }
