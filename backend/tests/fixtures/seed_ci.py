"""Seed a small, deterministic MongoDB dataset for CI and offline test runs.

    MONGO_DB_NAME=trailblaze_ci python -m backend.tests.fixtures.seed_ci

Loads ci_seed.json (a read-only sample of real documents: trails from
cotrex/USFS/OSM/NPS, trail_locations, trailheads, reviews, conditions) into the
database named by MONGO_DB_NAME. Existing copies of those collections in that
database are replaced, so the script is idempotent.

Refuses to run unless MONGO_DB_NAME ends with `_ci` or `_test` and the URI
(MONGO_URI, default mongodb://127.0.0.1:27017) is a single local host.
"""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

from bson import json_util
from pymongo import MongoClient

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
_ALLOWED_SUFFIXES = ("_ci", "_test")
_FIXTURE = Path(__file__).with_name("ci_seed.json")
_DEFAULT_URI = "mongodb://127.0.0.1:27017"


def check_target(uri: str, db_name: str) -> None:
    """Raise SystemExit unless the target is a local throwaway database."""
    if not db_name.endswith(_ALLOWED_SUFFIXES):
        raise SystemExit(
            f"Refusing to seed database {db_name!r}: MONGO_DB_NAME must end with "
            "'_ci' or '_test'."
        )
    parsed = urlparse(uri)
    if parsed.scheme != "mongodb" or "," in parsed.netloc or parsed.hostname not in _LOCAL_HOSTS:
        raise SystemExit(
            "Refusing to seed: MONGO_URI must be a single-host mongodb:// URI on "
            f"localhost (got host {parsed.hostname!r})."
        )


def seed(uri: str, db_name: str) -> dict:
    check_target(uri, db_name)
    data = json_util.loads(_FIXTURE.read_text())
    client = MongoClient(uri, serverSelectionTimeoutMS=5000)
    try:
        db = client[db_name]
        counts = {}
        for name, docs in data.items():
            db[name].drop()
            if docs:
                db[name].insert_many(docs)
            counts[name] = len(docs)
        db.trails.create_index("trail_id")
        db.trail_locations.create_index("trail_id")
        db.reviews.create_index("trail_id")
        db.conditions.create_index("trail_id")
        db.trail_geometry.create_index("trail_id", unique=True)
        return counts
    finally:
        client.close()


def main() -> int:
    uri = os.environ.get("MONGO_URI") or _DEFAULT_URI
    db_name = os.environ.get("MONGO_DB_NAME", "")
    counts = seed(uri, db_name)
    print(f"Seeded {db_name}: " + ", ".join(f"{k}={v}" for k, v in counts.items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
