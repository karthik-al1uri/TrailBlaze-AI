"""Health endpoint: healthy with local DB + index, degraded without index."""

import pytest
import pytest_asyncio
from httpx import AsyncClient, ASGITransport

from backend.app.main import app
from backend.app.database import connect_db, close_db
from backend.app.services import ai_service


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    await close_db()


@pytest.mark.asyncio
async def test_health_healthy(client):
    if not (ai_service._INDEX_DIR / "index.faiss").exists():
        pytest.skip("FAISS index not present")
    await ai_service.initialize_ai()  # the ASGI test client does not run lifespan
    resp = await client.get("/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "healthy"
    assert data["mongo"] == "ok"
    assert data["index"]["loaded"] is True
    assert data["index"]["vectors"] > 0
    assert data["graph"] is True
    assert data["app"] == "TrailBlaze AI"


@pytest.mark.asyncio
async def test_health_degraded_without_index(client, monkeypatch):
    monkeypatch.setattr(ai_service, "_faiss_index", None)
    resp = await client.get("/health")
    assert resp.status_code == 503
    data = resp.json()
    assert data["status"] == "degraded"
    assert data["index"] == {"loaded": False, "vectors": None, "state": "idle"}
    assert data["mongo"] == "ok"
    assert "version" in data


def test_index_path_is_repo_relative():
    assert ai_service._INDEX_DIR.is_absolute()
    assert ai_service._INDEX_DIR.parts[-2:] == ("ai", "index")
