"""AI gating: ai_enabled, per-user quota, refunds, chat ids, feedback, usage logging."""

import pytest

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services import ai_service
from backend.tests.authutil import bearer, login

CHAT = {"query": "easy hike near Boulder"}


@pytest.mark.asyncio
async def test_chat_requires_sign_in(client):
    r = await client.post("/api/chat", json=CHAT)
    assert r.status_code == 401 and r.json()["reason"] == "auth_required"


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url,body", [
    ("post", "/api/chat", CHAT),
    ("post", "/api/itineraries/generate", {"days": 1}),
])
async def test_ai_not_enabled_is_403(client, method, url, body):
    h = login("pilot-wait", ai=False)
    r = await getattr(client, method)(url, json=body, headers=h)
    assert r.status_code == 403 and r.json()["reason"] == "ai_not_enabled"
    # the gate runs before any counter: nothing was counted
    assert await get_db().user_quota.count_documents({}) == 0
    assert await get_db().rate_limits.count_documents({}) == 0


@pytest.mark.asyncio
async def test_chat_returns_message_id_and_usage(client):
    h = login("alice")
    r = await client.post("/api/chat", json=CHAT, headers=h)
    assert r.status_code == 200
    body = r.json()
    msg = await get_db().chat_history.find_one({"role": "assistant"})
    assert body["message_id"] == str(msg["_id"])
    sess = await get_db().sessions.find_one({"session_id": body["session_id"]})
    assert sess["uid"] == "alice"
    usage = await get_db().ai_usage.find_one({"route": "chat"})
    assert usage["uid"] == "alice" and usage["input_tokens"] > 0
    assert usage["output_tokens"] > 0 and usage["estimated"] is True
    assert usage["cost_usd"] > 0 and usage["day"] and usage["model"]
    assert await get_db().ai_usage.count_documents({"route": "chat"}) == 1
    me = (await client.get("/api/me", headers=h)).json()
    assert me["ai_quota"]["used"] == 1
    hist = (await client.get(f"/api/sessions/{body['session_id']}/history", headers=h)).json()
    assert hist["messages"][-1]["message_id"] == body["message_id"]


@pytest.mark.asyncio
async def test_session_ownership(client):
    a, b = login("alice"), login("bob")
    sid = (await client.post("/api/sessions", headers=a)).json()["session_id"]
    assert (await client.get(f"/api/sessions/{sid}", headers=a)).status_code == 200
    assert (await client.get(f"/api/sessions/{sid}", headers=b)).status_code == 404
    assert (await client.get(f"/api/sessions/{sid}/history", headers=b)).status_code == 404
    assert (await client.get(f"/api/sessions/{sid}")).status_code == 401
    assert (await client.post("/api/sessions")).status_code == 401
    # chat with someone else's session id starts a fresh session for the caller
    r = await client.post("/api/chat", json={**CHAT, "session_id": sid}, headers=b)
    assert r.status_code == 200 and r.json()["session_id"] != sid
    assert await get_db().chat_history.count_documents({"session_id": sid}) == 0
    r = await client.post("/api/chat", json={**CHAT, "session_id": sid}, headers=a)
    assert r.json()["session_id"] == sid


@pytest.mark.asyncio
async def test_user_quota_429_with_retry_after(client, monkeypatch):
    monkeypatch.setattr(settings, "USER_AI_DAILY_QUOTA", 2)
    h = login("alice")
    for _ in range(2):
        assert (await client.post("/api/chat", json=CHAT, headers=h)).status_code == 200
    r = await client.post("/api/chat", json=CHAT, headers=h)
    assert r.status_code == 429
    assert r.json()["reason"] == "user_quota" and r.json()["detail"]
    assert 1 <= int(r.headers["Retry-After"]) <= 86401
    # a different user is unaffected
    assert (await client.post("/api/chat", json=CHAT, headers=login("bob"))).status_code == 200
    # rejected calls do not consume quota
    doc = await get_db().user_quota.find_one({"uid": "alice"})
    assert doc["count"] == 2 and doc["day"]


@pytest.mark.asyncio
async def test_unavailable_refunds_user_and_ip_quota(client, monkeypatch):
    monkeypatch.setattr(ai_service, "ensure_ai_ready", lambda *a, **k: _false())
    h = login("alice")
    r = await client.post("/api/chat", json=CHAT, headers=h)
    assert r.status_code == 503
    doc = await get_db().user_quota.find_one({"uid": "alice"})
    assert doc["count"] == 0
    from backend.tests.ratedocs import llm_view
    rl = await llm_view()
    assert rl["total"] == 0 and all(v == 0 for g in rl["ips"].values() for v in g.values())


async def _false():
    return False


@pytest.mark.asyncio
async def test_itinerary_generate_logs_usage(client, monkeypatch):
    import httpx

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    # Pin the model: a local .env may still set OPENAI_CHAT_MODEL.
    monkeypatch.setenv("CHAT_PROVIDER", "openai")
    monkeypatch.setenv("CHAT_MODEL", "gpt-6-luna")
    ai_service.reset_ai_state()

    def handler(request):
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "Day 1: hike"}}],
            "usage": {"prompt_tokens": 1000, "completion_tokens": 500}})

    real = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(handler)))
    h = login("alice")
    r = await client.post("/api/itineraries/generate", json={"days": 1}, headers=h)
    assert r.status_code == 200, r.text
    u = await get_db().ai_usage.find_one({"route": "itinerary"})
    assert (u["input_tokens"], u["output_tokens"], u["estimated"]) == (1000, 500, False)
    assert u["model"] == "gpt-6-luna"
    assert u["cost_usd"] == pytest.approx(0.00035)  # 1000 x $0.10/M + 500 x $0.50/M
    # itineraries are per user
    await client.post("/api/itineraries", json={"title": "mine"}, headers=h)
    assert (await client.get("/api/itineraries", headers=login("bob"))).json()["total"] == 0
    assert (await client.get("/api/itineraries", headers=h)).json()["total"] == 1


@pytest.mark.asyncio
async def test_narrate_open_logs_usage_and_view(client, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    import openai

    class _Usage:
        prompt_tokens, completion_tokens = 200, 60

    class _Msg:
        content = " A fine day. "

    class _Completion:
        choices = [type("C", (), {"message": _Msg()})()]
        usage = _Usage()

    class _Client:
        def __init__(self, **kw):
            self.chat = type("X", (), {"completions": type("Y", (), {
                "create": staticmethod(lambda **k: _async(_Completion()))})()})()

    monkeypatch.setattr(openai, "AsyncOpenAI", _Client)
    await get_db().narrate_cache.delete_many({})  # summaries are cached per trail for 3 hours
    payload = {"trail_name": "Mesa Trail", "trail_id": "cotrex:28996873"}
    r = await client.post("/api/trails/narrate", json=payload)  # signed out
    assert r.status_code == 200 and r.json()["narrative"] == "A fine day."
    assert r.json()["cached"] is False
    await get_db().narrate_cache.delete_many({})  # second visitor gets a fresh call here
    r = await client.post("/api/trails/narrate", json=payload, headers=login("alice", ai=False))
    assert r.status_code == 200 and r.json()["cached"] is False
    rows = await get_db().ai_usage.find({"route": "narrate"}).sort("created_at", 1).to_list(5)
    assert [x["uid"] for x in rows] == [None, "alice"]
    assert rows[0]["input_tokens"] == 200 and rows[0]["estimated"] is False
    views = await get_db().trail_views.find_one({"trail_id": "cotrex:28996873"})
    assert views["count"] == 2 and views["_id"] == f"{views['day']}:cotrex:28996873"
    # a bad token is rejected even on the open route
    r = await client.post("/api/trails/narrate", json=payload, headers={"Authorization": "Bearer x"})
    assert r.status_code == 401


async def _async(value):
    return value


async def _chat(client, h):
    r = await client.post("/api/chat", json=CHAT, headers=h)
    return r.json()["session_id"], r.json()["message_id"]


@pytest.mark.asyncio
async def test_chat_feedback_upsert_and_ownership(client, monkeypatch):
    monkeypatch.setattr(settings, "FEEDBACK_PER_MINUTE", 100)
    h = login("alice")
    sid, mid = await _chat(client, h)
    body = {"message_id": mid, "session_id": sid, "rating": "down",
            "reason": "wrong_facts", "comment": "nope"}
    r = await client.post("/api/chat/feedback", json=body, headers=h)
    assert r.status_code == 200 and r.json() == {"rating": "down", "reason": "wrong_facts"}
    r = await client.post("/api/chat/feedback", json={**body, "rating": "up"}, headers=h)
    assert r.json() == {"rating": "up", "reason": None}
    docs = await get_db().ai_feedback.find({}).to_list(10)
    assert len(docs) == 1 and docs[0]["_id"] == f"alice:{mid}"
    assert docs[0]["rating"] == "up" and docs[0]["question"] == CHAT["query"]
    assert docs[0]["created_at"] <= docs[0]["updated_at"]
    # someone else's message, an unknown id, and signed out
    r = await client.post("/api/chat/feedback", json=body, headers=login("bob"))
    assert r.status_code == 404 and r.json()["reason"] == "not_found"
    r = await client.post("/api/chat/feedback", json={**body, "message_id": "nothex"}, headers=h)
    assert r.status_code == 404
    assert (await client.post("/api/chat/feedback", json=body)).status_code == 401
    # rating is validated
    r = await client.post("/api/chat/feedback", json={**body, "rating": "meh"}, headers=h)
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_chat_feedback_works_without_ai_enabled(client):
    sid, mid = await _chat(client, login("alice"))
    await get_db().users.update_one({"_id": "alice"}, {"$set": {"ai_enabled": False}})
    r = await client.post("/api/chat/feedback", headers=bearer("alice"), json={
        "message_id": mid, "session_id": sid, "rating": "up"})
    assert r.status_code == 200


@pytest.mark.asyncio
async def test_chat_feedback_is_rate_limited(client, monkeypatch):
    monkeypatch.setattr(settings, "FEEDBACK_PER_MINUTE", 1)
    h = login("alice")
    sid, mid = await _chat(client, h)
    body = {"message_id": mid, "session_id": sid, "rating": "up"}
    assert (await client.post("/api/chat/feedback", json=body, headers=h)).status_code == 200
    assert (await client.post("/api/chat/feedback", json=body, headers=h)).status_code == 429


@pytest.mark.asyncio
async def test_narrate_unknown_trail_writes_no_view(client, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    db = get_db()
    before = await db.trail_views.count_documents({})
    for payload in ({"trail_name": "Nope", "trail_id": "cotrex:does-not-exist"},
                    {"trail_name": "No Such Trail Anywhere"}):
        await client.post("/api/trails/narrate", json=payload)
    assert await db.trail_views.count_documents({}) == before
    assert await db.trail_views.count_documents({"trail_id": "cotrex:does-not-exist"}) == 0
