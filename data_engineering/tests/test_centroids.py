"""Loaders must never overwrite an existing trail centroid (first writer wins)."""

import os
import uuid
from urllib.parse import urlparse

import pytest

from data_engineering.connectors.centroids import centroid_upsert
from data_engineering.connectors.mongo_guard import is_local_mongo_uri


def test_centroid_upsert_only_sets_on_insert():
    op = centroid_upsert("Mesa Trail", 39.95, -105.28, "USFS")
    assert op._filter == {"name": "Mesa Trail"}
    assert set(op._doc) == {"$setOnInsert"}  # no $set, so never overwrites
    assert op._upsert is True


def _local_db():
    """A throwaway database on the local test MongoDB, or skip."""
    pymongo = pytest.importorskip("pymongo")
    uri = os.environ.get("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
    if not is_local_mongo_uri(uri):
        pytest.skip("TEST_MONGO_URI is not local")
    client = pymongo.MongoClient(uri, serverSelectionTimeoutMS=1500)
    try:
        client.admin.command("ping")
    except Exception:
        pytest.skip(f"no local MongoDB at {urlparse(uri).hostname}")
    return client, f"test_centroids_{uuid.uuid4().hex[:8]}"


def test_cotrex_centroid_is_not_overwritten_by_usfs_trail_with_same_name():
    client, db_name = _local_db()
    coll = client[db_name]["trail_centroids"]
    try:
        coll.create_index("name", unique=True)  # same as production
        coll.insert_one({"name": "Columbine Trail", "lat": 39.9, "lng": -105.5})  # COTREX

        coll.bulk_write([
            centroid_upsert("Columbine Trail", 37.5, -107.8, "USFS"),   # same name
            centroid_upsert("Mount Massive Trail", 39.19, -106.47, "USFS"),  # new name
        ])

        kept = coll.find_one({"name": "Columbine Trail"}, {"_id": 0})
        assert kept == {"name": "Columbine Trail", "lat": 39.9, "lng": -105.5}
        added = coll.find_one({"name": "Mount Massive Trail"}, {"_id": 0})
        assert added == {"name": "Mount Massive Trail", "lat": 39.19, "lng": -106.47, "source": "USFS"}
    finally:
        client.drop_database(db_name)
        client.close()
