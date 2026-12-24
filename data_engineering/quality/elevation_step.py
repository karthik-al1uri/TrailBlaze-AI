"""Step `elevation`: elevation along the cleaned route of every trail, in batches.

Provider: OpenTopoData public API, dataset `ned10m` (USGS 10 m DEM, free, up to 100 locations per
call, documented limits 1 call/s and 1000 calls/day). Open-Meteo's elevation API was tried first, but
it counts every coordinate against a 600 per minute and 10 000 per day budget shared with the
live weather calls, so a full run would need weeks; it stays available as `provider="open-meteo"`.

Sampling: one point per ~150 m along the stitched route (30 to 200 points per trail), from all
segments. Points of many trails are packed into calls of up to 100 coordinates. Smoothed gain
(3-point average, ignore climbs under 3 m) is stored in trail_metrics; the profile points
(distance_mi, elev_ft, lat, lng) are stored in trail_profiles for the elevation scrub.
Resumable: trails that already have a profile are skipped. A persistent per-day call counter
(.cache/elevation_daily_calls.json) keeps the run under the provider's daily limit; the next day,
run the same command again.
"""

import json
import logging
import math
from datetime import date
from pathlib import Path
from typing import Dict, List, Optional

from data_engineering.quality import geo, metrics
from data_engineering.quality.polite_http import CACHE_DIR, PoliteClient, RateLimited
from data_engineering.quality.store import METRICS, PROFILES, ROUTES, now, priority_ids, save_metrics

logger = logging.getLogger(__name__)

URL = "https://api.opentopodata.org/v1/ned10m"
OPEN_METEO_URL = "https://api.open-meteo.com/v1/elevation"
MAX_COORDS = 100
STEP_M = 150.0
MIN_POINTS = 30
MAX_POINTS = 200
DAILY_CALL_BUDGET = 950   # provider documents 1000 calls per day


def fetch_elevations(client: PoliteClient, points: List[Dict], provider: str = "opentopodata") -> List[Optional[float]]:
    """Metres for up to 100 {lat, lng} points (one call)."""
    assert len(points) <= MAX_COORDS
    if provider == "open-meteo":
        data = client.get_json(OPEN_METEO_URL, params={
            "latitude": ",".join(f"{p['lat']:.5f}" for p in points),
            "longitude": ",".join(f"{p['lng']:.5f}" for p in points)})
        els = data.get("elevation") or []
    else:
        data = client.get_json(URL, params={
            "locations": "|".join(f"{p['lat']:.5f},{p['lng']:.5f}" for p in points)})
        if data.get("status") != "OK":
            raise ValueError("elevation provider error")
        els = [r.get("elevation") for r in data.get("results", [])]
    if len(els) != len(points):
        raise ValueError("elevation response has the wrong length")
    return [None if (e is None or (isinstance(e, float) and math.isnan(e))) else float(e) for e in els]


def _daily_counter(path: Path = CACHE_DIR / "elevation_daily_calls.json"):
    """(used_today, add) for the persistent per-day call counter."""
    today = date.today().isoformat()
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        data = {}
    used = data.get(today, 0)

    def add(n: int = 1):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({today: used + n}))
    return used, add


def build_profile(samples: List[Dict], elevations_m: List[Optional[float]]) -> Dict:
    """Profile points and smoothed gain from samples and their elevations."""
    pts = []
    for s, e in zip(samples, elevations_m):
        if e is None:
            continue
        pts.append({"distance_mi": round(s["distance_mi"], 3), "elev_ft": round(e * metrics.M_TO_FT),
                    "lat": round(s["lat"], 5), "lng": round(s["lng"], 5)})
    gain = metrics.smoothed_gain_ft([e for e in elevations_m])
    return {"points": pts, "gain_ft": gain}


def run_elevation(db, client: PoliteClient, limit: Optional[int] = None,
                  order_first: Optional[List[str]] = None, max_calls: Optional[int] = None,
                  provider: str = "opentopodata", daily_budget: Optional[int] = DAILY_CALL_BUDGET) -> Dict:
    done = {d["trail_id"] for d in db[PROFILES].find({}, {"trail_id": 1})}
    todo = []
    first = {t: i for i, t in enumerate(order_first or [])}
    for r in db[ROUTES].find({}, {"_id": 0, "trail_id": 1, "paths": 1}):
        if r["trail_id"] in done:
            continue
        todo.append(r)
    first = first or {t: i for i, t in enumerate(priority_ids(db))}
    todo.sort(key=lambda r: (first.get(r["trail_id"], len(first)), r["trail_id"]))
    if limit is not None:
        todo = todo[:limit]
    stats = {"todo": len(todo), "done_before": len(done), "profiled": 0, "failed": 0, "points": 0,
             "stopped": None}

    def finish(items):
        updates = {}
        for it in items:
            prof = build_profile(it["samples"], it["elev"])
            if len(prof["points"]) < 2:
                stats["failed"] += 1
                continue
            db[PROFILES].replace_one({"trail_id": it["trail_id"]}, {
                "trail_id": it["trail_id"], "points": prof["points"], "source": provider,
                "step_m": STEP_M, "updated_at": now()}, upsert=True)
            updates[it["trail_id"]] = {"elevation_gain_ft_computed": prof["gain_ft"],
                                       "elevation_source": provider,
                                       "profile_points": len(prof["points"]),
                                       "min_elevation_ft": min(p["elev_ft"] for p in prof["points"]),
                                       "max_elevation_ft": max(p["elev_ft"] for p in prof["points"])}
            stats["profiled"] += 1
            stats["points"] += len(prof["points"])
        save_metrics(db, updates)

    buf: List[tuple] = []   # (item, sample index, sample) waiting for a call

    def flush():
        nonlocal buf
        if not buf:
            return
        used, add = _daily_counter()
        if daily_budget is not None and provider == "opentopodata" and used >= daily_budget:
            raise RateLimited(f"daily budget of {daily_budget} calls reached; rerun tomorrow")
        els = fetch_elevations(client, [p for _, _, p in buf], provider)   # may raise RateLimited
        if provider == "opentopodata":
            add(1)
        completed = []
        for (item, i, _), e in zip(buf, els):
            item["elev"][i] = e
            item["remaining"] -= 1
            if item["remaining"] == 0:
                completed.append(item)
        buf = []
        finish(completed)

    try:
        for r in todo:
            samples = geo.resample(r["paths"], step_m=STEP_M, min_points=MIN_POINTS, max_points=MAX_POINTS)
            if len(samples) < 2:
                stats["failed"] += 1
                continue
            item = {"trail_id": r["trail_id"], "samples": samples, "elev": [None] * len(samples),
                    "remaining": len(samples)}
            for i, s in enumerate(samples):
                buf.append((item, i, s))
                if len(buf) == MAX_COORDS:
                    flush()
            if max_calls and sum(client.calls.values()) >= max_calls:
                stats["stopped"] = "max_calls"
                break
        if stats["stopped"] is None:
            flush()
    except RateLimited as exc:
        stats["stopped"] = f"rate_limited: {exc}"
        logger.error("stopping: %s", exc)
    logger.info("elevation: %s calls=%s", stats, client.summary())
    return stats
