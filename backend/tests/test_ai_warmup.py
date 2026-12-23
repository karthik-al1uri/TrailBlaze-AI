"""Lazy AI stack: cheap import, background warm-up, /health states, chat wait."""

import asyncio
import subprocess
import sys
import time

import pytest
import pytest_asyncio
from httpx import AsyncClient, ASGITransport

from backend.tests.authutil import login
from backend.app.main import app
from backend.app.database import connect_db, close_db
from backend.app.services import ai_service

HEAVY = ("langchain_openai", "langgraph", "openai", "faiss", "numpy", "langchain_core",
         "langchain_community", "ai.langgraph", "ai.quality_checks")


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=login()) as ac:
        yield ac
    await ai_service.stop_ai_warmup()
    await close_db()


def test_import_main_does_not_load_ai_stack():
    code = (
        "import backend.app.main, sys;"
        f"print([m for m in {HEAVY!r} if m in sys.modules])"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"


def test_extract_trail_references_importable_without_heavy_stack():
    code = (
        "from backend.app.services.ai_service import extract_trail_references, initialize_ai;"
        "import sys;"
        f"print([m for m in {HEAVY!r} if m in sys.modules])"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True)
    assert out.stdout.strip() == "[]"


@pytest.mark.asyncio
async def test_health_starting_while_loading(client):
    ai_service._ai_state = "loading"
    resp = await client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "starting"
    assert data["index"]["loaded"] is False
    assert data["index"]["state"] == "loading"


@pytest.mark.asyncio
async def test_health_503_when_failed(client):
    ai_service._ai_state = "failed"
    ai_service._ai_error = "AuthenticationError"
    resp = await client.get("/health")
    assert resp.status_code == 503
    data = resp.json()
    assert data["status"] == "degraded"
    assert data["index"]["state"] == "failed"


@pytest.mark.asyncio
async def test_ensure_ai_ready_waits_for_inflight_init(monkeypatch):
    def slow_init():
        ai_service._ai_state = "loading"
        time.sleep(0.3)
        ai_service._compiled_graph = object()
        ai_service._ai_state = "ready"

    monkeypatch.setattr(ai_service, "_initialize_ai_sync", slow_init)
    task = ai_service.start_ai_warmup()
    assert ai_service.start_ai_warmup() is task  # idempotent
    assert ai_service._ai_state == "loading"
    assert await ai_service.ensure_ai_ready(timeout=5) is True
    assert ai_service._ai_state == "ready"


@pytest.mark.asyncio
async def test_ensure_ai_ready_timeout_returns_false(monkeypatch):
    monkeypatch.setattr(ai_service, "_initialize_ai_sync", lambda: time.sleep(0.5))
    assert await ai_service.ensure_ai_ready(timeout=0.05) is False
    await ai_service.stop_ai_warmup()


@pytest.mark.asyncio
async def test_init_failure_sets_failed_state(monkeypatch):
    def boom():
        ai_service._ai_state = "failed"
        ai_service._ai_error = "ValueError"
        raise ValueError("secret-detail")

    monkeypatch.setattr(ai_service, "_initialize_ai_sync", boom)
    assert await ai_service.ensure_ai_ready(timeout=5) is False
    assert ai_service._ai_state == "failed"
    assert ai_service._ai_error == "ValueError"
    assert await ai_service.ensure_ai_ready(timeout=5) is False  # no retry loop


@pytest.mark.asyncio
async def test_chat_waits_for_warmup_and_uses_live_graph(client):
    if not (ai_service._INDEX_DIR / "index.faiss").exists():
        pytest.skip("FAISS index not present")
    ai_service.start_ai_warmup()  # real (fake-embedding) init in background
    resp = await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})
    assert resp.status_code == 200
    data = resp.json()
    assert data["quality_check"].get("status") != "mock"
    assert ai_service._ai_state == "ready"


@pytest.mark.asyncio
async def test_chat_returns_503_when_init_failed(client, monkeypatch):
    def boom():
        ai_service._ai_state = "failed"
        raise RuntimeError("x")

    monkeypatch.setattr(ai_service, "_initialize_ai_sync", boom)
    resp = await client.post("/api/chat", json={"query": "hike"})
    assert resp.status_code == 503
    assert resp.json()["reason"] == "assistant_unavailable"
