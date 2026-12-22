"""NPS RMNP connector: parsing a mocked ArcGIS response, and the guard."""

import asyncio

import pytest

from data_engineering.connectors import nps_rmnp_connector as nps


class FakeResponse:
    def __init__(self, payload):
        self._payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self._payload


FEATURE = {
    "attributes": {
        "TRLNAME": "Emerald Lake Trail", "TRLSTATUS": "Existing", "TRLCLASS": "Class 4",
        "Lngth_Mile": 1.8, "TRLSURFACE": "Gravel", "TRLUSE": "Hiker/Pedestrian",
        "FEATUREID": "ROMO-42",
    },
    "geometry": {"paths": [[[-105.66, 40.31], [-105.68, 40.31]]]},
}


def test_fetch_and_parse_nps_feature(monkeypatch):
    calls = []

    def fake_get(url, params, timeout):
        calls.append(url)
        return FakeResponse({"features": [FEATURE], "exceededTransferLimit": False})

    monkeypatch.setattr(nps.requests, "get", fake_get)
    features = nps._fetch_all(nps.RMNP_TRAILS_URL)
    assert calls == [nps.RMNP_TRAILS_URL]

    trail = nps._parse_trail(features[0])
    assert trail["name"] == "Emerald Lake Trail"
    assert trail["source"] == "NPS"
    assert trail["difficulty"] == "easy"
    assert trail["length_miles"] == 1.8
    assert trail["hiking"] is True
    assert trail["nps_id"] == "ROMO-42"
    assert (trail["lat"], trail["lng"]) == (40.31, -105.67)


def test_closed_trail_is_skipped():
    closed = {**FEATURE, "attributes": {**FEATURE["attributes"], "TRLSTATUS": "Decommissioned"}}
    assert nps._parse_trail(closed) is None


def test_main_refuses_remote_mongo_before_any_api_call(monkeypatch):
    monkeypatch.setenv("MONGO_URI", "mongodb+srv://user:pass@cluster0.example.mongodb.net/")
    monkeypatch.setattr(nps.requests, "get", lambda *a, **k: pytest.fail("API called"))
    with pytest.raises(SystemExit):
        asyncio.run(nps.main())
