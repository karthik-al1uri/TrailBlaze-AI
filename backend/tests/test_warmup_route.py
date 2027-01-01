"""GET /api/warmup: wakes the AI stack, never rate limited, no DB writes."""

import time

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.tests.authutil import login
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services import ai_service


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=login()) as ac:
        yield ac
    await ai_service.stop_ai_warmup()
    await close_db()


def _fake_ready_init():
    ai_service._ai_state = "loading"
    time.sleep(0.1)
    ai_service._compiled_graph = object()
    ai_service._ai_state = "ready"


@pytest.mark.asyncio
async def test_warmup_ready(client, monkeypatch):
    monkeypatch.setattr(ai_service, "_initialize_ai_sync", _fake_ready_init)
    resp = await client.get("/api/warmup")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    data = resp.json()
    assert data["state"] == "ready" and data["ready"] is True
    assert isinstance(data["waited_ms"], int) and "error" not in data
    again = await client.get("/api/warmup")  # already ready: immediate
    assert again.json()["ready"] is True and again.json()["waited_ms"] < 50


@pytest.mark.asyncio
async def test_warmup_timeout_reports_loading(client, monkeypatch):
    import backend.app.routes.warmup as warmup_route

    monkeypatch.setattr(warmup_route, "WARMUP_TIMEOUT_S", 0.05)
    monkeypatch.setattr(ai_service, "_initialize_ai_sync", lambda: time.sleep(0.5))
    resp = await client.get("/api/warmup")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ready"] is False and data["state"] == "loading"
    await ai_service.stop_ai_warmup()


@pytest.mark.asyncio
async def test_warmup_failed_init(client, monkeypatch):
    def boom():
        ai_service._ai_state = "failed"
        ai_service._ai_error = "ValueError"
        raise ValueError("secret-detail")

    monkeypatch.setattr(ai_service, "_initialize_ai_sync", boom)
    resp = await client.get("/api/warmup")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ready"] is False and data["state"] == "failed"
    assert data["error"] == "ValueError"
    assert "secret" not in resp.text


@pytest.mark.asyncio
async def test_warmup_not_rate_limited_and_no_db_write(client, monkeypatch):
    monkeypatch.setattr(ai_service, "_initialize_ai_sync", _fake_ready_init)

    async def answered(*args, **kwargs):  # a pipeline that works: its quota is spent, not refunded
        return {"answer": "ok", "route": "trail", "retrieved_docs": [], "trail_context": "",
                "llm_usage": [{"input_tokens": 1, "output_tokens": 1, "estimated": False}]}

    monkeypatch.setattr(ai_service, "run_query", answered)
    await get_db()["rate_limits"].drop()
    headers = {"x-real-ip": "9.9.9.9"}
    codes = []
    for _ in range(11):
        r = await client.post("/api/chat", json={"query": "easy trails"}, headers=headers)
        codes.append(r.status_code)
    assert codes[-1] == 429  # chat minute limit exhausted
    await get_db()["rate_limits"].drop()
    for _ in range(30):
        r = await client.get("/api/warmup", headers=headers)
        assert r.status_code == 200
    assert await get_db()["rate_limits"].count_documents({}) == 0
