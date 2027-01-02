"""Tests for LLM route rate limiting (backend/app/services/rate_limit.py)."""

import hashlib
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.tests.authutil import login
from backend.tests.ratedocs import llm_view
from backend.app.config import settings
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app


@pytest.fixture(autouse=True)
def frozen_minute(monkeypatch):
    """Freeze the clock mid-minute so a run never straddles a 60 s window boundary."""
    import backend.app.services.rate_limit as rl

    monkeypatch.setattr(rl, "_now", lambda: 1_700_000_030.0 - (1_700_000_030 % 60) + 30)


@pytest.fixture(autouse=True)
def fake_openai(monkeypatch):
    """Offline stand-in for the narrate LLM call, so narrate succeeds (200)."""
    import openai
    from types import SimpleNamespace

    class _Completions:
        async def create(self, **kwargs):
            msg = SimpleNamespace(content=" A fine day for a hike. ")
            return SimpleNamespace(choices=[SimpleNamespace(message=msg)])

    class _FakeClient:
        def __init__(self, *a, **k):
            self.chat = SimpleNamespace(completions=_Completions())

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-not-real")
    monkeypatch.setattr(openai, "AsyncOpenAI", _FakeClient)


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=login()) as ac:
        yield ac
    await close_db()


def _hash(ip: str) -> str:
    return hashlib.sha256(ip.encode()).hexdigest()[:16]


async def _chat(client, ip="1.1.1.1", header="x-real-ip"):
    return await client.post(
        "/api/chat", json={"query": "easy trails near Denver"}, headers={header: ip})


async def _today_doc():
    return await llm_view()


@pytest.mark.asyncio
async def test_minute_window_resets_next_minute(client, monkeypatch):
    import backend.app.services.rate_limit as rl

    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 1)
    base = 1_700_000_040.0 - (1_700_000_040 % 60) + 30
    monkeypatch.setattr(rl, "_now", lambda: base)
    assert (await _chat(client)).status_code == 200
    assert (await _chat(client)).status_code == 429
    monkeypatch.setattr(rl, "_now", lambda: base + 60)
    assert (await _chat(client)).status_code == 200


@pytest.mark.asyncio
async def test_minute_limit(client):
    for _ in range(10):
        assert (await _chat(client)).status_code == 200
    resp = await _chat(client)
    assert resp.status_code == 429
    body = resp.json()
    assert body["limit"] == "minute"
    assert body["detail"].startswith("You're sending messages faster")
    assert 1 <= int(resp.headers["retry-after"]) <= 61


@pytest.mark.asyncio
async def test_day_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_DAY", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 100)
    assert (await _chat(client)).status_code == 200
    assert (await _chat(client)).status_code == 200
    resp = await _chat(client)
    assert resp.status_code == 429
    assert resp.json()["limit"] == "day"
    assert "today's limit of 2 AI requests" in resp.json()["detail"]
    assert int(resp.headers["retry-after"]) > 0
    # another client is unaffected
    assert (await _chat(client, ip="2.2.2.2")).status_code == 200


@pytest.mark.asyncio
async def test_global_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 2)
    assert (await _chat(client, ip="1.0.0.1")).status_code == 200
    assert (await _chat(client, ip="1.0.0.2")).status_code == 200
    resp = await _chat(client, ip="1.0.0.3")
    assert resp.status_code == 429
    assert resp.json()["limit"] == "global"
    assert "reached its daily limit" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_separate_minute_buckets(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 1)
    assert (await _chat(client, ip="3.3.3.1")).status_code == 200
    assert (await _chat(client, ip="3.3.3.2")).status_code == 200
    assert (await _chat(client, ip="3.3.3.1")).status_code == 429


@pytest.mark.asyncio
async def test_header_precedence(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 100)
    await client.post(
        "/api/chat", json={"query": "easy trails"},
        headers={"x-vercel-forwarded-for": " 9.9.9.9 ", "x-real-ip": "8.8.8.8",
                 "x-forwarded-for": "7.7.7.7, 6.6.6.6"})
    await client.post(
        "/api/chat", json={"query": "easy trails"},
        headers={"x-real-ip": "8.8.8.8", "x-forwarded-for": "7.7.7.7, 6.6.6.6"})
    await client.post(
        "/api/chat", json={"query": "easy trails"},
        headers={"x-forwarded-for": "7.7.7.7, 6.6.6.6"})
    ips = (await _today_doc())["ips"]["assistant"]
    assert ips == {_hash("9.9.9.9"): 1, _hash("8.8.8.8"): 1, _hash("7.7.7.7"): 1}


@pytest.mark.asyncio
async def test_rejected_requests_do_not_consume_quota(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_DAY", 1)
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 100)
    assert (await _chat(client)).status_code == 200
    for _ in range(3):
        assert (await _chat(client)).status_code == 429
    doc = await _today_doc()
    assert doc["total"] == 1
    assert doc["ips"]["assistant"][_hash("1.1.1.1")] == 1


@pytest.mark.asyncio
async def test_minute_rejection_does_not_touch_mongo(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 1)
    await _chat(client)
    await _chat(client)  # rejected
    assert (await _today_doc())["total"] == 1


@pytest.mark.asyncio
async def test_disabled_flag(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", False)
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 1)
    for _ in range(3):
        assert (await _chat(client)).status_code == 200
    assert await _today_doc() is None


@pytest.mark.asyncio
async def test_doc_shape_no_raw_ip(client):
    await _chat(client, ip="203.0.113.5")
    doc = await _today_doc()
    assert doc["total"] == 1
    assert doc["ips"] == {"assistant": {_hash("203.0.113.5"): 1}}
    raw = [d async for d in get_db()["rate_limits"].find({})]
    assert len(raw) == 2 and all("expires_at" in d for d in raw)
    assert all(len(str(d)) < 300 for d in raw)
    assert "203.0.113.5" not in str(doc)


@pytest.mark.asyncio
async def test_fails_open_when_mongo_errors(client, monkeypatch):
    import backend.app.services.rate_limit as rl

    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(rl, "get_db", boom)
    assert (await _chat(client)).status_code == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url,body,setting", [
    ("post", "/api/itineraries/generate", {"days": 1, "region": "Front Range"},
     "RATE_LIMIT_PER_MINUTE"),
    ("post", "/api/trails/narrate", {"trail_name": "Test Trail"},
     "RATE_LIMIT_AUTO_PER_MINUTE"),
    ("get", "/api/trails/similar/some-trail", None, "RATE_LIMIT_AUTO_PER_MINUTE"),
])
async def test_other_llm_routes_limited(client, monkeypatch, method, url, body, setting):
    monkeypatch.setattr(settings, setting, 1)
    kwargs = {"headers": {"x-real-ip": "5.5.5.5"}}
    if body is not None:
        kwargs["json"] = body
    await getattr(client, method)(url, **kwargs)  # may fall back / 503 offline
    resp = await getattr(client, method)(url, **kwargs)
    assert resp.status_code == 429
    assert resp.json()["limit"] == "minute"


async def _narrate(client, ip="1.1.1.1"):
    return await client.post(
        "/api/trails/narrate", json={"trail_name": "T"}, headers={"x-real-ip": ip})


@pytest.mark.asyncio
async def test_auto_calls_do_not_block_chat(client):
    for _ in range(15):  # over the assistant limit of 10, under auto's 30
        assert (await _narrate(client)).status_code == 200
    assert (await _chat(client)).status_code == 200


@pytest.mark.asyncio
async def test_auto_group_has_own_minute_limit(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_MINUTE", 2)
    assert (await _narrate(client)).status_code == 200
    assert (await _narrate(client)).status_code == 200
    resp = await _narrate(client)
    assert resp.status_code == 429 and resp.json()["limit"] == "minute"
    assert (await _chat(client)).status_code == 200


@pytest.mark.asyncio
async def test_auto_day_limit_uses_auto_number(client, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_DAY", 1)
    assert (await _narrate(client)).status_code == 200
    resp = await _narrate(client)
    assert resp.status_code == 429 and resp.json()["limit"] == "day"
    assert "today's limit of 1 AI requests" in resp.json()["detail"]
    assert (await _chat(client)).status_code == 200


@pytest.mark.asyncio
async def test_global_total_counts_both_groups(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 2)
    assert (await _narrate(client)).status_code == 200
    assert (await _chat(client)).status_code == 200
    resp = await _narrate(client)
    assert resp.status_code == 429 and resp.json()["limit"] == "global"
    resp = await _chat(client)
    assert resp.status_code == 429 and resp.json()["limit"] == "global"
    doc = await _today_doc()
    assert doc["total"] == 2
    assert doc["ips"] == {"assistant": {_hash("1.1.1.1"): 1},
                          "auto": {_hash("1.1.1.1"): 1}}
    assert doc["auto_total"] == 0  # the client is signed in: not counted in the auto total


@pytest.mark.asyncio
async def test_rejection_logged_as_warning(client, monkeypatch, caplog):
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 1)
    await _chat(client, ip="4.4.4.4")
    with caplog.at_level("WARNING"):
        await _chat(client, ip="4.4.4.4")
    rec = [r for r in caplog.records if "rate_limited" in r.getMessage()]
    assert rec and rec[0].levelname == "WARNING"
    msg = rec[0].getMessage()
    assert "limit=minute group=assistant" in msg and "via=x-real-ip" in msg
    assert "4.4.4.4" not in msg


def test_minute_window_is_pinned_for_tests():
    """Guard for the conftest fixture: the limiter clock does not move during a test."""
    import backend.app.services.rate_limit as rl

    assert rl._now() == rl._now()
    assert int(rl._now()) % 60 == 30
