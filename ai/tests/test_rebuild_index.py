import sys

import pytest

from ai.rag.rebuild_index import (
    OUTCOME_LOCATION, OUTCOME_NONE, OUTCOME_OWN,
    _trail_to_document, _trail_to_text, apply_overlay, build_location_lookup,
    build_metrics_lookup, count_changes, resolve_coordinates, summarize,
)
from ai.rag import rebuild_index as ri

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


# --- Stage 4.5a overlay (trail_metrics corrections) ---------------------------------------------

FIXED = "Arapaho & Roosevelt NF"
TRAILS = [
    {"trail_id": "usfs:9", "name": "Greyrock", "source": "USFS", "manager": "Wrong NF", "region": "Old",
     "length_miles": 1.0, "elevation_gain_ft": 10, "difficulty": "easy"},
    {"trail_id": "osm:1", "name": "Gone Trail", "source": "OSM", "manager": "X", "length_miles": 2.0},
    {"trail_id": "osm:2", "name": "Plain Trail", "source": "OSM", "manager": "Y", "length_miles": 3.0},
]
METRICS = build_metrics_lookup([
    {"trail_id": "usfs:9", "manager_fix": FIXED, "length_mi": 4.5, "length_primary": "mapped",
     "elevation_gain_ft": 900, "elevation_gain_source": "computed"},
    {"trail_id": "osm:1", "exclude_from_map": True},
])


def test_overlay_puts_fixed_values_in_text_and_metadata():
    kept, excluded = apply_overlay([dict(t) for t in TRAILS], METRICS)
    assert excluded == 1 and [t["trail_id"] for t in kept] == ["usfs:9", "osm:2"]
    doc = _trail_to_document(kept[0], LOCATIONS, METRICS)
    assert FIXED in doc.page_content and "Wrong NF" not in doc.page_content
    assert "4.5mi" in doc.page_content and "900ft elevation" in doc.page_content
    md = doc.metadata
    assert md["manager"] == FIXED and md["distance_miles"] == 4.5 and md["elevation_gain_ft"] == 900
    plain = _trail_to_document(kept[1], LOCATIONS, METRICS).metadata
    assert plain["manager"] == "Y" and plain["distance_miles"] == 3.0


def test_region_follows_fixed_manager_when_known():
    blm = "BLM Gunnison Field Office"
    t = {"trail_id": "osm:5", "name": "T", "source": "OSM", "manager": "Z", "region": "Old"}
    kept, _ = apply_overlay([t], build_metrics_lookup([{"trail_id": "osm:5", "manager_fix": blm}]))
    assert kept[0]["manager"] == blm and kept[0]["region"].startswith("Central Colorado high country")


def test_location_fix_wins():
    m = build_metrics_lookup([{"trail_id": "cotrex:1", "location_fix": {"lat": 40.5, "lng": -105.5}}])
    assert resolve_coordinates(COTREX, LOCATIONS, m)[:2] == (40.5, -105.5)
    assert resolve_coordinates(COTREX, LOCATIONS)[:2] == (39.1, -105.2)


def test_count_changes():
    kept, _ = apply_overlay([dict(t) for t in TRAILS], METRICS)
    docs = [_trail_to_document(t, LOCATIONS, METRICS) for t in kept]
    current = {
        "usfs:9": {"manager": "Wrong NF", "distance_miles": 1.0, "elevation_gain_ft": 10, "region": "Old"},
        "osm:2": {"manager": "Y", "distance_miles": 3.0, "elevation_gain_ft": None, "region": ""},
        "osm:1": {"manager": "X"},
    }
    ch = count_changes(docs, current)
    assert (ch["manager"], ch["length"], ch["gain"], ch["new"], ch["dropped"]) == (1, 1, 1, 0, 1)


class _FakeDb:
    def __init__(self, data):
        self.data = data

    def __getattr__(self, name):
        rows = self.data.get(name, [])
        return type("C", (), {"find": lambda _s, q=None, proj=None: [dict(r) for r in rows]})()


class _FakeClient:
    def __init__(self, *a, **k):
        pass

    def __getitem__(self, name):
        return _FakeDb({"trails": TRAILS, "trail_metrics": [
            {"trail_id": "usfs:9", "manager_fix": FIXED}, {"trail_id": "osm:1", "exclude_from_map": True}],
            "trail_locations": []})

    def close(self):
        pass


def test_dry_run_calls_no_openai_and_writes_nothing(monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(ri, "load_dotenv", lambda *a, **k: None)
    monkeypatch.setattr(ri, "MongoClient", _FakeClient)
    monkeypatch.setattr(ri, "INDEX_DIR", str(tmp_path / "idx"))
    monkeypatch.setenv("MONGO_URI", "mongodb://127.0.0.1:27017")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    def boom(*a, **k):
        raise AssertionError("OpenAI/FAISS must not be used in a dry run")
    monkeypatch.setattr(ri, "_get_embeddings", boom)
    monkeypatch.setattr(ri.FAISS, "from_documents", boom)
    monkeypatch.setattr(ri.FAISS, "save_local", boom)
    monkeypatch.setattr(sys, "argv", ["rebuild_index", "--dry-run"])
    ri.main()
    out = capsys.readouterr().out
    assert "1 trails excluded" in out and "2 kept" in out and "Dry run: 2 documents" in out
    assert not (tmp_path / "idx").exists() and list(tmp_path.iterdir()) == []
