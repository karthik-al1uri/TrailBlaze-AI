"""trail id migration: collisions, idempotency, pending sources, backfill. No network."""

import os
import uuid
from urllib.parse import urlparse

import pytest

from data_engineering.connectors import (
    cotrex_geometry, nps_rmnp_connector, osm_overpass_connector, usfs_connector,
)
from data_engineering.connectors.mongo_guard import is_local_mongo_uri
from data_engineering.migrations import add_trail_ids as mig
from data_engineering.trail_ids import make_record


@pytest.fixture
def db():
    pymongo = pytest.importorskip("pymongo")
    uri = os.environ.get("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
    if not is_local_mongo_uri(uri):
        pytest.skip("TEST_MONGO_URI is not local")
    client = pymongo.MongoClient(uri, serverSelectionTimeoutMS=1500)
    try:
        client.admin.command("ping")
    except Exception:
        pytest.skip(f"no local MongoDB at {urlparse(uri).hostname}")
    name = f"test_migration_{uuid.uuid4().hex[:8]}"
    d = client[name]
    d.trails.insert_many([
        {"name": "Columbine Trail", "source": "cotrex", "feature_id": "100", "manager": "Town"},
        {"name": "Columbine Trail", "source": "USFS", "manager": "Routt NF"},
        {"name": "Only Cotrex", "source": "cotrex", "feature_id": "101", "manager": "Town"},
        {"name": "Storm Pass Trail", "source": "OSM", "osm_id": "555"},
        {"name": "No Geometry OSM", "source": "OSM", "osm_id": "556"},
        {"name": "Bear Lake", "source": "NPS"},
    ])
    d.trail_centroids.insert_many([
        {"name": "Columbine Trail", "lat": 39.9, "lng": -105.5},            # COTREX (no source)
        {"name": "Only Cotrex", "lat": 39.0, "lng": -105.0},
        {"name": "No Geometry OSM", "lat": 38.0, "lng": -106.0, "source": "OSM"},
        {"name": "Bear Lake", "lat": 40.3, "lng": -105.6, "source": "USFS"},  # wrong source
    ])
    d.reviews.insert_many([{"trail_name": "Only Cotrex"}, {"trail_name": "Columbine Trail"},
                           {"trail_name": "Nope"}])
    d.itineraries.insert_one({"trails": [{"name": "Storm Pass Trail"}, {"name": "Columbine Trail"}]})
    yield d
    client.drop_database(name)
    client.close()


PATHS = [[[-105.0, 39.0], [-105.0, 39.01]]]


@pytest.fixture
def fetchers(monkeypatch):
    monkeypatch.setattr(cotrex_geometry, "fetch_records", lambda triples: {
        "cotrex:100": make_record("cotrex:100", "cotrex", "Columbine Trail", {"feature_id": "100"}, PATHS)})
    monkeypatch.setattr(usfs_connector, "fetch_trail_records", lambda: [
        make_record("usfs:1234", "USFS", "Columbine Trail", {"trail_nos": ["1234"]},
                    [[[-107.8, 37.5], [-107.8, 37.51]]])])
    monkeypatch.setattr(nps_rmnp_connector, "fetch_trail_records", lambda: [
        make_record("nps:77", "NPS", "Bear Lake", {"featureids": ["77"]}, PATHS)])
    monkeypatch.setattr(osm_overpass_connector, "fetch_records_by_ids", lambda ids: {
        "osm:555": make_record("osm:555", "OSM", "Storm Pass Trail", {"osm_id": "555"}, PATHS)})


def snapshot(db):
    return {c: sorted(db[c].find({}, {"_id": 0}), key=str)
            for c in ("trails", "trail_locations", "trail_geometry", "reviews", "itineraries")}


def test_collision_gets_distinct_ids_and_own_locations(db, fetchers):
    mig.run(db)
    cot = db.trails.find_one({"source": "cotrex", "name": "Columbine Trail"})
    usfs = db.trails.find_one({"source": "USFS", "name": "Columbine Trail"})
    assert cot["trail_id"] == "cotrex:100" and usfs["trail_id"] == "usfs:1234"
    lc = db.trail_locations.find_one({"trail_id": "cotrex:100"})
    lu = db.trail_locations.find_one({"trail_id": "usfs:1234"})
    assert lc["method"] == "own_paths" and lu["method"] == "own_paths"
    assert (lu["lat"], lu["lng"]) != (39.9, -105.5)  # never the COTREX centroid row
    assert abs(lu["lat"] - 37.505) < 0.01
    assert db.trail_geometry.count_documents({"trail_id": {"$in": ["cotrex:100", "usfs:1234"]}}) == 2


def test_cotrex_centroid_not_used_for_usfs_without_record(db, fetchers, monkeypatch):
    monkeypatch.setattr(usfs_connector, "fetch_trail_records", lambda: [])
    monkeypatch.setattr(nps_rmnp_connector, "fetch_trail_records", lambda: [])
    rep = mig.run(db)
    assert set(rep["pending"]) == {"usfs", "nps"}  # empty/partial fetch counts as failed
    usfs = db.trails.find_one({"source": "USFS"})
    assert usfs["trail_id"] == "usfs:n-columbine-trail"
    assert db.trail_locations.find_one({"trail_id": usfs["trail_id"]}) is None
    # NPS "Bear Lake" has only a USFS-sourced centroid: no row either
    assert db.trail_locations.find_one({"name": "Bear Lake"}) is None


def test_idempotent(db, fetchers):
    mig.run(db)
    first = snapshot(db)
    r2 = mig.run(db)
    assert snapshot(db) == first
    assert r2["geometry_old_deleted"] == 0
    ids = [t["trail_id"] for t in db.trails.find()]
    assert len(ids) == len(set(ids)) == db.trails.count_documents({})
    assert db.trail_locations.count_documents({}) == len(first["trail_locations"])


def test_osm_failure_is_pending_and_others_complete(db, fetchers, monkeypatch):
    def boom(ids):
        raise osm_overpass_connector.OverpassError("at capacity")
    monkeypatch.setattr(osm_overpass_connector, "fetch_records_by_ids", boom)
    rep = mig.run(db)
    assert list(rep["pending"]) == ["osm"]
    assert db.trail_locations.find_one({"trail_id": "usfs:1234"})["method"] == "own_paths"
    storm = db.trail_locations.find_one({"trail_id": "osm:555"})
    assert storm is None  # no OSM centroid for it, and COTREX/USFS ones are not borrowed
    nogeo = db.trail_locations.find_one({"trail_id": "osm:556"})
    assert nogeo["method"] == "name_centroid" and nogeo["lat"] == 38.0
    assert db.trails.find_one({"osm_id": "555"})["trail_id"] == "osm:555"
    # later re-run fills it in
    monkeypatch.setattr(osm_overpass_connector, "fetch_records_by_ids", lambda ids: {
        "osm:555": make_record("osm:555", "OSM", "Storm Pass Trail", {"osm_id": "555"}, PATHS)})
    rep = mig.run(db)
    assert rep["pending"] == {}
    assert db.trail_locations.find_one({"trail_id": "osm:555"})["method"] == "own_paths"


def test_backfill_unique_and_ambiguous(db, fetchers):
    rep = mig.run(db)
    assert db.reviews.find_one({"trail_name": "Only Cotrex"})["trail_id"] == "cotrex:101"
    amb = db.reviews.find_one({"trail_name": "Columbine Trail"})
    assert "trail_id" not in amb
    assert rep["backfill"]["reviews"] == {"set": 1, "ambiguous": 1, "unmatched": 1}
    its = db.itineraries.find_one()["trails"]
    assert its[0]["trail_id"] == "osm:555" and "trail_id" not in its[1]
    assert rep["backfill"]["itineraries.trails"] == {"set": 1, "ambiguous": 1, "unmatched": 0}


def test_old_geometry_cache_replaced(db, fetchers):
    db.trail_geometry.create_index("query_name", unique=True)
    db.trail_geometry.insert_one({"query_name": "x", "paths": []})
    rep = mig.run(db)
    assert rep["geometry_old_deleted"] == 1
    assert "query_name_1" not in db.trail_geometry.index_information()


def test_usfs_id_change_on_rerun(db, fetchers, monkeypatch):
    db.conditions.insert_one({"trail_name": "Columbine Trail", "x": 1})
    db.trails.delete_many({"source": "cotrex", "name": "Columbine Trail"})  # make USFS name unique
    db.reviews.delete_many({"trail_name": "Columbine Trail"})
    db.reviews.insert_one({"trail_name": "Columbine Trail"})
    db.itineraries.insert_one({"trails": [{"name": "Columbine Trail"}]})
    good = lambda: [make_record("usfs:1234", "USFS", "Columbine Trail", {"trail_nos": ["1234"]},
                                [[[-107.8, 37.5], [-107.8, 37.51]]])]
    monkeypatch.setattr(usfs_connector, "fetch_trail_records", lambda: [])  # fails
    rep = mig.run(db)
    old = "usfs:n-columbine-trail"
    assert "usfs" in rep["pending"]
    assert db.trails.find_one({"source": "USFS"})["trail_id"] == old
    assert db.reviews.find_one({"trail_name": "Columbine Trail"})["trail_id"] == old
    assert db.conditions.find_one({"trail_name": "Columbine Trail"})["trail_id"] == old

    monkeypatch.setattr(usfs_connector, "fetch_trail_records", good)
    mig.run(db)
    new = "usfs:1234"
    assert db.trails.find_one({"source": "USFS"})["trail_id"] == new
    assert db.trails.find_one({"source": "USFS"})["legacy_trail_ids"] == [old]
    for c in (db.trail_locations, db.trail_geometry):
        assert c.count_documents({"trail_id": old}) == 0
        assert c.count_documents({"trail_id": new}) == 1
    assert db.reviews.find_one({"trail_name": "Columbine Trail"})["trail_id"] == new
    assert db.conditions.find_one({"trail_name": "Columbine Trail"})["trail_id"] == new
    assert any(t.get("trail_id") == new for i in db.itineraries.find() for t in i["trails"])
    assert db.itineraries.count_documents({"trails.trail_id": old}) == 0

    snap = snapshot(db)
    mig.run(db)
    assert snapshot(db) == snap


def test_backfill_clears_stale_id_when_ambiguous_or_unmatched(db, fetchers):
    db.reviews.insert_one({"trail_name": "Columbine Trail", "trail_id": "stale:1"})
    db.reviews.insert_one({"trail_name": "Gone Trail", "trail_id": "stale:2"})
    db.itineraries.insert_one({"trails": [{"name": "Columbine Trail", "trail_id": "stale:1"},
                                          {"name": "Gone Trail", "trail_id": "stale:2"}]})
    mig.run(db)
    assert db.reviews.count_documents({"trail_id": {"$in": ["stale:1", "stale:2"]}}) == 0
    assert db.itineraries.count_documents({"trails.trail_id": {"$in": ["stale:1", "stale:2"]}}) == 0


def test_legacy_trail_ids_recorded_kept_and_never_current(db, fetchers):
    db.trails.update_one({"source": "USFS"}, {"$set": {"trail_id": "usfs:n-old-a"}})
    db.trails.update_one({"feature_id": "101"}, {"$set": {"trail_id": "cotrex:wrong",
                                                          "legacy_trail_ids": ["cotrex:older"]}})
    db.trails.update_one({"osm_id": "555"}, {"$set": {"trail_id": "osm:555",
                                                      "legacy_trail_ids": ["osm:555", "osm:x"]}})
    db.trails.create_index("legacy_trail_ids")
    rep = mig.run(db)
    usfs = db.trails.find_one({"source": "USFS", "name": "Columbine Trail"})
    assert usfs["trail_id"] == "usfs:1234" and usfs["legacy_trail_ids"] == ["usfs:n-old-a"]
    cot = db.trails.find_one({"feature_id": "101"})
    assert cot["trail_id"] == "cotrex:101"
    assert cot["legacy_trail_ids"] == ["cotrex:older", "cotrex:wrong"]  # existing kept
    osm = db.trails.find_one({"osm_id": "555"})
    assert osm["legacy_trail_ids"] == ["osm:x"]  # current id removed
    assert rep["legacy_ids_added"] == 2
    snap = snapshot(db)
    mig.run(db)
    assert snapshot(db) == snap
    for t in db.trails.find():
        assert t["trail_id"] not in t.get("legacy_trail_ids", [])
