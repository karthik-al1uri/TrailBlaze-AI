"""Extra facts on record for the trails in an answer (beyond the index metadata).

A provider maps trail ids to a dict with any of: mapped_miles, listed_miles, time_min,
elevation_gain_ft, surface, dogs, manager, conditions (latest reports), reviews
(count, avg), alerts (NPS). Fields that do not exist are simply absent. The default
provider reads local/Atlas Mongo (sync, read-only) and the NPS alerts API; it never
raises. Tests and the eval harness inject their own with `set_provider`.
"""

import logging
import os
import re
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterable, List, Optional

from ai.services.cache import TTLCache

logger = logging.getLogger(__name__)

Provider = Callable[[List[str]], Dict[str, Dict[str, Any]]]

_provider: Optional[Provider] = None
_client = None
_client_lock = threading.Lock()
_down_until = 0.0
_alerts_cache = TTLCache(maxsize=16, ttl=900)

FAKE_MANAGERS = {"", "unknown", "n/a", "none", "null"}


def set_provider(provider: Optional[Provider]) -> None:
    """Use `provider` instead of the Mongo one (None restores the default)."""
    global _provider
    _provider = provider


def real_manager(value: Any) -> Optional[str]:
    """The land manager when it names a real agency; None for placeholders and data credits."""
    text = str(value or "").strip()
    if text.lower() in FAKE_MANAGERS or text.lower().startswith("openstreetmap"):
        return None
    return text


def get_facts(trail_ids: Iterable[str]) -> Dict[str, Dict[str, Any]]:
    ids = [t for t in dict.fromkeys(trail_ids) if t]
    if not ids:
        return {}
    provider = _provider or _mongo_provider
    try:
        return provider(ids) or {}
    except Exception as exc:  # facts are an extra: the answer still works without them
        logger.warning("trail facts unavailable: %s", type(exc).__name__)
        return {}


# ---------------------------------------------------------------------------
# Default provider
# ---------------------------------------------------------------------------

def _db():
    global _client
    with _client_lock:
        if _client is None:
            from pymongo import MongoClient
            uri = os.getenv("MONGO_URI") or "mongodb://127.0.0.1:27017"
            _client = MongoClient(uri, serverSelectionTimeoutMS=1500, connectTimeoutMS=1500)
        return _client[os.getenv("MONGO_DB_NAME") or "trailblaze"]


def reset_client() -> None:
    """Forget the Mongo client (tests that change MONGO_URI or the database)."""
    global _client, _down_until
    with _client_lock:
        if _client is not None:
            _client.close()
        _client, _down_until = None, 0.0


def _effective_hidden(m: Dict[str, Any]) -> List[str]:
    """The fields the API hides for this metrics doc (backend rule, computed at read time)."""
    try:
        from backend.app.services.trail_metrics import effective_hidden
    except Exception:  # ai used without the backend package: the batch's own list
        return list(m.get("hidden_fields") or [])
    return effective_hidden(m)


def _mongo_provider(ids: List[str]) -> Dict[str, Dict[str, Any]]:
    global _down_until
    if time.monotonic() < _down_until:
        return {}
    out: Dict[str, Dict[str, Any]] = {i: {} for i in ids}
    try:
        db = _db()
        names: Dict[str, str] = {}
        trail_docs = list(db.trails.find(
            {"trail_id": {"$in": ids}},
            {"_id": 0, "trail_id": 1, "name": 1, "surface": 1, "dogs": 1, "manager": 1,
             "source": 1, "length_miles": 1}))
        for t in trail_docs:
            f = out[t["trail_id"]]
            names[t["trail_id"]] = t.get("name") or ""
            if t.get("surface") and str(t["surface"]).lower() != "unknown":
                f["surface"] = t["surface"]
            if t.get("dogs") and str(t["dogs"]).lower() != "unknown":
                f["dogs"] = t["dogs"]
            mgr = real_manager(t.get("manager"))
            if mgr:
                f["manager"] = mgr
            if t.get("source"):
                f["source"] = t["source"]
            if t.get("length_miles"):
                f["listed_miles"] = t["length_miles"]
        for m in db.trail_metrics.find({"trail_id": {"$in": ids}}, {"_id": 0}):
            f = out[m["trail_id"]]
            hidden = _effective_hidden(m)
            if hidden:
                f["hidden_fields"] = hidden
            if "length" in hidden:  # the app hides it: the model never gets it as a fact
                f.pop("listed_miles", None)
            else:
                if m.get("mapped_length_mi"):
                    f["mapped_miles"] = m["mapped_length_mi"]
                if m.get("length_mi") and "listed_miles" not in f:
                    f["listed_miles"] = m["length_mi"]
            if m.get("est_time_min") and "time" not in hidden:
                f["time_min"] = m["est_time_min"]
            if m.get("elevation_gain_ft") is not None and "elevation" not in hidden:
                f["elevation_gain_ft"] = m["elevation_gain_ft"]
        for tid in ids:
            f = out[tid]
            conds = list(db.conditions.find(
                {"$or": [{"trail_id": tid}, {"trail_name": names.get(tid) or "\0",
                                              "trail_id": {"$exists": False}}]},
                {"_id": 0, "condition": 1, "note": 1, "reported_at": 1})
                .sort("reported_at", -1).limit(2))
            if conds:
                f["conditions"] = [_condition(c) for c in conds]
            reviews = list(db.reviews.find(
                {"hidden": {"$ne": True}, "is_sample": {"$ne": True},
                 "uid": {"$exists": True, "$ne": None},
                 "$or": [{"trail_id": tid}, {"trail_name": names.get(tid) or "\0",
                                              "trail_id": {"$exists": False}}]},
                {"_id": 0, "rating": 1}))
            ratings = [r["rating"] for r in reviews if isinstance(r.get("rating"), (int, float))]
            f["reviews"] = {"count": len(reviews),
                            "avg": round(sum(ratings) / len(ratings), 1) if ratings else None}
        _attach_nps_alerts(out, trail_docs)
    except Exception as exc:
        _down_until = time.monotonic() + 60.0
        logger.warning("trail facts: Mongo unavailable (%s)", type(exc).__name__)
        return {}
    return {k: v for k, v in out.items() if v}


def _condition(c: Dict[str, Any]) -> Dict[str, Any]:
    when = c.get("reported_at")
    days = None
    if isinstance(when, datetime):
        when = when.replace(tzinfo=when.tzinfo or timezone.utc)
        days = max(0, (datetime.now(timezone.utc) - when).days)
    elif isinstance(when, str):
        try:
            parsed = datetime.fromisoformat(when.replace("Z", "+00:00"))
            parsed = parsed.replace(tzinfo=parsed.tzinfo or timezone.utc)
            days = max(0, (datetime.now(timezone.utc) - parsed).days)
        except ValueError:
            days = None
    return {"condition": c.get("condition"), "note": (c.get("note") or "")[:100], "days_ago": days}


def _attach_nps_alerts(out: Dict[str, Dict[str, Any]], trail_docs: List[Dict[str, Any]]) -> None:
    """NPS alerts for Rocky Mountain trails, when an NPS key is configured (one cached call)."""
    targets = [t["trail_id"] for t in trail_docs
               if str(t.get("source", "")).upper() == "NPS"
               and "rocky mountain" in str(t.get("manager", "")).lower()]
    if not targets or not os.getenv("NPS_API_KEY"):
        return
    alerts = _alerts_cache.get("romo")
    if alerts is None:
        import requests
        try:
            resp = requests.get("https://developer.nps.gov/api/v1/alerts",
                                params={"parkCode": "romo", "limit": 10},
                                headers={"X-Api-Key": os.getenv("NPS_API_KEY")}, timeout=4)
            resp.raise_for_status()
            alerts = [{"title": a.get("title", ""), "category": a.get("category", "")}
                      for a in resp.json().get("data", [])][:5]
        except Exception:
            return
        _alerts_cache.set("romo", alerts)
    for tid in targets:
        if alerts:
            out[tid]["alerts"] = alerts
