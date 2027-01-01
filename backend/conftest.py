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
TEST_MONGO_DB_NAME (environment, then .env), else the throwaway default
`trailblaze_test`. The dev database `trailblaze` (or any name not ending in
`_ci`/`_test`) is refused unless TRAILBLAZE_TESTS_ALLOW_DEV_DB=1 is exported.

The resolved throwaway database is seeded automatically (session fixture, same
data as `backend.tests.fixtures.seed_ci`) when its `trails` collection is
empty, so a plain `pytest backend/tests` works on a fresh machine. Seeding
never touches a database that does not end in `_ci`/`_test`.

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


DEFAULT_TEST_DB = "trailblaze_test"
ALLOW_DEV_DB_VAR = "TRAILBLAZE_TESTS_ALLOW_DEV_DB"


def resolve_db_name(environ, root_env) -> str:
    """Pick the test database name.

    Precedence: an exported MONGO_DB_NAME ending in `_ci`/`_test` (CI) beats
    everything from the root .env. If TEST_MONGO_DB_NAME is also exported and
    differs, fail fast. Otherwise TEST_MONGO_DB_NAME (environment, then .env),
    else `trailblaze_test`. A MONGO_DB_NAME that is not throwaway-named is
    ignored, so a stray value in a shell never points the tests at real data.
    A resolved name that is not throwaway-named (e.g. the dev database
    `trailblaze`) is refused unless TRAILBLAZE_TESTS_ALLOW_DEV_DB=1.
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
    name = test_env or root_env.get("TEST_MONGO_DB_NAME") or DEFAULT_TEST_DB
    if not name.endswith(_THROWAWAY_SUFFIXES) and environ.get(ALLOW_DEV_DB_VAR) != "1":
        raise pytest.UsageError(
            f"Refusing to run backend tests against database {name!r}: the tests "
            "write sessions, chat history and itineraries. Use a throwaway name "
            "ending in '_test' or '_ci' (set or remove TEST_MONGO_DB_NAME, in "
            f"the environment or the root .env; default {DEFAULT_TEST_DB!r}), or "
            f"export {ALLOW_DEV_DB_VAR}=1 to deliberately use {name!r}."
        )
    return name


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


    def stream(self, messages):
        """Stream the same text as `invoke`, word by word, then a usage-only chunk."""
        from langchain_core.messages import AIMessageChunk

        text = self.invoke(messages).content
        words = text.split(" ")
        for i, word in enumerate(words):
            yield AIMessageChunk(content=word + (" " if i < len(words) - 1 else ""))
        prompt = sum(len(str(m.content)) for m in messages)
        yield AIMessageChunk(content="", usage_metadata={
            "input_tokens": max(1, prompt // 4), "output_tokens": max(1, len(text) // 4),
            "total_tokens": max(2, prompt // 4 + len(text) // 4)})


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
def _steady_minute_window(monkeypatch):
    """Pin the per-minute rate-limit clock to the middle of a minute.

    The limiter uses a fixed 60 s window; a test that sends N requests and expects the
    (N+1)th to be 429 flaked when the requests straddled a minute boundary (CI, Jan 1).
    Tests that need their own clock (test_rate_limit.py) monkeypatch `_now` again.
    """
    from backend.app.services import rate_limit as rl

    fixed = 1_700_000_000.0 - (1_700_000_000 % 60) + 30  # 30 s into a minute
    monkeypatch.setattr(rl, "_now", lambda: fixed)
    rl.reset_state()


@pytest.fixture(autouse=True)
def _offline(request, monkeypatch):
    """Fake OpenAI and public APIs unless the test is marked `live`."""
    from backend.app.services import ai_service

    # A graph/index built by an earlier test may hold fakes (or real clients);
    # always start from an uninitialized AI service.
    ai_service.reset_ai_state()
    # Per-process caches (weather, places) must not leak between tests.
    from ai.services import geocode, weather
    weather._weather_cache.clear()
    geocode._cache.clear()

    if request.node.get_closest_marker("live") is None:
        import ai.langgraph.agents as agents
        import requests

        monkeypatch.setattr(agents, "_get_llm", lambda: FakeChatModel())
        monkeypatch.setattr(
            ai_service, "_get_embeddings", lambda: DeterministicFakeEmbedding(size=1536)
        )
        monkeypatch.setattr(requests, "get", _fake_requests_get)
    yield
    ai_service.reset_ai_state()


@pytest.fixture(scope="session", autouse=True)
def _seed_test_db():
    """Seed the throwaway test DB with the CI seed if its `trails` is empty."""
    from pymongo import MongoClient

    from backend.tests.fixtures import seed_ci

    if not TEST_MONGO_DB_NAME.endswith(_THROWAWAY_SUFFIXES):
        return  # explicit dev-DB opt-in: never seed it
    client = MongoClient(TEST_MONGO_URI, serverSelectionTimeoutMS=5000)
    try:
        empty = client[TEST_MONGO_DB_NAME]["trails"].count_documents({}, limit=1) == 0
    finally:
        client.close()
    if empty:
        seed_ci.seed(TEST_MONGO_URI, TEST_MONGO_DB_NAME)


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


@pytest.fixture(autouse=True)
def _fake_auth(monkeypatch):
    """Token `tok-<uid>` verifies to that uid; anything else is rejected."""
    from backend.app.services import auth
    from backend.tests.authutil import claims_for

    async def fake_verify(token):
        if token.startswith("tok-") and len(token) > 4:
            return claims_for(token[4:])
        if token.startswith("unv-") and len(token) > 4:  # email not verified
            return {**claims_for(token[4:]), "email_verified": False}
        raise ValueError("invalid token")

    monkeypatch.setattr(auth, "verify_id_token", fake_verify)


@pytest.fixture(autouse=True)
def _clean_account_data():
    """Remove per-test account data from the TEST database only."""
    from pymongo import MongoClient

    def _clean():
        client = MongoClient(TEST_MONGO_URI, serverSelectionTimeoutMS=2000)
        try:
            db = client[TEST_MONGO_DB_NAME]
            for name in ("users", "user_quota", "ai_usage", "ai_feedback",
                         "trail_views", "sessions", "chat_history", "itineraries",
                         "ai_access_requests"):
                db[name].delete_many({})
            db["reviews"].delete_many({"uid": {"$exists": True}})
            db["conditions"].delete_many({"uid": {"$exists": True}})
        finally:
            client.close()

    _clean()
    yield
    _clean()


import pytest_asyncio  # noqa: E402


@pytest_asyncio.fixture
async def client():
    """ASGI client without credentials; pass headers=authutil.login(uid)."""
    from httpx import ASGITransport, AsyncClient

    from backend.app.database import close_db, connect_db
    from backend.app.main import app

    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app),
                           base_url="http://test") as ac:
        yield ac
    await close_db()
