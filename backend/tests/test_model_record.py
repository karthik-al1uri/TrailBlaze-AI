"""The model that answered is recorded (ai_usage, the saved message, /admin), with the fallback chain."""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from ai import llm_config as cfg
from backend.app.config import settings
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services import ai_service
from backend.conftest import FakeChatModel
from backend.tests.authutil import login
from backend.tests.test_chat_stream import parse_sse


@pytest_asyncio.fixture
async def client():
    await connect_db()
    await ai_service.initialize_ai()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                           headers=login()) as ac:
        yield ac
    await close_db()


class Limited(FakeChatModel):
    """The primary: rate limited on every call."""

    def invoke(self, messages):
        e = RuntimeError("rate limited")
        e.status_code = 429  # type: ignore[attr-defined]
        raise e

    def stream(self, messages):
        self.invoke(messages)
        yield


@pytest.fixture
def chained(monkeypatch):
    import ai.langgraph.agents as agents

    monkeypatch.setattr(agents, "_get_llm", lambda: cfg.FallbackLLM(
        Limited(), FakeChatModel(), "gpt-6-luna", "gpt-4o-mini", 1.0))


@pytest.mark.asyncio
async def test_plain_answer_records_the_primary_model(client):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    done = parse_sse(r.text)[-1][1]
    usage = await get_db().ai_usage.find_one({"route": "chat"})
    assert usage["model"] == cfg.chat_model() and "fallback_reason" not in usage
    msg = await get_db().chat_history.find_one({"session_id": done["session_id"], "role": "assistant"})
    assert msg["model"] == cfg.chat_model() and "fallback_reason" not in msg


@pytest.mark.asyncio
async def test_stream_fallback_records_and_prices_the_answering_model(client, chained):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    events = parse_sse(r.text)
    done = events[-1][1]
    assert events[-1][0] == "done" and done["answer"]
    usage = await get_db().ai_usage.find_one({"route": "chat"})
    assert usage["model"] == "gpt-4o-mini" and usage["fallback_reason"] == "429"
    want, _ = __import__("backend.app.services.usage", fromlist=["x"]).cost_usd(
        "gpt-4o-mini", usage["input_tokens"], usage["output_tokens"])
    assert usage["cost_usd"] == want
    msg = await get_db().chat_history.find_one({"session_id": done["session_id"], "role": "assistant"})
    assert (msg["model"], msg["fallback_reason"]) == ("gpt-4o-mini", "429")


@pytest.mark.asyncio
async def test_non_stream_fallback_records_the_model(client, chained):
    r = await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})
    assert r.status_code == 200 and r.json()["answer"]
    usage = await get_db().ai_usage.find_one({"route": "chat"})
    assert (usage["model"], usage["fallback_reason"]) == ("gpt-4o-mini", "429")


@pytest.mark.asyncio
async def test_a_mixed_request_is_priced_per_call():
    from backend.app.services.usage import cost_usd, log_usage

    await connect_db()
    try:
        calls = [{"model": "gpt-6-luna", "input_tokens": 1000, "output_tokens": 10},
                 {"model": "gemma-4-31b-it", "input_tokens": 3000, "output_tokens": 300}]
        await log_usage("u", "chat", "gemma-4-31b-it", 4000, 310, calls=calls)
        doc = await get_db().ai_usage.find_one({"route": "chat"})
        assert doc["model"] == "gemma-4-31b-it"
        assert doc["cost_usd"] == round(cost_usd("gpt-6-luna", 1000, 10)[0], 8)  # Gemma is free
    finally:
        await close_db()


@pytest.mark.asyncio
async def test_admin_questions_and_overview_show_the_model(client, monkeypatch, chained):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "boss@example.com")
    await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})
    await client.post("/api/chat", json={"query": "Find a hard hike near Aspen"})
    boss = login("boss")
    q = (await client.get("/api/admin/questions?days=7&limit=5", headers=boss)).json()
    assert {r["model"] for r in q["recent"]} == {"gpt-4o-mini"}
    assert {r["question"] for r in q["recent"]} == {"Find an easy hike near Boulder",
                                                    "Find a hard hike near Aspen"}
    assert q["recent"][0]["fallback_reason"] == "429"
    o = (await client.get("/api/admin/overview", headers=boss)).json()
    assert o["ai_models_today"] == [{"model": "gpt-4o-mini", "calls": 2, "fallbacks": 2}]


@pytest.mark.asyncio
async def test_thumbs_down_carries_the_model(client, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "boss@example.com")
    r = await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})
    body = r.json()
    await client.post("/api/chat/feedback", json={
        "session_id": body["session_id"], "message_id": body["message_id"],
        "rating": "down", "reason": "not_helpful"})
    q = (await client.get("/api/admin/questions", headers=login("boss"))).json()
    assert q["thumbs_down"][0]["model"] == cfg.chat_model()
