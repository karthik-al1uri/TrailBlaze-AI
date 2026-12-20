"""Pytest configuration for backend tests.

The backend tests read and write MongoDB, so they must only ever reach a
local database: by default the container from the repository's
docker-compose.yml (`docker compose up -d --wait`).

The URI comes from the test-only setting TEST_MONGO_URI (default
mongodb://127.0.0.1:27017), taken from the environment or from the
TEST_* keys of the root .env, never from MONGO_URI. It is written into
MONGO_URI before any backend module is imported, and no module overrides
it (load_dotenv is never called with override=True). Non-local hosts are
refused.
"""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse

import pytest
from dotenv import dotenv_values

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}

# Only the TEST_* keys are taken from the root .env file.
_root_env = dotenv_values(Path(__file__).resolve().parents[1] / ".env")


def _test_setting(name: str, default: str) -> str:
    return os.environ.get(name) or _root_env.get(name) or default


TEST_MONGO_URI = _test_setting("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
TEST_MONGO_DB_NAME = _test_setting("TEST_MONGO_DB_NAME", "trailblaze")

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
