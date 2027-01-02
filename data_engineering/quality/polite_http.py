"""Polite, cached HTTP for the one-time quality batches.

- Descriptive generic User-Agent, no personal data.
- At most one request per second per host (configurable per host), exponential backoff on 429/5xx.
- Every raw response body is cached on disk under <repo>/.cache/<host>/<sha1>.json, so reruns
  never call the API again for the same request.
- Call counters per host (network calls only; cache hits are counted separately).
"""

import hashlib
import json
import logging
import time
from collections import Counter
from pathlib import Path
from typing import Dict, Optional
from urllib.parse import urlparse

import requests

logger = logging.getLogger(__name__)

USER_AGENT = "TrailBlazeAI-data-batch/0.1"
CACHE_DIR = Path(__file__).resolve().parents[2] / ".cache"


class RateLimited(RuntimeError):
    """Raised after repeated 429 responses so the batch stops instead of hammering a host."""


class HttpError(RuntimeError):
    pass


class PoliteClient:
    def __init__(self, cache_dir: Path = CACHE_DIR, min_interval: float = 1.0,
                 max_retries: int = 4, backoff_base: float = 5.0, session=None,
                 sleep=time.sleep, clock=time.monotonic):
        self.cache_dir = Path(cache_dir)
        self.min_interval = min_interval
        self.intervals: Dict[str, float] = {}
        self.max_retries = max_retries
        self.backoff_base = backoff_base
        self.session = session or requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self._sleep, self._clock = sleep, clock
        self._last: Dict[str, float] = {}
        self.calls: Counter = Counter()
        self.cache_hits: Counter = Counter()
        self.rate_limited: Counter = Counter()
        self._consecutive_429 = 0

    def _key(self, method: str, url: str, params, headers_key: str = "") -> str:
        raw = json.dumps([method, url, sorted((params or {}).items()), headers_key], default=str)
        return hashlib.sha1(raw.encode()).hexdigest()

    def _path(self, host: str, key: str) -> Path:
        return self.cache_dir / host / f"{key}.json"

    def get_json(self, url: str, params: Optional[dict] = None, headers: Optional[dict] = None,
                 cache_ok_status=(200,)):
        """GET returning parsed JSON; served from disk when cached. Raises HttpError / RateLimited.

        Authentication headers are never part of the cache key or the cached file.
        """
        host = urlparse(url).hostname or "unknown"
        key = self._key("GET", url, {k: v for k, v in (params or {}).items()
                                     if k not in ("access_token", "api_key")})
        path = self._path(host, key)
        if path.exists():
            self.cache_hits[host] += 1
            return json.loads(path.read_text())
        interval = self.intervals.get(host, self.min_interval)
        for attempt in range(self.max_retries + 1):
            wait = self._last.get(host, 0) + interval - self._clock()
            if wait > 0:
                self._sleep(wait)
            self._last[host] = self._clock()
            self.calls[host] += 1
            try:
                resp = self.session.get(url, params=params, headers=headers, timeout=30)
            except requests.RequestException as exc:
                if attempt >= self.max_retries:
                    raise HttpError(f"{host}: {type(exc).__name__}") from exc
                self._sleep(self.backoff_base * (2 ** attempt))
                continue
            if resp.status_code == 429:
                self.rate_limited[host] += 1
                self._consecutive_429 += 1
                if self._consecutive_429 >= 2 and host.endswith("open-meteo.com"):
                    raise RateLimited(f"{host}: 429 twice in a row, stopping")
                if attempt >= self.max_retries:
                    raise RateLimited(f"{host}: 429 after {attempt + 1} tries")
                self._sleep(self.backoff_base * (2 ** attempt))
                continue
            self._consecutive_429 = 0
            if resp.status_code >= 500:
                if attempt >= self.max_retries:
                    raise HttpError(f"{host}: HTTP {resp.status_code}")
                self._sleep(self.backoff_base * (2 ** attempt))
                continue
            if resp.status_code not in cache_ok_status:
                raise HttpError(f"{host}: HTTP {resp.status_code}")
            try:
                data = resp.json()
            except ValueError as exc:
                raise HttpError(f"{host}: invalid JSON") from exc
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data))
            return data
        raise HttpError(f"{host}: gave up")

    def summary(self) -> Dict:
        return {"network_calls": dict(self.calls), "cache_hits": dict(self.cache_hits),
                "http_429": dict(self.rate_limited)}
