from ai.rag.rebuild_index import (
    OUTCOME_COLLISION, OUTCOME_MATCHED, OUTCOME_NONE, OUTCOME_OWN,
    _trail_to_document, build_centroid_lookup, resolve_coordinates, summarize,
)

CENTROIDS = build_centroid_lookup([
    {"name": "Columbine Trail", "lat": 39.1, "lng": -105.2},  # COTREX (no source)
    {"name": "Bear Peak", "lat": 40.0, "lng": -105.3, "source": "NPS"},
])


def test_cotrex_trail_gets_coords():
    t = {"name": "Columbine Trail", "source": "cotrex"}
    assert resolve_coordinates(t, CENTROIDS) == (39.1, -105.2, OUTCOME_MATCHED)
    md = _trail_to_document(t, CENTROIDS).metadata
    assert (md["lat"], md["lng"]) == (39.1, -105.2)


def test_collision_leaves_empty():
    t = {"name": "Columbine Trail", "source": "USFS"}
    assert resolve_coordinates(t, CENTROIDS) == (None, None, OUTCOME_COLLISION)
    md = _trail_to_document(t, CENTROIDS).metadata
    assert md["lat"] is None and md["lng"] is None
    assert summarize([t], [OUTCOME_COLLISION])["USFS"]["collisions"] == 1


def test_case_insensitive():
    for src in ("NPS", "nps"):
        assert resolve_coordinates({"name": "Bear Peak", "source": src}, CENTROIDS)[2] == OUTCOME_MATCHED


def test_no_centroid():
    assert resolve_coordinates({"name": "Nope", "source": "OSM"}, CENTROIDS) == (None, None, OUTCOME_NONE)


def test_own_coords_win():
    t = {"name": "Columbine Trail", "source": "USFS", "lat": 1.0, "lng": 2.0}
    assert resolve_coordinates(t, CENTROIDS) == (1.0, 2.0, OUTCOME_OWN)
    md = _trail_to_document(t, CENTROIDS).metadata
    assert (md["lat"], md["lng"]) == (1.0, 2.0)
