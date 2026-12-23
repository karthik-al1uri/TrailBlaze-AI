"""POST /api/feedback ("Report a problem")."""

import hashlib
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.config import settings
from backend.app.database import close_db, connect_db, ensure_indexes, get_db
from backend.app.main import app

URL = "/api/feedback"
CLIENT_ERRORS_URL = "/api/client-errors"


def _payload(**over):
    p = {
        "message": "The map does not load",
        "page": "/?trail=abc&tab=map",
        "trail_id": "abc",
        "viewport": "390x844",
        "app_version": "0.3.0-a1b2c3d",
    }
    p.update(over)
    return p


def _today() -> str:
    return f"{datetime.now(timezone.utc):%Y-%m-%d}"


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    await close_db()


@pytest_asyncio.fixture
async def coll(client):
    c = get_db()["feedback"]
    await c.delete_many({})
    yield c
    await c.delete_many({})


@pytest.mark.asyncio
async def test_feedback_stored_with_allowed_fields_only(client, coll):
    resp = await client.post(
        URL, json=_payload(ip="9.9.9.9", user_agent="x", email="a@b.c"),
        headers={"user-agent": "Mozilla", "x-real-ip": "9.9.9.9", "cookie": "a=b"})
    assert resp.status_code == 201 and resp.json() == {"ok": True}
    doc = await coll.find_one({}, {"_id": 0})
    assert set(doc) == {"message", "page", "trail_id", "viewport", "app_version",
                        "created_at", "status"}
    assert doc["status"] == "new"
    assert doc["message"] == "The map does not load"
    assert doc["page"] == "/?trail=abc&tab=map" and doc["trail_id"] == "abc"
    assert doc["created_at"].year >= 2026
    text = str(doc)
    for banned in ("9.9.9.9", "Mozilla", "a@b.c", "a=b"):
        assert banned not in text
    assert not {"ip", "user_agent", "headers", "cookies", "email", "session_id"} & set(doc)


@pytest.mark.asyncio
async def test_feedback_message_only(client, coll):
    assert (await client.post(URL, json={"message": "hi"})).status_code == 201
    doc = await coll.find_one({}, {"_id": 0})
    assert doc["trail_id"] is None and doc["page"] == "/"


@pytest.mark.asyncio
async def test_feedback_message_trimmed_and_bounds(client, coll, monkeypatch):
    monkeypatch.setattr(settings, "FEEDBACK_PER_MINUTE", 100)  # invalid posts count too
    assert (await client.post(URL, json=_payload(message="  hello \n"))).status_code == 201
    assert (await coll.find_one({}))["message"] == "hello"
    await coll.delete_many({})
    for bad in ("", "   \n\t", "a" * 1001, "  " + "a" * 1001 + "  "):
        assert (await client.post(URL, json=_payload(message=bad))).status_code == 422
    assert (await client.post(URL, json={})).status_code == 422
    assert await coll.count_documents({}) == 0
    # exactly 1000 (after trimming) is accepted
    assert (await client.post(URL, json=_payload(message=" " + "a" * 1000 + " "))
            ).status_code == 201


@pytest.mark.asyncio
@pytest.mark.parametrize("field,size", [
    ("page", 301), ("trail_id", 101), ("viewport", 21), ("app_version", 41)])
async def test_feedback_length_caps(client, coll, field, size):
    resp = await client.post(URL, json=_payload(**{field: "a" * size}))
    assert resp.status_code == 422
    assert await coll.count_documents({}) == 0


@pytest.mark.asyncio
async def test_feedback_page_query_stripped(client, coll):
    page = "/explore?q=boulder&email=a%40b.c&trail=t1&token=zzz&tab=route#frag"
    assert (await client.post(URL, json=_payload(page=page))).status_code == 201
    assert (await coll.find_one({}))["page"] == "/explore?trail=t1&tab=route"


@pytest.mark.asyncio
async def test_feedback_minute_limit_retry_after_and_isolation(client, coll, monkeypatch):
    monkeypatch.setattr(settings, "FEEDBACK_PER_MINUTE", 2)
    h = {"x-real-ip": "7.7.7.7"}
    for _ in range(2):
        assert (await client.post(URL, json=_payload(), headers=h)).status_code == 201
    resp = await client.post(URL, json=_payload(), headers=h)
    assert resp.status_code == 429 and int(resp.headers["Retry-After"]) >= 1
    body = resp.json()
    assert body["limit"] == "minute" and body["detail"]
    assert await coll.count_documents({}) == 2
    # other clients unaffected
    assert (await client.post(URL, json=_payload(),
                              headers={"x-real-ip": "8.8.8.8"})).status_code == 201
    # client_errors group is independent of the exhausted feedback group
    ce = {"kind": "js_error", "message": "m", "page": "/", "viewport": "1x1",
          "app_version": "v"}
    assert (await client.post(CLIENT_ERRORS_URL, json=ce, headers=h)).status_code == 204
    # LLM daily document untouched
    assert await get_db()["rate_limits"].find_one({"_id": f"llm:{_today()}"}) is None
    day_doc = await get_db()["rate_limits"].find_one({"_id": f"feedback:{_today()}"})
    assert day_doc["ips"][hashlib.sha256(b"7.7.7.7").hexdigest()[:16]] == 2


@pytest.mark.asyncio
async def test_feedback_day_limit(client, coll, monkeypatch):
    monkeypatch.setattr(settings, "FEEDBACK_PER_DAY", 1)
    h = {"x-real-ip": "6.6.6.6"}
    assert (await client.post(URL, json=_payload(), headers=h)).status_code == 201
    resp = await client.post(URL, json=_payload(), headers=h)
    assert resp.status_code == 429 and resp.json()["limit"] == "day"
    assert int(resp.headers["Retry-After"]) >= 1
    assert await coll.count_documents({}) == 1
    assert await get_db()["rate_limits"].find_one({"_id": f"llm:{_today()}"}) is None


@pytest.mark.asyncio
async def test_client_errors_limits_independent_of_feedback(client, coll, monkeypatch):
    monkeypatch.setattr(settings, "CLIENT_ERRORS_PER_MINUTE", 1)
    h = {"x-real-ip": "5.5.5.5"}
    ce = {"kind": "js_error", "message": "m", "page": "/", "viewport": "1x1",
          "app_version": "v"}
    assert (await client.post(CLIENT_ERRORS_URL, json=ce, headers=h)).status_code == 204
    assert (await client.post(CLIENT_ERRORS_URL, json=ce, headers=h)).status_code == 429
    # feedback still works for the same client
    assert (await client.post(URL, json=_payload(), headers=h)).status_code == 201
    await get_db()["client_errors"].delete_many({})


@pytest.mark.asyncio
async def test_feedback_index_idempotent_no_ttl(coll):
    await ensure_indexes()
    await ensure_indexes()
    info = await coll.index_information()
    idx = [v for k, v in info.items() if k != "_id_"]
    assert len(idx) == 1 and idx[0]["key"] == [("created_at", 1)]
    assert idx[0].get("expireAfterSeconds") is None
