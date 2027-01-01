"""Merge the Stage 4.5a data-quality collections into API responses.

`trail_metrics` (one light doc per trail), `trail_profiles` (elevation scrub points),
`trail_routes` (stitched routes) and `trail_photos_v2` are written by
`python -m data_engineering.quality.run`; this module only reads them. Nothing here calls an
external service, and a trail without a metrics doc is returned exactly as before.
"""

import math
from typing import Dict, Iterable, List, Optional

QUALITY_FIELDS = (
    "length_source", "listed_length_miles", "mapped_length_miles", "elevation_gain_source",
    "est_time_min", "low_confidence", "low_confidence_reasons", "hidden_fields", "exclude_from_map",
)

# /featured omits these sources when they hold the default value (absent means default).
DEFAULT_LENGTH_SOURCE = "listed"
DEFAULT_ELEVATION_SOURCE = "computed"

REGION_FOR_FIX = None  # resolved lazily (ai package import is heavy)


def naismith_minutes(miles: Optional[float], gain_ft: Optional[float]) -> Optional[int]:
    """5 km/h plus 1 hour per 600 m of ascent (the frontend rule)."""
    if not isinstance(miles, (int, float)) or not math.isfinite(miles) or miles <= 0:
        return None
    hours = miles * 1.60934 / 5.0 + max(0.0, float(gain_ft or 0)) * 0.3048 / 600.0
    return max(1, int(round(hours * 60)))


async def metrics_by_id(db, ids: Optional[Iterable[str]] = None) -> Dict[str, dict]:
    """trail_metrics docs keyed by trail_id (all of them when ids is None)."""
    q = {} if ids is None else {"trail_id": {"$in": [i for i in ids if i]}}
    if ids is not None and not q["trail_id"]["$in"]:
        return {}
    docs = await db.trail_metrics.find(q, {"_id": 0}).to_list(length=None)
    return {d["trail_id"]: d for d in docs}


async def review_stats(db, ids: Optional[Iterable[str]] = None) -> Dict[str, dict]:
    """{trail_id: {avg_rating, review_count}} from reviews that count (same filter as the review summary)."""
    from backend.app.routes.reviews import public_filter  # late: routes import this module
    match = dict(public_filter())
    if ids is not None:
        ids = [i for i in ids if i]
        if not ids:
            return {}
        match["trail_id"] = {"$in": ids}
    else:
        match["trail_id"] = {"$ne": None}
    match["rating"] = {"$gte": 1}
    rows = await db.reviews.aggregate([
        {"$match": match},
        {"$group": {"_id": "$trail_id", "n": {"$sum": 1}, "avg": {"$avg": "$rating"}}},
    ]).to_list(length=None)
    return {r["_id"]: {"avg_rating": round(r["avg"], 1), "review_count": r["n"]} for r in rows}


def region_for_manager(manager: Optional[str]) -> Optional[str]:
    try:
        from ai.services.geography import get_region_for_manager
        r = get_region_for_manager(manager or "")
        return r[0] if r else None
    except Exception:
        return None


def apply_quality(trail: dict, m: Optional[dict]) -> dict:
    """Add the quality fields (contract section 1) to a trail dict, in place, and return it.

    Without a metrics doc the listed values stay and the flags are neutral.
    """
    listed = trail.get("length_miles") or None
    out = {
        "length_source": "listed" if listed else None,
        "listed_length_miles": listed,
        "mapped_length_miles": None,
        "elevation_gain_source": "listed" if trail.get("elevation_gain_ft") else None,
        "est_time_min": None,
        "low_confidence": False,
        "low_confidence_reasons": [],
        "hidden_fields": [],
        "exclude_from_map": False,
    }
    if m:
        hidden = list(m.get("hidden_fields") or [])
        mapped = m.get("mapped_length_mi")
        out.update(
            listed_length_miles=m.get("listed_length_mi") or listed,
            mapped_length_miles=round(mapped, 2) if mapped else None,
            low_confidence=bool(m.get("low_confidence")),
            low_confidence_reasons=list(m.get("low_confidence_reasons") or []),
            hidden_fields=hidden,
            exclude_from_map=bool(m.get("exclude_from_map")),
        )
        if "length" in hidden:
            trail["length_miles"], out["length_source"] = None, None
        elif m.get("length_mi"):
            trail["length_miles"] = m["length_mi"]
            out["length_source"] = m.get("length_primary")
        if "elevation" in hidden:
            trail["elevation_gain_ft"], out["elevation_gain_source"] = None, None
        elif m.get("elevation_gain_ft"):
            trail["elevation_gain_ft"] = m["elevation_gain_ft"]
            out["elevation_gain_source"] = m.get("elevation_gain_source")
        out["est_time_min"] = None if "time" in hidden else m.get("est_time_min")
        if m.get("manager_fix"):
            trail["manager"] = m["manager_fix"]
            region = region_for_manager(m["manager_fix"])
            if region:
                trail["region"] = region
        elif "manager" in hidden:
            trail["manager"] = None
    trail.update(out)
    return trail


def apply_reviews(trail: dict, stats: Optional[dict]) -> dict:
    """avg_rating / review_count from reviews that count; the embedded synthetic reviews are dropped."""
    trail["avg_rating"] = stats["avg_rating"] if stats else None
    trail["review_count"] = stats["review_count"] if stats else 0
    trail["reviews"] = []
    return trail


async def enrich(db, trails: List[dict]) -> List[dict]:
    """Quality fields and real review stats for trail dicts (one query each, by trail_id)."""
    ids = [t.get("trail_id") for t in trails if t.get("trail_id")]
    ms = await metrics_by_id(db, ids)
    rs = await review_stats(db, ids)
    for t in trails:
        apply_quality(t, ms.get(t.get("trail_id")))
        apply_reviews(t, rs.get(t.get("trail_id")))
    return trails


def effective_location(loc: Optional[dict], m: Optional[dict]) -> Optional[dict]:
    """The stored location, or the metrics location fix; None when the trail must stay off the map."""
    if m and m.get("location_fix"):
        return {"lat": m["location_fix"]["lat"], "lng": m["location_fix"]["lng"]}
    if m and m.get("exclude_from_map"):
        return None
    return loc
