"""
Place geocoding for place-aware retrieval ("trails near Leadville").

Lookup order: built-in Colorado town table, then OpenStreetMap Nominatim
(rate limited, cached in-process, failures return None and are cached for 10 minutes).
"""

import math
import re
import threading
import time
from typing import Dict, Optional, Tuple

import requests

from ai.services.cache import TTLCache
from ai.services.weather import COLORADO_LOCATIONS

# Town-center coordinates: seeded from weather.COLORADO_LOCATIONS, extended with
# approximate town-center values (rounded from OpenStreetMap / USGS GNIS place nodes).
COLORADO_TOWNS: Dict[str, Tuple[float, float]] = {
    **COLORADO_LOCATIONS,
    "leadville": (39.2508, -106.2925),
    "buena vista": (38.8422, -106.1311),
    "salida": (38.5347, -105.9989),
    "breckenridge": (39.4817, -106.0384),
    "frisco": (39.5744, -106.0975),
    "vail": (39.6403, -106.3742),
    "aspen": (39.1911, -106.8175),
    "glenwood springs": (39.5505, -107.3248),
    "durango": (37.2753, -107.8801),
    "ouray": (38.0228, -107.6714),
    "telluride": (37.9375, -107.8123),
    "crested butte": (38.8697, -106.9878),
    "gunnison": (38.5458, -106.9253),
    "steamboat springs": (40.4850, -106.8317),
    "fort collins": (40.5853, -105.0844),
    "estes park": (40.3772, -105.5217),
    "boulder": (40.0150, -105.2705),
    "golden": (39.7555, -105.2211),
    "evergreen": (39.6333, -105.3172),
    "idaho springs": (39.7425, -105.5139),
    "georgetown": (39.7061, -105.6975),
    "colorado springs": (38.8339, -104.8214),
    "manitou springs": (38.8597, -104.9172),
    "nederland": (39.9614, -105.5108),
    "lyons": (40.2247, -105.2711),
    "granby": (40.0900, -105.9395),
    "grand lake": (40.2522, -105.8231),
    "winter park": (39.8917, -105.7631),
    "silverton": (37.8114, -107.6642),
    "pagosa springs": (37.2694, -107.0098),
    "montrose": (38.4783, -107.8762),
    "grand junction": (39.0639, -108.5506),
    "fruita": (39.1589, -108.7284),
    "canon city": (38.4411, -105.2424),
    "westcliffe": (38.1347, -105.4647),
    "twin lakes": (39.0831, -106.3875),
    "carbondale": (39.4022, -107.2111),
    "kremmling": (40.0583, -106.3892),
    "walden": (40.7311, -106.2828),
    "denver": (39.7392, -104.9903),
}

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
NOMINATIM_HEADERS = {
    "User-Agent": "TrailBlaze-AI/1.0 (contact: GitHub karthik-al1uri)",
    "Accept": "application/json",
}
# Colorado bounding box: left,top,right,bottom
_VIEWBOX = "-109.06,41.0,-102.04,36.99"

_PLACE_RE = re.compile(
    r"\b(?:near|around|close to|outside|by)\s+"
    r"([A-Z][\w'.-]*(?:\s+[A-Z][\w'.-]*){0,3})"
)

# Both caches are bounded (LRU, 2,000 places). A found place is kept 24 h; a failed lookup
# (network error, no match) only 10 minutes, so one Nominatim hiccup does not hide a place
# until the process restarts.
CACHE_MAXSIZE = 2000
FAILURE_TTL_S = 600
_cache = TTLCache(maxsize=CACHE_MAXSIZE, ttl=86400)
_fail_cache = TTLCache(maxsize=CACHE_MAXSIZE, ttl=FAILURE_TTL_S)
_MISS = object()
# Nominatim allows 1 request per second. The lock only hands out the next time slot; the
# sleep and the HTTP call happen outside it, so lookups never queue behind one another's HTTP.
_MIN_INTERVAL_S = 1.0
_lock = threading.Lock()
_next_slot = 0.0


def _find_town(text: str) -> Optional[str]:
    for name in sorted(COLORADO_TOWNS, key=len, reverse=True):
        if re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text, flags=re.IGNORECASE):
            return name
    return None


def extract_place(query: str) -> Optional[str]:
    """Return a place name mentioned in the query, or None."""
    if not query:
        return None
    town = _find_town(query)
    if town:
        return town
    m = _PLACE_RE.search(query)
    return m.group(1).strip() if m else None


MAX_QUEUE_WAIT_S = 10.0


def _reserve_slot() -> Optional[float]:
    """Seconds to wait before this request may go out (1 request per _MIN_INTERVAL_S overall),
    or None when the queue is already more than MAX_QUEUE_WAIT_S long (nothing is reserved)."""
    global _next_slot
    with _lock:
        now = time.monotonic()
        slot = max(now, _next_slot)
        if slot - now > MAX_QUEUE_WAIT_S:
            return None
        _next_slot = slot + _MIN_INTERVAL_S
        return slot - now


def geocode(name: str) -> Optional[Tuple[float, float]]:
    """Resolve a place name to (lat, lng) in Colorado, or None."""
    if not name:
        return None
    key = name.strip().lower()
    if key in COLORADO_TOWNS:
        return COLORADO_TOWNS[key]
    cached = _cache.get(key, _MISS)
    if cached is not _MISS:
        return cached
    if _fail_cache.get(key, _MISS) is not _MISS:
        return None
    wait = _reserve_slot()
    if wait is None:  # too many lookups queued: answer "unavailable" now, do not cache it
        return None
    if wait > 0:
        time.sleep(wait)
    result = None
    try:
        resp = requests.get(
            NOMINATIM_URL,
            params={
                "q": name, "format": "json", "limit": 1, "countrycodes": "us",
                "viewbox": _VIEWBOX, "bounded": 1,
            },
            headers=NOMINATIM_HEADERS,
            timeout=5,
        )
        resp.raise_for_status()
        data = resp.json()
        if data:
            result = (float(data[0]["lat"]), float(data[0]["lon"]))
    except Exception:
        result = None
    if result is None:
        _fail_cache.set(key, True)
    else:
        _cache.set(key, result)
    return result


def haversine_mi(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in miles."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(a))
