"""Weather API errors never log coordinates (for "near me" they are the user's location)."""

import logging

import requests

from ai.services import weather


def test_weather_error_logs_have_no_coordinates(monkeypatch, caplog):
    def boom(url, params=None, timeout=None):
        raise requests.ConnectionError("HTTPSConnectionPool latitude=39.7392&longitude=-104.9903")

    monkeypatch.setattr(weather.requests, "get", boom)
    with caplog.at_level(logging.ERROR):
        out = weather.fetch_weather_by_coords(39.7392, -104.9903, "Denver")
        weather._weather_cache.clear() if hasattr(weather._weather_cache, "clear") else None
        out2 = weather.fetch_weather_bundle(39.7392, -104.9903, "Denver")
    assert "39.73" not in caplog.text and "104.99" not in caplog.text
    assert "ConnectionError" in caplog.text
    assert "39.73" not in str((out, out2)) and "104.99" not in str((out, out2))
