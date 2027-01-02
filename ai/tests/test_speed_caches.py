"""Bounded caches: TTL, size bound, LRU, query embeddings, weather per area, geocode, answers."""

import pytest
from langchain_core.embeddings import DeterministicFakeEmbedding

from ai.services import geocode, weather
from ai.services.cache import TTLCache
from ai.services.embedding_cache import CachedEmbeddings


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def test_ttl_expiry():
    clock = Clock()
    c = TTLCache(10, 30, clock)
    c.set("a", 1)
    clock.t = 29.9
    assert c.get("a") == 1
    clock.t = 30.0
    assert c.get("a") is None and len(c) == 0


def test_size_bound_evicts_least_recently_used():
    c = TTLCache(2, None)
    c.set("a", 1)
    c.set("b", 2)
    assert c.get("a") == 1  # a is now the most recent
    c.set("c", 3)
    assert c.get("b") is None and c.get("a") == 1 and c.get("c") == 3 and len(c) == 2


class CountingEmbeddings(DeterministicFakeEmbedding):
    calls: int = 0

    def embed_query(self, text):
        object.__setattr__(self, "calls", self.calls + 1)
        return super().embed_query(text)


def test_query_embeddings_are_cached_and_bounded():
    inner = CountingEmbeddings(size=8)
    emb = CachedEmbeddings(inner, maxsize=2)
    v1 = emb.embed_query("easy hikes")
    assert emb.embed_query("easy hikes") == v1 and inner.calls == 1
    emb.embed_query("b")
    emb.embed_query("c")  # evicts "easy hikes"
    emb.embed_query("easy hikes")
    assert inner.calls == 4 and len(emb.cache) == 2


def test_weather_is_one_call_cached_per_area_for_30_minutes(monkeypatch):
    import requests

    calls = []

    class Resp:
        ok = True

        def raise_for_status(self):
            return None

        def json(self):
            hours = 24
            return {
                "current": {"temperature_2m": 61.0, "apparent_temperature": 59.0,
                            "relative_humidity_2m": 40, "weather_code": 1,
                            "wind_speed_10m": 6.0, "wind_gusts_10m": 12.0, "uv_index": 5.0},
                "hourly": {"precipitation_probability": [10] * hours, "weather_code": [1] * hours},
                "daily": {"time": ["2026-01-01", "2026-01-02"], "weather_code": [1, 2],
                          "temperature_2m_max": [62.0, 60.0], "temperature_2m_min": [38.0, 36.0],
                          "precipitation_sum": [0.0, 0.1], "snowfall_sum": [0.0, 0.0],
                          "wind_speed_10m_max": [8.0, 10.0]},
            }

    def counting(url, *a, **k):  # no network in tests
        calls.append(k.get("params"))
        return Resp()

    monkeypatch.setattr(requests, "get", counting)
    clock = Clock()
    monkeypatch.setattr(weather, "_weather_cache", TTLCache(256, 1800, clock))
    w1, forecast1, hit1 = weather.fetch_weather_bundle(40.012, -105.272, "Boulder")
    assert len(calls) == 1 and not hit1  # current + hourly + daily in ONE request
    assert "daily" in calls[0] and "current" in calls[0] and calls[0]["forecast_days"] == 4
    assert "4-Day Forecast for Boulder" in forecast1 and "summary" in w1
    _, _, hit2 = weather.fetch_weather_bundle(40.014, -105.274, "Boulder")  # same ~1 km area
    assert hit2 and len(calls) == 1
    weather.fetch_weather_bundle(39.74, -104.99, "Denver")  # another area
    assert len(calls) == 2
    clock.t = 1800
    _, _, hit3 = weather.fetch_weather_bundle(40.012, -105.272, "Boulder")
    assert not hit3 and len(calls) == 3


def test_weather_error_is_not_cached(monkeypatch):
    import requests

    def down(*a, **k):
        raise requests.ConnectionError("down")

    monkeypatch.setattr(requests, "get", down)
    data, forecast, hit = weather.fetch_weather_bundle(40.0, -105.0, "X")
    assert "error" in data and forecast == "" and not hit
    assert len(weather._weather_cache) == 0


def test_geocode_cache_is_bounded():
    assert isinstance(geocode._cache, TTLCache) and geocode._cache.maxsize == 2000


def test_answer_cache_key_rules(monkeypatch):
    from backend.app.services import ai_service

    k = ai_service.answer_cache_key("  Easy HIKES near Boulder! ", [], "en")
    assert k == ai_service.answer_cache_key("easy hikes near boulder", None, "en")
    assert k != ai_service.answer_cache_key("easy hikes near boulder", [], "es")
    assert ai_service.answer_cache_key("easy hikes", [{"role": "user", "content": "x"}], "en") is None
    monkeypatch.setenv("SPEED_ANSWER_CACHE", "0")
    assert ai_service.answer_cache_key("easy hikes", [], "en") is None


def test_answer_cache_expires_after_an_hour():
    from backend.app.services import ai_service

    clock = Clock()
    cache = TTLCache(ai_service.ANSWER_CACHE_MAX, 3600, clock)
    cache.set(("q", "en"), {"answer": "a"})
    clock.t = 3599
    assert cache.get(("q", "en")) is not None
    clock.t = 3600
    assert cache.get(("q", "en")) is None
    assert ai_service.ANSWER_TTL_S == 3600
