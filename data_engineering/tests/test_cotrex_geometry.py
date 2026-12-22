"""COTREX geometry grouping by (name, manager); HTTP mocked."""

import pytest

from data_engineering.connectors import cotrex_geometry as cg


def seg(name, manager, fid, path):
    return {"attributes": {"name": name, "manager": manager, "feature_id": fid, "FID": 1},
            "geometry": {"paths": [path]}}


FEATURES = [
    seg("Mesa Trail", "City A", "1", [[-104.9, 38.9], [-104.89, 38.91]]),
    seg("Mesa Trail", "City A", "2", [[-104.89, 38.91], [-104.88, 38.92]]),
    seg("Mesa Trail", "Boulder OSMP", "3", [[-105.28, 39.95], [-105.27, 39.96]]),
    seg("Solo Trail", "Only Mgr", "4", [[-106.0, 39.0], [-106.01, 39.01]]),
]


def test_groups_by_name_and_manager():
    recs = cg.build_records(FEATURES, [("Mesa Trail", "City A", "1"),
                                       ("Mesa Trail", "Boulder OSMP", "3")])
    a, b = recs["cotrex:1"], recs["cotrex:3"]
    assert len(a["paths"]) == 2 and len(b["paths"]) == 1
    assert a["centroid"][0] < 39 and b["centroid"][0] > 39
    assert a["source"] == "cotrex" and a["source_ids"]["match"] == "name+manager"


def test_fallback_to_name_when_single_manager():
    recs = cg.build_records(FEATURES, [("Solo Trail", "Different Mgr", "9")])
    assert recs["cotrex:9"]["source_ids"]["match"] == "name"
    assert len(recs["cotrex:9"]["paths"]) == 1


def test_no_fallback_when_multiple_managers_or_missing():
    recs = cg.build_records(FEATURES, [("Mesa Trail", "Other", "7"), ("Nope", "X", "8")])
    assert recs == {}


def test_where_escapes_quotes():
    assert cg.build_where(["O'Neil", "A"]) == "name IN ('O''Neil','A')"


class FakeResp:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self.payload


def test_fetch_chunks_and_paginates(monkeypatch):
    calls = []

    def fake_post(url, data, timeout):
        calls.append(dict(data))
        if len(calls) == 1:  # first chunk, first page: more to come
            return FakeResp({"features": FEATURES[:2], "exceededTransferLimit": True})
        if len(calls) == 2:
            return FakeResp({"features": FEATURES[2:3]})
        return FakeResp({"features": FEATURES[3:]})

    monkeypatch.setattr(cg.requests, "post", fake_post)
    monkeypatch.setattr(cg, "NAMES_PER_QUERY", 2)
    names = ["Mesa Trail", "Solo Trail", "Third"]
    out = cg.fetch_segments(names)
    assert len(out) == 4
    assert len(calls) == 3                      # chunk 1 two pages, chunk 2 one page
    assert calls[1]["resultOffset"] == "2"
    assert calls[0]["outSR"] == "4326" and calls[0]["returnGeometry"] == "true"


def test_fetch_error_after_retries(monkeypatch):
    monkeypatch.setattr(cg.time, "sleep", lambda s: None)
    n = []

    def boom(url, data, timeout):
        n.append(1)
        raise ConnectionError("down")

    monkeypatch.setattr(cg.requests, "post", boom)
    with pytest.raises(cg.CotrexError):
        cg.fetch_segments(["A"])
    assert len(n) == 2
