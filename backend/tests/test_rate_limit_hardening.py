"""Auto-group daily cap, narrate input limits and proxy-header trust (4.9 CR-01)."""

import hashlib
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from starlette.requests import Request

from backend.app.config import settings
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services.rate_limit import client_key
from backend.tests.authutil import login
from backend.tests.test_rate_limit import (  # noqa: F401  (autouse fixtures)
    fake_openai, frozen_minute)


def _hash(ip):
    return hashlib.sha256(ip.encode()).hexdigest()[:16]


@pytest_asyncio.fixture
async def client():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                           headers=login()) as ac:
        yield ac
    await close_db()


def _req(headers, host="10.0.0.9"):
    return Request({"type": "http", "headers": [(k.lower().encode(), v.encode())
                                                for k, v in headers.items()],
                    "client": (host, 1234)})


async def _narrate(client, ip="1.1.1.1"):
    return await client.post("/api/trails/narrate", json={"trail_name": "T"},
                             headers={"x-real-ip": ip})


async def _chat(client, ip="1.1.1.1"):
    return await client.post("/api/chat", json={"query": "easy trails near Denver"},
                             headers={"x-real-ip": ip})


async def _doc():
    return await get_db()["rate_limits"].find_one(
        {"_id": f"llm:{datetime.now(timezone.utc):%Y-%m-%d}"})


@pytest.mark.asyncio
async def test_auto_cap_separate_from_assistant(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_DAY", 100)
    assert (await _narrate(client, "5.0.0.1")).status_code == 200
    assert (await _narrate(client, "5.0.0.2")).status_code == 200
    resp = await _narrate(client, "5.0.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "auto_global"
    assert "sign in" in resp.json()["detail"].lower()
    # signed-in assistant traffic is unaffected by the exhausted auto budget
    assert (await _chat(client, "5.0.0.4")).status_code == 200
    doc = await _doc()
    assert doc["auto_total"] == 2 and doc["total"] == 3


@pytest.mark.asyncio
async def test_auto_cap_counts_toward_global_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 2)
    assert (await _narrate(client, "6.0.0.1")).status_code == 200
    assert (await _narrate(client, "6.0.0.2")).status_code == 200
    resp = await _chat(client, "6.0.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "global"


@pytest.mark.asyncio
async def test_similar_counts_toward_auto_total(client):
    resp = await client.get("/api/trails/similar/nonexistent-trail",
                            headers={"x-real-ip": "7.0.0.1"})
    doc = await _doc()
    if resp.status_code == 503:  # assistant unavailable refunds the count
        assert not doc or doc.get("auto_total", 0) == 0
    else:
        assert doc["auto_total"] == 1 and doc["ips"]["auto"][_hash("7.0.0.1")] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [
    {"trail_name": "x" * 201},
    {"trail_name": "T", "weather_summary": "w" * 301},
    {"trail_name": "T", "season": "s" * 41},
])
async def test_narrate_max_length_422(client, body):
    resp = await client.post("/api/trails/narrate", json=body)
    assert resp.status_code == 422


def test_headers_trusted_without_secret(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "")
    key, via = client_key(_req({"x-real-ip": "8.8.8.8", "x-forwarded-for": "7.7.7.7, 6.6.6.6"}))
    assert (key, via) == (_hash("8.8.8.8"), "x-real-ip")
    key, via = client_key(_req({"x-forwarded-for": "7.7.7.7, 6.6.6.6"}))
    assert (key, via) == (_hash("7.7.7.7"), "x-forwarded-for")


def test_secret_set_trusts_vercel_header_only_with_proxy_token(monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "s3cret")
    h = {"x-vercel-forwarded-for": "9.9.9.9", "x-forwarded-for": "5.5.5.5, 4.4.4.4"}
    assert client_key(_req({**h, "x-tb-proxy": "s3cret"})) == (_hash("9.9.9.9"), "x-vercel-forwarded-for")
    # wrong or missing token: vercel header ignored, rightmost x-forwarded-for used
    assert client_key(_req({**h, "x-tb-proxy": "nope"})) == (_hash("4.4.4.4"), "x-forwarded-for")
    assert client_key(_req(h)) == (_hash("4.4.4.4"), "x-forwarded-for")
    # no forwarding header at all: socket peer
    assert client_key(_req({"x-real-ip": "1.2.3.4"})) == (_hash("10.0.0.9"), "client")


@pytest.mark.asyncio
async def test_spoofed_headers_do_not_create_buckets_with_secret(client, monkeypatch):
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "s3cret")
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_MINUTE", 100)
    for i in range(4):
        resp = await client.post(
            "/api/trails/narrate", json={"trail_name": "T"},
            headers={"x-real-ip": f"3.3.3.{i}", "x-vercel-forwarded-for": f"2.2.2.{i}"})
        assert resp.status_code == 200
    doc = await _doc()
    assert len(doc["ips"]["auto"]) == 1
