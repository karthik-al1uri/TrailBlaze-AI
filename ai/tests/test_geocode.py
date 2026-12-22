"""Tests for ai.services.geocode (no network)."""
from unittest.mock import patch, MagicMock

from ai.services import geocode as g


def test_table_hit_and_longest_match():
    assert g.geocode("Leadville") == g.COLORADO_TOWNS["leadville"]
    assert g.extract_place("hikes near Glenwood Springs") == "glenwood springs"


def test_longest_match_wins():
    with patch.dict(g.COLORADO_TOWNS, {"glenwood": (1.0, 2.0)}):
        assert g.extract_place("trails by Glenwood Springs") == "glenwood springs"


def test_extract_place_cases():
    assert g.extract_place("trails near Leadville") == "leadville"
    assert g.extract_place("around Estes Park") == "estes park"
    assert g.extract_place("easy hikes near Boulder with views") == "boulder"
    assert g.extract_place("easy hikes with views") is None


def test_extract_place_regex_candidate():
    assert g.extract_place("trails near Lost Creek Wilderness") == "Lost Creek Wilderness"


def test_nominatim_fallback_mocked_and_cached():
    g._cache.clear()
    resp = MagicMock()
    resp.json.return_value = [{"lat": "38.9", "lon": "-106.9"}]
    with patch.object(g.requests, "get", return_value=resp) as get, \
            patch.object(g.time, "sleep"):
        assert g.geocode("Zzzville") == (38.9, -106.9)
        assert g.geocode("zzzville") == (38.9, -106.9)
        assert get.call_count == 1
        assert get.call_args.kwargs["params"]["bounded"] == 1
        assert "TrailBlaze" in get.call_args.kwargs["headers"]["User-Agent"]


def test_nominatim_failure_cached_as_miss():
    g._cache.clear()
    with patch.object(g.requests, "get", side_effect=RuntimeError("boom")) as get, \
            patch.object(g.time, "sleep"):
        assert g.geocode("Nowhereton") is None
        assert g.geocode("Nowhereton") is None
        assert get.call_count == 1


def test_haversine():
    d = g.haversine_mi(*g.COLORADO_TOWNS["boulder"], *g.COLORADO_TOWNS["denver"])
    assert 24 < d < 31
