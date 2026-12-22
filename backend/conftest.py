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

The database name: an exported MONGO_DB_NAME ending in `_ci` or `_test` (CI;
seed it with `python -m backend.tests.fixtures.seed_ci`) wins over the root
.env; if TEST_MONGO_DB_NAME is also exported and differs, the run fails. Else
TEST_MONGO_DB_NAME (environment, then .env), else `trailblaze`.

Offline by default: every test not marked `live` runs with a fake chat model,
deterministic fake embeddings and a fake `requests.get` (Open-Meteo, Nominatim),
so no OpenAI key or public API is needed. Tests marked `live` use the real ones.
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


_THROWAWAY_SUFFIXES = ("_ci", "_test")


def resolve_db_name(environ, root_env) -> str:
    """Pick the test database name.

    Precedence: an exported MONGO_DB_NAME ending in `_ci`/`_test` (CI) beats
    everything from the root .env. If TEST_MONGO_DB_NAME is also exported and
    differs, fail fast. Otherwise TEST_MONGO_DB_NAME (environment, then .env),
    else `trailblaze`. A MONGO_DB_NAME that is not throwaway-named is ignored,
    so a stray value in a shell never points the tests at real data.
    """
    explicit = environ.get("MONGO_DB_NAME", "")
    test_env = environ.get("TEST_MONGO_DB_NAME", "")
    if explicit.endswith(_THROWAWAY_SUFFIXES):
        if test_env and test_env != explicit:
            raise pytest.UsageError(
                f"Conflicting test databases: MONGO_DB_NAME={explicit!r} but "
                f"TEST_MONGO_DB_NAME={test_env!r} are both set in the environment."
            )
        return explicit
    return test_env or root_env.get("TEST_MONGO_DB_NAME") or "trailblaze"


TEST_MONGO_DB_NAME = resolve_db_name(os.environ, _root_env)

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


# ---------------------------------------------------------------------------
# Offline fakes (applied to every test that is not marked `live`)
# ---------------------------------------------------------------------------

import re  # noqa: E402

from langchain_core.embeddings import DeterministicFakeEmbedding  # noqa: E402
from langchain_core.messages import AIMessage  # noqa: E402


class FakeChatModel:
    """Stand-in for ChatOpenAI: only `.invoke(messages)` is used by the pipeline."""

    def invoke(self, messages):
        system = messages[0].content
        human = messages[-1].content
        if system.startswith("You are a query classifier"):
            query = human.split("Current query:", 1)[-1].lower()
            weather = any(k in query for k in ("weather", "forecast", "lightning"))
            if weather and "trail" in query:
                return AIMessage(content="both")
            return AIMessage(content="weather" if weather else "trail")
        # Synthesizer: name the first retrieved trail so grounding checks hold.
        match = re.search(r"^Trail 1: (.+)$", human, re.MULTILINE)
        if match:
            name = match.group(1).strip()
            return AIMessage(content=(
                f"I recommend **{name}** from the retrieved trail information. "
                "Check conditions and bring water before you go."
            ))
        return AIMessage(content=(
            "### Weather Conditions\nExpect typical Colorado mountain weather: "
            "mild at midday with afternoon storms possible. Start early."
        ))


class _FakeResponse:
    def __init__(self, payload):
        self._payload = payload
        self.ok = True

    def raise_for_status(self):
        return None

    def json(self):
        return self._payload


def _fake_requests_get(url, *args, **kwargs):
    if "open-meteo" in url:
        hours = 24
        return _FakeResponse({
            "current": {
                "temperature_2m": 61.0, "apparent_temperature": 59.0,
                "relative_humidity_2m": 40, "weather_code": 1,
                "wind_speed_10m": 6.0, "wind_gusts_10m": 12.0, "uv_index": 5.0,
            },
            "hourly": {
                "temperature_2m": [60.0] * hours,
                "precipitation_probability": [10] * hours,
                "weather_code": [1] * hours,
                "uv_index": [4.0] * hours,
            },
            "daily": {
                "time": ["2026-01-01", "2026-01-02"],
                "weather_code": [1, 2],
                "temperature_2m_max": [62.0, 60.0],
                "temperature_2m_min": [38.0, 36.0],
                "precipitation_sum": [0.0, 0.0],
                "snowfall_sum": [0.0, 0.0],
                "wind_speed_10m_max": [8.0, 10.0],
            },
        })
    if "nominatim" in url:
        return _FakeResponse([])
    raise RuntimeError(f"network access is disabled in offline tests: {url}")


@pytest.fixture(autouse=True)
def _offline(request, monkeypatch):
    """Fake OpenAI and public APIs unless the test is marked `live`."""
    from backend.app.services import ai_service

    # A graph/index built by an earlier test may hold fakes (or real clients);
    # always start from an uninitialized AI service.
    ai_service._faiss_index = None
    ai_service._compiled_graph = None

    if request.node.get_closest_marker("live") is None:
        import ai.langgraph.agents as agents
        import requests

        monkeypatch.setattr(agents, "_get_llm", lambda: FakeChatModel())
        monkeypatch.setattr(
            ai_service, "_get_embeddings", lambda: DeterministicFakeEmbedding(size=1536)
        )
        monkeypatch.setattr(requests, "get", _fake_requests_get)
    yield
    ai_service._faiss_index = None
    ai_service._compiled_graph = None


@pytest.fixture(autouse=True)
def _reset_rate_limits():
    """Clear in-memory and stored rate-limit state in the TEST database only."""
    from pymongo import MongoClient

    from backend.app.services import rate_limit

    def _clear():
        rate_limit.reset_state()
        client = MongoClient(TEST_MONGO_URI, serverSelectionTimeoutMS=2000)
        try:
            client[TEST_MONGO_DB_NAME]["rate_limits"].delete_many({})
        finally:
            client.close()

    _clear()
    yield
    _clear()
