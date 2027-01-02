"""Stage 4.5a: primary length, Naismith time, smoothed gain, bad-data rules (offline)."""

import pytest

from data_engineering.quality import metrics
from data_engineering.quality.bad_data_step import usfs_manager_checks, _neighbour_vote
from data_engineering.quality.forests import forest_at


def test_naismith_matches_the_frontend_rule():
    # 5 km/h plus 1 h per 600 m: 3.107 mi = 5 km = 60 min; 1968.5 ft = 600 m = 60 min
    assert metrics.naismith_minutes(3.10686, 0) == 60
    assert metrics.naismith_minutes(3.10686, 1968.5) == 120
    assert metrics.naismith_minutes(0, 100) is None
    assert metrics.naismith_minutes(None, 100) is None
    assert metrics.naismith_minutes(1.0, -50) == metrics.naismith_minutes(1.0, 0)


def test_choose_length_rule_boundaries():
    assert metrics.choose_length(10.0, 12.4) == {"length_primary": "listed", "length_mi": 10.0}
    assert metrics.choose_length(10.0, 12.6) == {"length_primary": "mapped", "length_mi": 12.6}
    assert metrics.choose_length(10.0, 7.4) == {"length_primary": "mapped", "length_mi": 7.4}
    assert metrics.choose_length(None, 3.456) == {"length_primary": "mapped", "length_mi": 3.46}
    assert metrics.choose_length(0, 3.0)["length_primary"] == "mapped"
    assert metrics.choose_length(2.0, None) == {"length_primary": "listed", "length_mi": 2.0}
    assert metrics.choose_length(None, None) == {"length_primary": None, "length_mi": None}


def test_smoothed_gain_ignores_noise_and_counts_real_climbs():
    flat_noise = [1000, 1001.5, 999.5, 1001, 1000, 1001.2, 999.8] * 5
    assert metrics.smoothed_gain_ft(flat_noise) == 0
    climb = [1000 + 10 * i for i in range(11)]  # +100 m
    assert metrics.smoothed_gain_ft(climb) == pytest.approx(100 * metrics.M_TO_FT, rel=0.12)
    down = list(reversed(climb))
    assert metrics.smoothed_gain_ft(down) == 0
    # up 50 m, down 50 m, up 50 m: both climbs count
    up_down_up = [0, 25, 50, 25, 0, 25, 50]
    assert metrics.smoothed_gain_ft(up_down_up) >= 35 * metrics.M_TO_FT


def test_smoothed_gain_handles_gaps_and_short_input():
    assert metrics.smoothed_gain_ft([5.0]) is None
    assert metrics.smoothed_gain_ft([None, None]) is None
    assert metrics.smoothed_gain_ft([0, None, 30, float("nan"), 60]) > 0


def test_short_geometry_royal_arch_case():
    # OSM "Royal Arch Trail": mapped 0.18, listed 0.18, one way, destination-style name
    assert metrics.is_short_geometry(source="OSM", name="Royal Arch Trail", mapped_mi=0.177,
                                     listed_mi=0.18, longer_namesake_nearby=False) == "osm_fragment"


@pytest.mark.parametrize("source,name,mapped,listed,namesake,expected", [
    ("OSM", "Bear Lake Spur", 0.1, 0.1, False, None),            # minor-connector word
    ("OSM", "Mesa Access Trail", 0.1, 0.1, False, None),
    ("OSM", "Royal Arch Trail", 0.5, 0.5, False, None),          # not short
    ("OSM", "Royal Arch Trail", 0.1, 4.0, False, None),          # listed says long: not "both tiny"
    ("cotrex", "Bunker Trail", 0.19, 0.2, False, None),          # agency segment: believed
    ("USFS", "BIG TRAIL", 0.2, 0.2, False, None),
    ("cotrex", "Bunker Trail", 0.19, 0.2, True, "namesake"),     # a 1+ mi namesake is near
    ("OSM", "Colorado", 0.1, None, False, None),                 # not a trail-style name
    ("OSM", "Cub Lake Trail", 0.05, None, False, "osm_fragment"),
])
def test_short_geometry_rules(source, name, mapped, listed, namesake, expected):
    assert metrics.is_short_geometry(source=source, name=name, mapped_mi=mapped, listed_mi=listed,
                                     longer_namesake_nearby=namesake) == expected


def test_compose_hides_numbers_for_short_geometry():
    out = metrics.compose({"listed_length_mi": 0.18, "mapped_length_mi": 0.177, "flags": ["short_geometry"],
                           "elevation_gain_ft_computed": 12})
    assert out["low_confidence"] is True and "short_geometry" in out["low_confidence_reasons"]
    assert set(out["hidden_fields"]) >= {"length", "elevation", "time"}
    assert out["est_time_min"] is None and out["exclude_from_map"] is False


def test_compose_time_never_uses_broken_listed_length():
    # listed 12.3 is fine; a broken listed 1.0 against mapped 6.0 is replaced by the mapped length
    ok = metrics.compose({"listed_length_mi": 12.3, "mapped_length_mi": 12.38})
    assert ok["length_primary"] == "listed" and ok["length_mi"] == 12.3
    broken = metrics.compose({"listed_length_mi": 1.0, "mapped_length_mi": 6.0, "elevation_gain_ft_computed": 0})
    assert broken["length_primary"] == "mapped" and broken["length_mi"] == 6.0
    assert broken["est_time_min"] == metrics.naismith_minutes(6.0, 0)


def test_compose_gain_prefers_computed_then_listed():
    assert metrics.compose({"mapped_length_mi": 2, "elevation_gain_ft_computed": 300,
                            "listed_elevation_gain_ft": 100})["elevation_gain_source"] == "computed"
    assert metrics.compose({"mapped_length_mi": 2, "listed_elevation_gain_ft": 100})["elevation_gain_ft"] == 100
    none = metrics.compose({"mapped_length_mi": 2})
    assert none["elevation_gain_ft"] is None and none["elevation_gain_source"] is None


def test_compose_flags_exclude_from_map_and_manager():
    out = metrics.compose({"flags": ["outside_colorado"], "mapped_length_mi": 3.0})
    assert out["exclude_from_map"] is True and out["hidden_fields"] == []  # lengths stay valid
    hidden = metrics.compose({"suspect_manager": True, "manager_fix": None})
    assert "manager" in hidden["hidden_fields"] and hidden["low_confidence"] is True
    fixed = metrics.compose({"suspect_manager": True, "manager_fix": "Roosevelt"})
    assert fixed["hidden_fields"] == [] and fixed["low_confidence"] is False


def test_in_colorado_bounds():
    assert metrics.in_colorado(39.7, -105.0)
    assert not metrics.in_colorado(42.7, -71.2)     # Massachusetts ("ADT - Colorado B")
    assert not metrics.in_colorado(39.7, -112.0)


SQUARE_A = [[[-106.0, 40.0], [-105.0, 40.0], [-105.0, 41.0], [-106.0, 41.0], [-106.0, 40.0]]]
HOLE = [[-105.6, 40.4], [-105.4, 40.4], [-105.4, 40.6], [-105.6, 40.6], [-105.6, 40.4]]
FORESTS = [{"name": "A", "app_name": "Arapaho & Roosevelt NF", "rings": SQUARE_A + [HOLE]},
           {"name": "B", "app_name": "Pike & San Isabel NF",
            "rings": [[[-105.0, 40.0], [-104.0, 40.0], [-104.0, 41.0], [-105.0, 41.0], [-105.0, 40.0]]]}]


def test_forest_at_point_in_polygon_with_hole():
    assert forest_at(FORESTS, 40.7, -105.3) == "Arapaho & Roosevelt NF"
    assert forest_at(FORESTS, 40.5, -105.5) is None      # inside the hole
    assert forest_at(FORESTS, 40.5, -104.5) == "Pike & San Isabel NF"
    assert forest_at(FORESTS, 39.0, -105.3) is None


def test_manager_fix_from_forest_boundary_greyrock_case():
    rows = [{"trail_id": "usfs:946", "manager": "Rio Grande NF", "lat": 40.7, "lng": -105.29},
            {"trail_id": "usfs:ok", "manager": "Arapaho & Roosevelt NF", "lat": 40.8, "lng": -105.7},
            {"trail_id": "usfs:out", "manager": "Rio Grande NF", "lat": 30.0, "lng": -105.0}]
    out = usfs_manager_checks(rows, FORESTS)
    assert out["usfs:946"]["fix"] == "Arapaho & Roosevelt NF"
    assert "usfs:ok" not in out and "usfs:out" not in out   # unknown place: no guess


def test_neighbour_vote_fallback():
    rows = [{"trail_id": f"n{i}", "manager": "Routt NF", "lat": 40.0 + i * 0.01, "lng": -106.0} for i in range(20)]
    rows.append({"trail_id": "odd", "manager": "San Juan NF", "lat": 40.05, "lng": -106.0})
    out = _neighbour_vote(rows)
    assert out["odd"]["fix"] == "Routt NF" and len(out) == 1


def test_primary_length_follows_the_kept_cluster():
    # Mesa Trail case: listed 0.7, both clusters summed 3.98 (mapped wins), kept cluster 0.72 (listed wins)
    assert metrics.choose_length(0.7, 3.98) == {"length_primary": "mapped", "length_mi": 3.98}
    assert metrics.choose_length(0.7, 0.72) == {"length_primary": "listed", "length_mi": 0.7}
    out = metrics.compose({"listed_length_mi": 0.7, "mapped_length_mi": 0.72, "flags": ["merged_same_name"]})
    assert out["length_mi"] == 0.7 and out["est_time_min"] == metrics.naismith_minutes(0.7, None)
    assert out["low_confidence"] and "merged_same_name" in out["low_confidence_reasons"]
    assert out["hidden_fields"] == []
