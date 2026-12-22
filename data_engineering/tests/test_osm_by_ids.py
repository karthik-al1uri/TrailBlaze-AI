"""OSM id-based fetch: chunking, endpoint fallback, `out geom` parsing."""

import pytest

from data_engineering.connectors import osm_overpass_connector as osm


class FakeResp:
    def __init__(self, payload=None, fail=False):
        self.payload, self.fail = payload, fail

    def raise_for_status(self):
        if self.fail:
            raise RuntimeError("HTTP 504")

    def json(self):
        return self.payload


def way(i, name="Trail"):
    return {"type": "way", "id": i, "tags": {"name": name},
            "geometry": [{"lat": 39.0, "lon": -105.0}, {"lat": 39.01, "lon": -105.0}]}


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(osm.time, "sleep", lambda s: None)


def test_parse_out_geom_elements():
    recs = osm.records_from_elements([way(5, "A"), {"type": "way", "id": 6}])
    assert list(recs) == ["osm:5"]
    r = recs["osm:5"]
    assert r["name"] == "A" and r["source_ids"]["osm_id"] == "5"
    assert r["paths"] == [[[-105.0, 39.0], [-105.0, 39.01]]]
    assert r["centroid"] == pytest.approx((39.005, -105.0), abs=1e-4)
    assert r["length_mi"] == pytest.approx(0.69, abs=0.02)


def test_relation_id_and_member_paths():
    rel = {"type": "relation", "id": 9, "tags": {"name": "R"}, "members": [
        {"geometry": [{"lat": 39.0, "lon": -105.0}, {"lat": 39.1, "lon": -105.0}]},
        {"geometry": [{"lat": 39.2, "lon": -105.0}, {"lat": 39.3, "lon": -105.0}]}]}
    r = osm.element_record(rel)
    assert r["trail_id"] == "osm:r9" and len(r["paths"]) == 2


def test_chunks_of_200_and_query(monkeypatch):
    calls = []

    def fake_post(url, data, headers, timeout):
        calls.append((url, data["data"], headers))
        ids = [int(x) for x in data["data"].split("id:")[1].split(")")[0].split(",")]
        return FakeResp({"elements": [way(i) for i in ids]})

    monkeypatch.setattr(osm.requests, "post", fake_post)
    out = osm.fetch_records_by_ids(list(range(1, 451)) + [1])   # duplicate ignored
    assert len(out) == 450 and "osm:450" in out
    assert len(calls) == 3
    assert calls[0][1].startswith("[out:json][timeout:60];way(id:1,2,")
    assert calls[0][1].endswith(");out geom;")
    assert "User-Agent" in calls[0][2]


def test_fallback_order_and_attempt_limit(monkeypatch):
    urls = []

    def fake_post(url, data, headers, timeout):
        urls.append(url)
        if url == osm.OVERPASS_THIRD:
            return FakeResp({"elements": [way(1)]})
        return FakeResp(fail=True)

    monkeypatch.setattr(osm.requests, "post", fake_post)
    out = osm.fetch_records_by_ids([1])
    assert "osm:1" in out
    assert urls == [osm.OVERPASS_PRIMARY] * 2 + [osm.OVERPASS_MIRROR] * 2 + [osm.OVERPASS_THIRD]


def test_all_fail_raises(monkeypatch):
    n = []
    monkeypatch.setattr(osm.requests, "post",
                        lambda url, data, headers, timeout: n.append(url) or FakeResp(fail=True))
    with pytest.raises(osm.OverpassError):
        osm.fetch_records_by_ids([1])
    assert len(n) == 6
