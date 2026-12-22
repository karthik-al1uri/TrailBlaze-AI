"""OSM Overpass connector: parsing a mocked Overpass response, and the guard."""

import asyncio

import pytest

from data_engineering.connectors import osm_overpass_connector as osm


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._payload


ELEMENT = {
    "type": "way", "id": 123456,
    "tags": {"name": "Mesa Trail", "highway": "path", "sac_scale": "mountain_hiking",
             "surface": "Gravel", "dog": "leashed", "bicycle": "no"},
    "geometry": [{"lat": 39.95, "lon": -105.28}, {"lat": 39.97, "lon": -105.28}],
}


def test_query_and_parse_osm_element(monkeypatch):
    calls = []

    def fake_post(url, data, headers, timeout):
        calls.append(url)
        return FakeResponse({"elements": [ELEMENT]})

    monkeypatch.setattr(osm.requests, "post", fake_post)
    elements = osm._query_overpass()
    assert calls == [osm.OVERPASS_PRIMARY]
    assert len(elements) == 1

    trail = osm._parse_element(elements[0])
    assert trail["name"] == "Mesa Trail"
    assert trail["source"] == "OSM"
    assert trail["osm_id"] == "123456"
    assert trail["difficulty"] == "moderate"
    assert trail["surface"] == "gravel"
    assert trail["dogs"] == "yes"
    assert trail["region"] == "Boulder"
    assert trail["length_miles"] == pytest.approx(1.38, abs=0.02)


def test_unnamed_element_is_skipped():
    assert osm._parse_element({**ELEMENT, "tags": {"highway": "path"}}) is None


def test_main_refuses_remote_mongo_before_any_api_call(monkeypatch):
    monkeypatch.setenv("MONGO_URI", "mongodb://db.example.com:27017")
    monkeypatch.setattr(osm.requests, "post", lambda *a, **k: pytest.fail("API called"))
    with pytest.raises(SystemExit):
        asyncio.run(osm.main())


def test_overpass_requests_identify_the_app(monkeypatch):
    """Overpass returns 406 to anonymous clients; every request must send our User-Agent."""
    seen = []

    def fake_post(url, data, headers, timeout):
        seen.append(headers)
        return FakeResponse({"elements": []})

    monkeypatch.setattr(osm.requests, "post", fake_post)
    osm._query_overpass()
    assert seen, "no request made"
    ua = seen[0]["User-Agent"]
    assert ua.startswith("TrailBlaze-AI/") and "python-requests" not in ua
    assert seen[0]["Accept"] == "application/json"
