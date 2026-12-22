"""USFS connector: parsing a mocked ArcGIS response, and the remote-host guard."""

import asyncio

import pytest

from data_engineering.connectors import usfs_connector as usfs


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._payload


FEATURE = {
    "attributes": {
        "TRAIL_NAME": "Mount Massive Trail", "TRAIL_CLASS": "3", "GIS_MILES": 7.4,
        "TRAIL_SURFACE": "NATIVE MATERIAL", "ADMIN_ORG": "021203",
        "HIKER_PEDESTRIAN_MANAGED": "06/01-10/31", "BICYCLE_MANAGED": None,
    },
    "geometry": {"paths": [[[-106.48, 39.18], [-106.46, 39.20]]]},
}


def test_fetch_and_parse_usfs_feature(monkeypatch):
    calls = []

    def fake_post(url, data, timeout):
        calls.append(url)
        return FakeResponse({"features": [FEATURE], "exceededTransferLimit": False})

    monkeypatch.setattr(usfs.requests, "post", fake_post)
    features, exceeded = usfs._fetch_page(1, 0)
    assert calls == [usfs.USFS_TRAILS_URL]
    assert exceeded is False

    trail = usfs._parse_trail(features[0])
    assert trail["name"] == "Mount Massive Trail"
    assert trail["source"] == "USFS"
    assert trail["length_miles"] == 7.4
    assert trail["surface"] == "dirt"
    assert trail["hiking"] is True and trail["bike"] is False
    assert (trail["lat"], trail["lng"]) == (39.19, -106.47)
    assert trail["difficulty"] in {"easy", "moderate", "hard"}


def test_feature_outside_colorado_is_skipped():
    outside = {**FEATURE, "geometry": {"paths": [[[-111.0, 40.0], [-111.1, 40.1]]]}}
    assert usfs._parse_trail(outside) is None


def test_main_refuses_remote_mongo_before_any_api_call(monkeypatch):
    monkeypatch.setenv("MONGO_URI", "mongodb+srv://user:pass@cluster0.example.mongodb.net/")
    monkeypatch.setattr(usfs.requests, "post", lambda *a, **k: pytest.fail("API called"))
    with pytest.raises(SystemExit):
        asyncio.run(usfs.main())


def test_lowercase_field_names_are_parsed():
    """As of 2026-12 the USFS service returns lowercase attribute names."""
    lower = {**FEATURE, "attributes": {k.lower(): v for k, v in FEATURE["attributes"].items()}}
    trail = usfs._parse_trail(lower)
    assert trail["name"] == "Mount Massive Trail"
    assert trail["length_miles"] == 7.4
