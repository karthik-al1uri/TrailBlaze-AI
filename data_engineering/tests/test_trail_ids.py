"""trail_ids: slug, id builders, uniqueness resolver, geometry helpers."""

import pytest

from data_engineering import trail_ids as t


def test_slug():
    assert t.slug("  Mt. Élbert -- Trail #1 ") == "mt-elbert-trail-1"
    assert t.slug("A/B") == "a-b"
    assert t.slug("") == ""


def test_cotrex_and_osm_ids():
    assert t.cotrex_trail_id("28996873") == "cotrex:28996873"
    assert t.osm_trail_id(123) == "osm:123"
    assert t.osm_trail_id(123, "relation") == "osm:r123"


def test_usfs_ids_rules():
    ids = t.usfs_trail_ids({
        "Alpha": {"667"},              # unique single number
        "Beta": {"100"},               # number shared with Gamma
        "Gamma": {"100"},
        "Delta": {"200", "201"},       # two numbers -> ambiguous
        "Echo": set(),                 # none
        "Foxtrot Trail": {" "},        # blank counts as none
    })
    assert ids["Alpha"] == "usfs:667"
    assert ids["Beta"] == "usfs:100-beta"
    assert ids["Gamma"] == "usfs:100-gamma"
    assert ids["Delta"] == "usfs:200-delta"
    assert ids["Echo"] == "usfs:n-echo"
    assert ids["Foxtrot Trail"] == "usfs:n-foxtrot-trail"


def test_usfs_number_on_ambiguous_trail_blocks_unique_use():
    ids = t.usfs_trail_ids({"A": {"1"}, "B": {"1", "2"}})
    assert ids["A"] == "usfs:1-a"


def test_nps_ids_rules():
    ids = t.nps_trail_ids({
        "Alpha": ["F1"], "Beta": ["F2", "F2"], "Gamma": ["F3", "F4"],
        "Delta": ["F5"], "Epsilon": ["F5"], "Zeta": [None, ""],
    })
    assert ids["Alpha"] == "nps:F1"
    assert ids["Beta"] == "nps:F2"            # same id repeated is one distinct id
    assert ids["Gamma"] == "nps:n-gamma"
    assert ids["Delta"] == "nps:n-delta"
    assert ids["Epsilon"] == "nps:n-epsilon"
    assert ids["Zeta"] == "nps:n-zeta"


def test_resolve_duplicates_deterministic():
    assert t.resolve_duplicates(["a", "b", "a", "a", "b"]) == ["a", "b", "a-2", "a-3", "b-2"]
    assert t.resolve_duplicates(["a", "a", "a-2"]) == ["a", "a-3", "a-2"]
    assert t.resolve_duplicates(["x"]) == ["x"]


def test_round_paths_and_empty():
    assert t.round_paths([[[-105.123456789, 40.1234567]], []]) == [[[-105.12346, 40.12346]]]


def test_centroid_is_midpoint_along_path():
    # straight line along the equator: midpoint is the middle
    lat, lng = t.centroid_from_paths([[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]]])
    assert lat == 0.0 and lng == pytest.approx(1.0, abs=1e-4)
    # two paths, the longer one holds the midpoint
    lat, lng = t.centroid_from_paths([[[0.0, 0.0], [0.1, 0.0]], [[5.0, 0.0], [6.0, 0.0]]])
    assert 5.0 < lng < 6.0


def test_centroid_degenerate():
    assert t.centroid_from_paths([]) is None
    assert t.centroid_from_paths([[]]) is None
    assert t.centroid_from_paths([[[-105.0, 40.0]]]) == (40.0, -105.0)


def test_make_record_shape():
    rec = t.make_record("usfs:1", "USFS", "X", {"trail_nos": ["1"]},
                        [[[-105.000004, 40.0], [-105.0, 40.01]]])
    assert set(rec) == {"trail_id", "source", "name", "source_ids", "centroid", "paths", "length_mi"}
    assert rec["paths"][0][0] == [-105.0, 40.0]
    assert rec["length_mi"] == pytest.approx(0.69, abs=0.02)
    assert rec["centroid"] is not None
