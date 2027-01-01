"""Honest states: AI routes answer 503 (never canned text); client error reports."""

import hashlib
from datetime import datetime, timezone
from pathlib import Path

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.tests.authutil import login
from backend.app.config import settings
from backend.app.database import close_db, connect_db, ensure_indexes, get_db
from backend.app.main import app
from backend.app.services import ai_service

EXPECTED_503 = {
    "detail": "The assistant is unavailable right now. Please try again in a minute.",
    "reason": "assistant_unavailable",
}


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=login()) as ac:
        yield ac
    await close_db()


@pytest.fixture
def ai_failed(monkeypatch):
    """AI stack in the failed state (ensure_ai_ready returns False, no retry)."""
    ai_service.reset_ai_state()
    monkeypatch.setattr(ai_service, "_ai_state", "failed")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-not-real")


ROUTES = [
    ("post", "/api/chat", {"query": "easy hike near Boulder"}),
    ("post", "/api/trails/narrate", {"trail_name": "Test Trail"}),
    ("post", "/api/itineraries/generate", {"days": 1}),
    ("get", "/api/trails/similar/some-trail", None),
]


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url,body", ROUTES)
async def test_ai_routes_503_when_failed(client, ai_failed, method, url, body):
    kwargs = {"json": body} if body is not None else {}
    resp = await getattr(client, method)(url, **kwargs)
    assert resp.status_code == 503
    assert resp.json() == EXPECTED_503


@pytest.mark.asyncio
async def test_narrate_and_itineraries_503_without_key(client, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    r1 = await client.post("/api/trails/narrate", json={"trail_name": "T"})
    r2 = await client.post("/api/itineraries/generate", json={"days": 1})
    assert r1.status_code == r2.status_code == 503
    assert r1.json() == r2.json() == EXPECTED_503


@pytest.mark.asyncio
async def test_503_without_llm_call_refunds_quota(client, ai_failed):
    for _ in range(3):
        assert (await client.post("/api/chat", json={"query": "x"})).status_code == 503
    doc = await get_db()["rate_limits"].find_one(
        {"_id": f"llm:{datetime.now(timezone.utc):%Y-%m-%d}"})
    assert doc["total"] == 0
    assert all(v == 0 for g in doc["ips"].values() for v in g.values())


@pytest.mark.asyncio
async def test_chat_pipeline_error_is_503_not_canned(client, monkeypatch):
    if not (ai_service._INDEX_DIR / "index.faiss").exists():
        pytest.skip("FAISS index not present")

    async def boom(*a, **k):
        raise RuntimeError("secret internals")

    assert await ai_service.ensure_ai_ready(timeout=60)
    monkeypatch.setattr(ai_service, "run_query", boom)
    resp = await client.post("/api/chat", json={"query": "hike"})
    assert resp.status_code == 503
    assert resp.json() == EXPECTED_503
    assert "secret" not in resp.text


def test_chat_module_has_no_canned_text():
    import backend.app.routes.chat as chat

    src = Path(chat.__file__).read_text()
    assert not hasattr(chat, "_MOCK_RESPONSES")
    for needle in ("Royal Arch", "Mount Sanitas", "mock", "Stay hydrated"):
        assert needle not in src


# ---------------------------------------------------------------- client errors

URL = "/api/client-errors"


def _payload(**over):
    p = {
        "kind": "js_error",
        "message": "boom",
        "stack": "Error: boom\n at x",
        "page": "/?trail=abc&tab=map",
        "trail_id": "abc",
        "viewport": "390x844",
        "app_version": "0.3.0-a1b2c3d",
        "api_path": "/api/trails",
        "status": 500,
    }
    p.update(over)
    return p


@pytest_asyncio.fixture
async def errors_coll():
    await connect_db()
    coll = get_db()["client_errors"]
    await coll.delete_many({})
    yield coll
    await coll.delete_many({})
    await close_db()


@pytest.mark.asyncio
async def test_client_error_stored_with_allowed_fields_only(client, errors_coll):
    resp = await client.post(
        URL, json=_payload(ip="9.9.9.9", user_agent="x"),
        headers={"user-agent": "Mozilla", "x-real-ip": "9.9.9.9", "cookie": "a=b"})
    assert resp.status_code == 204 and resp.content == b""
    doc = await errors_coll.find_one({}, {"_id": 0})
    assert set(doc) == {"kind", "message", "stack", "page", "trail_id", "viewport",
                        "app_version", "api_path", "status", "created_at",
                        # grouping (Stage 4.8)
                        "fingerprint", "count", "hours", "first_seen", "last_seen",
                        "breadcrumbs"}
    assert doc["page"] == "/?trail=abc&tab=map"
    assert doc["created_at"].year >= 2026
    assert "9.9.9.9" not in str(doc) and "Mozilla" not in str(doc)


@pytest.mark.asyncio
async def test_client_error_minimal_body(client, errors_coll):
    p = {k: _payload()[k] for k in ("kind", "message", "page", "viewport", "app_version")}
    assert (await client.post(URL, json=p)).status_code == 204
    doc = await errors_coll.find_one({}, {"_id": 0})
    assert doc["stack"] is None and doc["trail_id"] is None and doc["status"] is None


@pytest.mark.asyncio
async def test_client_error_page_query_stripped(client, errors_coll):
    page = "/explore?q=boulder&email=a%40b.c&trail=t1&token=zzz&tab=route#frag"
    assert (await client.post(URL, json=_payload(page=page))).status_code == 204
    doc = await errors_coll.find_one({}, {"_id": 0})
    assert doc["page"] == "/explore?trail=t1&tab=route"
    assert (await client.post(URL, json=_payload(message="other", page="/a?x=1", api_path="/api/x?q=me"))
            ).status_code == 204
    doc = await errors_coll.find_one({"page": "/a"}, {"_id": 0})
    assert doc["api_path"] == "/api/x"


@pytest.mark.asyncio
@pytest.mark.parametrize("field,size", [
    ("message", 501), ("stack", 4001), ("page", 301), ("trail_id", 101),
    ("viewport", 21), ("app_version", 41), ("api_path", 201)])
async def test_client_error_length_caps(client, errors_coll, field, size):
    resp = await client.post(URL, json=_payload(**{field: "a" * size}))
    assert resp.status_code == 422
    assert await errors_coll.count_documents({}) == 0


@pytest.mark.asyncio
async def test_client_error_at_cap_accepted_and_bad_kind_rejected(client, errors_coll):
    assert (await client.post(URL, json=_payload(message="a" * 500, stack="s" * 4000))
            ).status_code == 204
    assert (await client.post(URL, json=_payload(kind="other"))).status_code == 422


@pytest.mark.asyncio
async def test_client_error_rate_limit_and_no_llm_count(client, errors_coll, monkeypatch):
    monkeypatch.setattr(settings, "CLIENT_ERRORS_PER_MINUTE", 2)
    h = {"x-real-ip": "7.7.7.7"}
    for _ in range(2):
        assert (await client.post(URL, json=_payload(), headers=h)).status_code == 204
    resp = await client.post(URL, json=_payload(), headers=h)
    assert resp.status_code == 429 and int(resp.headers["Retry-After"]) >= 1
    assert resp.json()["limit"] == "minute"
    # other clients are unaffected
    assert (await client.post(URL, json=_payload(),
                              headers={"x-real-ip": "8.8.8.8"})).status_code == 204
    # LLM daily document untouched
    llm = await get_db()["rate_limits"].find_one(
        {"_id": f"llm:{datetime.now(timezone.utc):%Y-%m-%d}"})
    assert llm is None
    cap_doc = await get_db()["rate_limits"].find_one(
        {"_id": f"client_errors:{datetime.now(timezone.utc):%Y-%m-%d}"})
    key = hashlib.sha256(b"7.7.7.7").hexdigest()[:16]
    assert cap_doc["ips"][key] == 2


@pytest.mark.asyncio
async def test_client_error_day_limit(client, errors_coll, monkeypatch):
    monkeypatch.setattr(settings, "CLIENT_ERRORS_PER_DAY", 1)
    assert (await client.post(URL, json=_payload())).status_code == 204
    resp = await client.post(URL, json=_payload())
    assert resp.status_code == 429 and resp.json()["limit"] == "day"
    assert "Retry-After" in resp.headers


@pytest.mark.asyncio
async def test_client_error_ttl_index_idempotent(errors_coll):
    await ensure_indexes()
    await ensure_indexes()
    info = await errors_coll.index_information()
    ttl = [v for v in info.values() if v.get("expireAfterSeconds") is not None]
    assert len(ttl) == 1 and ttl[0]["expireAfterSeconds"] == 30 * 24 * 3600
    assert ttl[0]["key"] == [("created_at", 1)]
