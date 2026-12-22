import pytest

from ai.rag.rebuild_index import (
    OUTCOME_LOCATION, OUTCOME_NONE, OUTCOME_OWN,
    _trail_to_document, _trail_to_text, build_location_lookup,
    resolve_coordinates, summarize,
)

LOCATIONS = build_location_lookup([
    {"trail_id": "cotrex:1", "lat": 39.1, "lng": -105.2, "method": "geometry"},
    {"trail_id": "usfs:9", "lat": 38.0, "lng": -106.0, "method": "usfs_geom"},
    {"trail_id": "nps:3", "lat": None, "lng": None, "method": "x"},
])
COTREX = {"trail_id": "cotrex:1", "name": "Columbine Trail", "source": "cotrex"}
USFS = {"trail_id": "usfs:9", "name": "Columbine Trail", "source": "USFS"}


def test_same_name_trails_get_own_coords():
    assert resolve_coordinates(COTREX, LOCATIONS) == (39.1, -105.2, OUTCOME_LOCATION, "geometry")
    assert resolve_coordinates(USFS, LOCATIONS) == (38.0, -106.0, OUTCOME_LOCATION, "usfs_geom")
    md = _trail_to_document(USFS, LOCATIONS).metadata
    assert (md["lat"], md["lng"], md["trail_id"]) == (38.0, -106.0, "usfs:9")


def test_missing_location_is_none():
    for t in ({"trail_id": "osm:7", "name": "Nope", "source": "OSM"},
              {"trail_id": "nps:3", "name": "Bear Peak", "source": "NPS"}):
        assert resolve_coordinates(t, LOCATIONS) == (None, None, OUTCOME_NONE, None)
        md = _trail_to_document(t, LOCATIONS).metadata
        assert md["lat"] is None and md["lng"] is None


def test_own_coords_win():
    t = {**USFS, "lat": 1.0, "lng": 2.0}
    assert resolve_coordinates(t, LOCATIONS) == (1.0, 2.0, OUTCOME_OWN, OUTCOME_OWN)
    md = _trail_to_document(t, LOCATIONS).metadata
    assert (md["lat"], md["lng"]) == (1.0, 2.0)


def test_missing_trail_id_fails():
    with pytest.raises(ValueError):
        _trail_to_document({"name": "X", "source": "OSM"}, LOCATIONS)


def test_summary_counts_and_methods():
    trails = [COTREX, USFS, {"trail_id": "osm:7", "name": "N", "source": "OSM"}]
    s = summarize(trails, [resolve_coordinates(t, LOCATIONS) for t in trails])
    assert s["cotrex"] == {"trails": 1, "with_coords": 1, "without_coords": 0, "methods": {"geometry": 1}}
    assert s["OSM"]["without_coords"] == 1


def test_text_excludes_trail_id():
    assert _trail_to_text({**COTREX, "difficulty": "easy"}) == "Columbine Trail easy"
