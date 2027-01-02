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
from backend.tests.ratedocs import llm_view
from backend.tests.test_rate_limit import (  # noqa: F401  (autouse fixtures)
    fake_openai, frozen_minute)


def _hash(ip):
    return hashlib.sha256(ip.encode()).hexdigest()[:16]


@pytest_asyncio.fixture
async def client():
    """A signed-in client."""
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                           headers=login()) as ac:
        yield ac
    await close_db()


@pytest_asyncio.fixture
async def anon():
    await connect_db()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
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
    return await llm_view()


@pytest.mark.asyncio
async def test_auto_cap_separate_from_assistant(anon, client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_DAY", 100)
    assert (await _narrate(anon, "5.0.0.1")).status_code == 200
    assert (await _narrate(anon, "5.0.0.2")).status_code == 200
    resp = await _narrate(anon, "5.0.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "auto_global"
    assert "sign in" in resp.json()["detail"].lower()
    # signed-in assistant traffic is unaffected by the exhausted auto budget
    assert (await _chat(client, "5.0.0.4")).status_code == 200
    doc = await _doc()
    assert doc["auto_total"] == 2 and doc["total"] == 3


@pytest.mark.asyncio
async def test_signed_in_narrate_not_blocked_and_not_counted_in_auto(anon, client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 1)
    assert (await _narrate(anon, "5.1.0.1")).status_code == 200
    assert (await _narrate(anon, "5.1.0.2")).status_code == 429
    for _ in range(3):
        assert (await _narrate(client, "5.1.0.3")).status_code == 200
    doc = await _doc()
    assert doc["auto_total"] == 1 and doc["total"] == 4
    assert doc["ips"]["auto"][_hash("5.1.0.3")] == 3  # per-client bucket still counts


@pytest.mark.asyncio
async def test_signed_in_narrate_still_bound_by_global_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 1)
    assert (await _narrate(client, "5.2.0.1")).status_code == 200
    resp = await _narrate(client, "5.2.0.2")
    assert resp.status_code == 429 and resp.json()["limit"] == "global"


@pytest.mark.asyncio
async def test_fake_token_counts_as_anonymous(anon, monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 1)
    assert (await _narrate(anon, "5.3.0.1")).status_code == 200
    resp = await anon.post("/api/trails/narrate", json={"trail_name": "T"},
                           headers={"x-real-ip": "5.3.0.2", "Authorization": "Bearer forged"})
    assert resp.status_code == 429 and resp.json()["limit"] == "auto_global"
    assert (await _doc())["auto_total"] == 1


@pytest.mark.asyncio
async def test_auto_cap_counts_toward_global_cap(client, monkeypatch):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 2)
    assert (await _narrate(client, "6.0.0.1")).status_code == 200
    assert (await _narrate(client, "6.0.0.2")).status_code == 200
    resp = await _chat(client, "6.0.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "global"


@pytest.mark.asyncio
async def test_similar_counts_toward_auto_total(anon):
    resp = await anon.get("/api/trails/similar/nonexistent-trail",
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
async def test_spoofed_headers_do_not_create_buckets_with_secret(anon, monkeypatch):
    client = anon
    monkeypatch.setattr(settings, "PROXY_SHARED_SECRET", "s3cret")
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_MINUTE", 100)
    for i in range(4):
        resp = await client.post(
            "/api/trails/narrate", json={"trail_name": "T"},
            headers={"x-real-ip": f"3.3.3.{i}", "x-vercel-forwarded-for": f"2.2.2.{i}"})
        assert resp.status_code == 200
    doc = await _doc()
    assert len(doc["ips"]["auto"]) == 1


# --- one small document per client, TTL, refunds ---------------------------------------

@pytest.mark.asyncio
async def test_many_clients_make_many_small_documents(anon, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_MINUTE", 1000)
    for i in range(12):
        assert (await _narrate(anon, f"9.0.0.{i}")).status_code == 200
    raw = [d async for d in get_db()["rate_limits"].find({})]
    assert len(raw) == 13  # 12 clients + 1 totals document
    assert all(len(str(d)) < 300 and d["expires_at"].replace(tzinfo=timezone.utc) > datetime.now(timezone.utc) for d in raw)
    assert (await _doc())["total"] == 12


@pytest.mark.asyncio
async def test_day_rejection_and_refund_are_exact(client, monkeypatch):
    from backend.app.services import rate_limit as rl

    monkeypatch.setattr(settings, "RATE_LIMIT_PER_DAY", 1)
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 100)
    assert (await _chat(client, "9.1.0.1")).status_code == 200
    assert (await _chat(client, "9.1.0.1")).status_code == 429
    doc = await _doc()
    assert doc["total"] == 1 and doc["ips"]["assistant"][_hash("9.1.0.1")] == 1
    # refund puts both the total and the client bucket back
    req = Request({"type": "http", "headers": [], "client": ("9.1.0.2", 1)})
    await rl.llm_rate_limit("assistant")(req)
    assert (await _doc())["total"] == 2
    await rl.refund_quota(req)
    doc = await _doc()
    assert doc["total"] == 1 and doc["ips"]["assistant"][_hash("9.1.0.2")] == 0


@pytest.mark.asyncio
async def test_auto_cap_rejection_undoes_the_count(anon, monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 1)
    await _narrate(anon, "9.2.0.1")
    for i in range(3):
        assert (await _narrate(anon, f"9.2.0.{i + 2}")).status_code == 429
    doc = await _doc()
    assert doc["total"] == 1 and doc["auto_total"] == 1
    assert list(doc["ips"]["auto"].values()) == [1] or sum(doc["ips"]["auto"].values()) == 1


@pytest.mark.asyncio
async def test_ttl_index_is_created_idempotently():
    from backend.app.database import ensure_indexes

    await connect_db()
    try:
        await ensure_indexes()
        await ensure_indexes()
        info = await get_db()["rate_limits"].index_information()
        idx = info["rate_limits_expires_ttl"]
        assert idx["key"] == [("expires_at", 1)] and idx["expireAfterSeconds"] == 0
    finally:
        await close_db()


# --- MongoDB failure: per-process counters with divided caps ----------------------------

@pytest.fixture
def mongo_down(monkeypatch):
    from backend.app.services import rate_limit as rl

    async def boom(*a, **k):
        raise RuntimeError("mongo down")

    monkeypatch.setattr(rl, "_mongo_daily", boom)


@pytest.mark.asyncio
async def test_mongo_failure_falls_back_to_divided_memory_caps(client, mongo_down, monkeypatch, caplog):
    monkeypatch.setattr(settings, "LLM_DAILY_CAP", 4)          # 2 per process with 2 instances
    monkeypatch.setattr(settings, "RATE_LIMIT_MAX_INSTANCES", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_PER_MINUTE", 100)
    with caplog.at_level("WARNING"):
        assert (await _chat(client, "8.0.0.1")).status_code == 200
        assert (await _chat(client, "8.0.0.2")).status_code == 200
        resp = await _chat(client, "8.0.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "global"
    assert "per-process counters" in caplog.text


@pytest.mark.asyncio
async def test_mongo_failure_auto_cap_divided_and_assistant_unaffected(anon, client, mongo_down,
                                                                        monkeypatch):
    monkeypatch.setattr(settings, "LLM_AUTO_DAILY_CAP", 4)
    monkeypatch.setattr(settings, "RATE_LIMIT_MAX_INSTANCES", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_AUTO_PER_MINUTE", 100)
    assert (await _narrate(anon, "8.1.0.1")).status_code == 200
    assert (await _narrate(anon, "8.1.0.2")).status_code == 200
    resp = await _narrate(anon, "8.1.0.3")
    assert resp.status_code == 429 and resp.json()["limit"] == "auto_global"
    assert (await _chat(client, "8.1.0.4")).status_code == 200


@pytest.mark.asyncio
async def test_memory_refund_is_exact(mongo_down, monkeypatch):
    from backend.app.services import rate_limit as rl

    req = Request({"type": "http", "headers": [], "client": ("8.2.0.1", 1)})
    await rl.llm_rate_limit("auto")(req)
    assert rl._mem_totals == {"total": 1, "auto_total": 1}
    await rl.refund_quota(req)
    assert rl._mem_totals == {"total": 0, "auto_total": 0}


@pytest.mark.asyncio
async def test_feedback_group_also_falls_back(anon, monkeypatch):
    from backend.app.services import rate_limit as rl

    def boom():
        raise RuntimeError("mongo down")

    monkeypatch.setattr(rl, "get_db", boom)
    monkeypatch.setattr(settings, "FEEDBACK_PER_DAY", 2)      # 1 per process
    monkeypatch.setattr(settings, "RATE_LIMIT_MAX_INSTANCES", 2)
    dep = rl.feedback_rate_limit()
    req = Request({"type": "http", "headers": [], "client": ("8.3.0.1", 1)})
    await dep(req)
    with pytest.raises(rl.RateLimitExceeded):
        await dep(req)


def test_pipeline_pool_is_bounded_and_env_sized(monkeypatch):
    from backend.app.services import ai_service

    monkeypatch.setattr(ai_service, "_pipeline_executor", None)
    monkeypatch.setenv("AI_PIPELINE_WORKERS", "3")
    pool = ai_service._pipeline_pool()
    try:
        assert pool._max_workers == 3 and ai_service._pipeline_pool() is pool
    finally:
        pool.shutdown(wait=False)
        monkeypatch.setattr(ai_service, "_pipeline_executor", None)
    monkeypatch.setenv("AI_PIPELINE_WORKERS", "junk")
    assert ai_service._pipeline_workers() == 16


@pytest.mark.asyncio
async def test_signed_in_token_is_decoded_once(client, monkeypatch):
    from backend.app.services import auth

    calls = []
    real = auth.verify_id_token

    async def counting(token):
        calls.append(token)
        return await real(token)

    monkeypatch.setattr(auth, "verify_id_token", counting)
    assert (await _narrate(client, "4.0.0.1")).status_code == 200
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_bad_token_on_narrate_is_still_401(anon):
    resp = await anon.post("/api/trails/narrate", json={"trail_name": "T"},
                           headers={"Authorization": "Bearer forged"})
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_seasonal_ignores_sample_and_hidden_reviews(monkeypatch):
    from backend.app.services import seasonal_analyzer as sa

    monkeypatch.setattr(settings, "SHOW_SAMPLE_REVIEWS", False)
    monkeypatch.setattr(sa, "_fetch_weather_monthly",
                        lambda *a, **k: {m: {"temp_f": 60.0, "precip_in": 1.0} for m in range(1, 13)})
    await connect_db()
    try:
        db = get_db()
        await db.reviews.delete_many({"trail_name": "Seasonal Probe"})
        base = {"trail_name": "Seasonal Probe", "trail_id": "sp1"}
        await db.reviews.insert_many([
            {**base, "uid": "u1", "hike_date": "2026-07-04"},                       # real
            {**base, "uid": None, "hike_date": "2026-01-04"},                       # no user
            {**base, "uid": "u2", "is_sample": True, "hike_date": "2026-01-05"},    # sample
            {**base, "uid": "u3", "hidden": True, "hike_date": "2026-01-06"},       # hidden
        ])
        plain = await sa.analyze_seasonal_scores(db, "Seasonal Probe", 39.0, -105.0, "sp1")
        assert plain["best_months"][0] == 7 and 1 not in plain["best_months"][:1]
        await db.reviews.delete_many({"trail_name": "Seasonal Probe"})
    finally:
        await close_db()
