"""Pytest configuration for backend tests.

The backend tests read and write MongoDB, so they must only ever reach a
local database: by default the container from the repository's
docker-compose.yml (`docker compose up -d --wait`).

The URI comes from the test-only setting TEST_MONGO_URI (default
mongodb://127.0.0.1:27017), never from ai/.env. It is written into
MONGO_URI before any backend module is imported, so backend/app/config.py
does not load ai/.env for it, and no module overrides it (load_dotenv is
never called with override=True). Non-local hosts are refused.
"""

import os
import sys
from urllib.parse import urlparse

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}

TEST_MONGO_URI = os.environ.get("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
TEST_MONGO_DB_NAME = os.environ.get("TEST_MONGO_DB_NAME", "trailblaze")

_parsed = urlparse(TEST_MONGO_URI)
if _parsed.scheme != "mongodb" or "," in _parsed.netloc or _parsed.hostname not in _LOCAL_HOSTS:
    raise pytest.UsageError(
        "TEST_MONGO_URI must be a single-host mongodb:// URI on localhost; "
        f"refusing to run backend tests against host {_parsed.hostname!r}."
    )

os.environ["MONGO_URI"] = TEST_MONGO_URI
os.environ["MONGO_DB_NAME"] = TEST_MONGO_DB_NAME

# Fail fast if backend settings were somehow created before this file ran.
from backend.app.config import settings  # noqa: E402

if settings.MONGO_URI != TEST_MONGO_URI:
    raise pytest.UsageError(
        "backend settings were loaded before backend/conftest.py and do not "
        "point at TEST_MONGO_URI; refusing to run backend tests."
    )
