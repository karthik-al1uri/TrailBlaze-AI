"""Tests for the loaders' local-only MongoDB guard and the load_all entry point."""

import pytest

from data_engineering.connectors.mongo_guard import check_mongo_uri, is_local_mongo_uri
from data_engineering.load_all import parse_sources


@pytest.mark.parametrize("uri", [
    "mongodb://127.0.0.1:27017",
    "mongodb://localhost:27017/trailblaze",
])
def test_local_uris_are_accepted(uri):
    assert is_local_mongo_uri(uri)
    check_mongo_uri(uri)  # does not exit


@pytest.mark.parametrize("uri", [
    "mongodb+srv://user:s3cr3tpw@cluster0.example.mongodb.net/",
    "mongodb://db.example.com:27017",
    "mongodb://127.0.0.1:27017,10.0.0.2:27017",
    "",
])
def test_remote_uris_are_refused(uri):
    assert not is_local_mongo_uri(uri)
    with pytest.raises(SystemExit) as exc:
        check_mongo_uri(uri)
    assert "s3cr3tpw" not in str(exc.value)  # never echoes credentials


def test_allow_remote_overrides():
    check_mongo_uri("mongodb+srv://user:s3cr3tpw@cluster0.example.mongodb.net/", allow_remote=True)


def test_sources_run_in_fixed_order():
    assert parse_sources("osm,usfs,nps") == ["nps", "usfs", "osm"]
    assert parse_sources("OSM") == ["osm"]
    with pytest.raises(SystemExit):
        parse_sources("usfs,alltrails")
