"""Pure rules: primary length, time, smoothed elevation gain, low-confidence flags.

The same constants/rules are re-read by the backend only through the stored `trail_metrics`
documents; nothing here runs at request time.
"""

import math
import re
from typing import Dict, List, Optional

M_TO_FT = 3.28084
MI_TO_KM = 1.60934

LENGTH_DIFF_RULE = 0.25      # mapped is primary when it differs from listed by more than 25%
GAIN_NOISE_M = 3.0           # climbs smaller than this (after smoothing) are noise
SHORT_MI = 0.3               # "short_geometry" candidates are below this mapped length

COLORADO_BOUNDS = (36.99, 41.01, -109.06, -102.04)   # lat_min, lat_max, lng_min, lng_max

_MINOR_NAME = re.compile(
    r"spur|connector|cut[- ]?off|access|link|extension|\btie\b|alternate|\balt\b|overlook|outlook|"
    r"picnic|ditch|bypass|road|drive|parking|trailhead|junction|campground|nature|interpretive|"
    r"boardwalk|sidewalk|crossing|bridge|stairs|steps|cross[- ]?over|ramp|\bto\b", re.I)
_DESTINATION_NAME = re.compile(
    r"\b(trail|loop|path|route|hike|pass|peak|lake|falls|canyon|ridge|summit)\s*$", re.I)


def in_colorado(lat: float, lng: float) -> bool:
    a, b, c, d = COLORADO_BOUNDS
    return a <= lat <= b and c <= lng <= d


def naismith_minutes(miles: Optional[float], gain_ft: Optional[float]) -> Optional[int]:
    """5 km/h plus 1 hour per 600 m of ascent (same rule as the frontend). None without a distance."""
    if not isinstance(miles, (int, float)) or not math.isfinite(miles) or miles <= 0:
        return None
    gain_m = max(0.0, float(gain_ft or 0)) * 0.3048
    hours = miles * MI_TO_KM / 5.0 + gain_m / 600.0
    return max(1, int(round(hours * 60)))


def choose_length(listed: Optional[float], mapped: Optional[float]) -> Dict:
    """25% rule. Returns {length_primary: "mapped"|"listed"|None, length_mi}.

    mapped wins when there is no listed length, or the two differ by more than 25% of the
    listed one; otherwise the listed (agency) number is kept, since it is the rounded value users know.
    """
    has_l = isinstance(listed, (int, float)) and listed > 0
    has_m = isinstance(mapped, (int, float)) and mapped > 0
    if has_m and (not has_l or abs(mapped - listed) / listed > LENGTH_DIFF_RULE):
        return {"length_primary": "mapped", "length_mi": round(float(mapped), 2)}
    if has_l:
        return {"length_primary": "listed", "length_mi": round(float(listed), 2)}
    return {"length_primary": None, "length_mi": None}


def smoothed_gain_ft(elevations_m: List[Optional[float]], noise_m: float = GAIN_NOISE_M) -> Optional[float]:
    """Total ascent in feet from a series of elevations in metres.

    3-point moving average, then a hysteresis filter: a climb only counts once the series has
    risen more than `noise_m` above its last base (the lowest point since the last counted climb). None when fewer than 2 usable values.
    """
    vals = [e for e in elevations_m if e is not None and not (isinstance(e, float) and math.isnan(e))]
    if len(vals) < 2:
        return None
    sm = []
    for i in range(len(vals)):
        w = vals[max(0, i - 1): i + 2]
        sm.append(sum(w) / len(w))
    gain, base = 0.0, sm[0]
    for v in sm[1:]:
        if v - base > noise_m:   # climbed past the noise floor: count it and move the base up
            gain += v - base
            base = v
        elif v < base:           # went lower: the base follows down
            base = v
    return round(gain * M_TO_FT, 0)


def is_short_geometry(*, source: str, name: str, mapped_mi: Optional[float],
                      listed_mi: Optional[float], longer_namesake_nearby: bool) -> Optional[str]:
    """Reason string when the stored route is much shorter than the real trail, else None.

    Conservative rules (both need mapped < 0.3 mi AND listed < 0.3 mi or missing):
      namesake: another trail with the same name, 1.0 mi or longer, within 10 mi;
      osm_fragment: an OSM trail whose name is a destination trail ("... Trail", "... Loop",
        "... Pass" ...) without a minor-connector word (spur, connector, access, ...). OSM stores
        one way per record, so a one-way "Barr Trail" of 0.01 mi is a piece of a longer trail.
    COTREX and USFS records are whole agency segments, so a short one is believed unless
    a longer namesake exists.
    """
    if mapped_mi is None or mapped_mi >= SHORT_MI:
        return None
    if isinstance(listed_mi, (int, float)) and listed_mi >= SHORT_MI:
        return None
    if longer_namesake_nearby:
        return "namesake"
    if (source or "").upper() == "OSM" and _DESTINATION_NAME.search(name or "") \
            and not _MINOR_NAME.search(name or ""):
        return "osm_fragment"
    return None


def compose(m: Dict) -> Dict:
    """Derived fields from the base fields of a trail_metrics doc (idempotent, pure).

    Reads: listed_length_mi, mapped_length_mi, elevation_gain_ft_computed,
    listed_elevation_gain_ft, flags (list), manager_fix, suspect_manager.
    Returns: length_primary, length_mi, elevation_gain_ft, elevation_gain_source, est_time_min,
    low_confidence, low_confidence_reasons, hidden_fields, exclude_from_map.
    """
    flags = list(m.get("flags") or [])
    reasons = list(flags)
    if m.get("suspect_manager") and not m.get("manager_fix"):
        reasons.append("suspect_manager")
    hidden: List[str] = []
    if "short_geometry" in flags:
        hidden += ["length", "elevation", "time"]
    if m.get("suspect_manager") and not m.get("manager_fix"):
        hidden.append("manager")

    ch = choose_length(m.get("listed_length_mi"), m.get("mapped_length_mi"))
    gain, gain_src = m.get("elevation_gain_ft_computed"), "computed"
    if gain is None:
        gain, gain_src = m.get("listed_elevation_gain_ft"), "listed"
        if not gain:
            gain, gain_src = None, None
    out = {
        "length_primary": ch["length_primary"],
        "length_mi": ch["length_mi"],
        "elevation_gain_ft": gain,
        "elevation_gain_source": gain_src,
        "est_time_min": naismith_minutes(ch["length_mi"], gain),
        "low_confidence": bool(reasons),
        "low_confidence_reasons": reasons,
        "hidden_fields": hidden,
        "exclude_from_map": "outside_colorado" in flags or "no_location" in flags,
    }
    if "length" in hidden:
        out["est_time_min"] = None
    return out
