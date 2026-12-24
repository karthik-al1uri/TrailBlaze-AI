"""Streaming chat: happy path, a stream that breaks, unavailable, quota and refunds, no cross-user cache."""

import json
import threading
from types import SimpleNamespace

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.config import settings
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.routes import chat as chat_route
from backend.app.services import ai_service
from backend.conftest import FakeChatModel
from backend.tests.authutil import login


@pytest_asyncio.fixture
async def client():
    await connect_db()
    await ai_service.initialize_ai()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test",
                           headers=login()) as ac:
        yield ac
    await close_db()


def parse_sse(text: str):
    events = []
    for block in text.strip().split("\n\n"):
        name, data = "message", ""
        for line in block.split("\n"):
            if line.startswith("event:"):
                name = line[6:].strip()
            elif line.startswith("data:"):
                data += line[5:].strip()
        events.append((name, json.loads(data)))
    return events


async def user_quota_count(uid="test-user"):
    doc = await get_db().user_quota.find_one({"uid": uid})
    return doc["count"] if doc else 0


@pytest.mark.asyncio
async def test_stream_happy_path(client):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    assert "no-transform" in r.headers["cache-control"]
    events = parse_sse(r.text)
    names = [n for n, _ in events]
    assert names[0] == "meta" and names[-1] == "done"
    assert names.count("delta") > 3  # written in pieces, not one block
    assert [d["step"] for n, d in events if n == "status"][0] == "routing"
    done = events[-1][1]
    streamed = "".join(d["text"] for n, d in events if n == "delta")
    assert done["answer"] == streamed.strip()
    assert done["route"] == "trail" and done["trails_referenced"]
    assert done["message_id"] and done["session_id"] == events[0][1]["session_id"]
    # saved once, as the finished answer
    saved = await get_db().chat_history.find({"session_id": done["session_id"]}).to_list(10)
    assert [m["role"] for m in saved] == ["user", "assistant"]
    assert str(saved[1]["_id"]) == done["message_id"] and saved[1]["content"] == done["answer"]
    assert await user_quota_count() == 1


@pytest.mark.asyncio
async def test_accept_header_on_chat_streams_and_plain_json_still_works(client):
    r = await client.post("/api/chat", json={"query": "easy trail near Boulder"},
                          headers={"Accept": "text/event-stream"})
    assert r.headers["content-type"].startswith("text/event-stream")
    assert parse_sse(r.text)[-1][0] == "done"
    plain = await client.post("/api/chat", json={"query": "a different easy trail near Golden"})
    assert plain.status_code == 200 and plain.json()["answer"]


@pytest.mark.asyncio
async def test_timings_are_stored_without_prompts(client):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    doc = await get_db().ai_usage.find_one({"route": "chat"})
    assert doc["outcome"] == "ok" and doc["route_label"] == "trail" and doc["cached"] is False
    assert {"routing", "embedding", "retrieval", "synthesis", "total"} <= set(doc["timings"])
    assert all(isinstance(v, float) for v in doc["timings"].values())
    assert "Boulder" not in json.dumps({k: v for k, v in doc.items() if k != "_id"}, default=str)


@pytest.mark.asyncio
async def test_timing_log_line_has_no_user_text(client, caplog):
    with caplog.at_level("WARNING"):
        await client.post("/api/chat/stream", json={"query": "secret-question easy hike near Boulder"})
    lines = [m for m in caplog.messages if m.startswith("ai_timing")]
    assert len(lines) == 1 and "total=" in lines[0] and "router=rule" in lines[0]
    assert "secret-question" not in lines[0] and "Boulder" not in lines[0]


@pytest.mark.asyncio
async def test_break_mid_stream_saves_nothing_and_keeps_quota(client, monkeypatch):
    def broken(self, messages):
        for i, chunk in enumerate(["Partial ", "answer ", "that "]):
            from langchain_core.messages import AIMessageChunk
            yield AIMessageChunk(content=chunk)
        raise ConnectionError("upstream dropped")

    monkeypatch.setattr(FakeChatModel, "stream", broken)
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    events = parse_sse(r.text)
    names = [n for n, _ in events]
    assert "delta" in names and names[-1] == "error" and "done" not in names
    assert events[-1][1] == {"reason": "assistant_unavailable", "refunded": False}
    session_id = events[0][1]["session_id"]
    roles = [m["role"] async for m in get_db().chat_history.find({"session_id": session_id})]
    assert roles == ["user"]  # the partial text was never saved as an answer
    assert await user_quota_count() == 1  # the model wrote text, so the question counts
    assert (await get_db().ai_usage.find_one({"route": "chat"}))["outcome"] == "error"


@pytest.mark.asyncio
async def test_failure_before_any_model_call_refunds(client, monkeypatch):
    import ai.langgraph.agents as agents

    def boom(state, faiss_index):
        raise RuntimeError("index exploded")

    monkeypatch.setattr(agents, "vector_agent", boom)
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    events = parse_sse(r.text)
    assert events[-1] == ("error", {"reason": "assistant_unavailable", "refunded": True})
    assert await user_quota_count() == 0
    assert await get_db().ai_usage.count_documents({}) == 0


@pytest.mark.asyncio
async def test_non_stream_failure_before_llm_call_refunds_quota(client, monkeypatch):
    """The old bug: any pipeline exception skipped the refund, even with no model call."""
    async def boom(*a, **k):
        raise RuntimeError("before any model call")

    monkeypatch.setattr(ai_service, "run_query", boom)
    r = await client.post("/api/chat", json={"query": "easy hike"})
    assert r.status_code == 503 and r.json()["reason"] == "assistant_unavailable"
    assert await user_quota_count() == 0


@pytest.mark.asyncio
async def test_non_stream_failure_after_llm_call_keeps_quota(client, monkeypatch):
    async def boom(*a, **k):
        e = RuntimeError("after the router call")
        e.llm_usage = [{"input_tokens": 10, "output_tokens": 1, "estimated": False}]
        raise e

    monkeypatch.setattr(ai_service, "run_query", boom)
    r = await client.post("/api/chat", json={"query": "easy hike"})
    assert r.status_code == 503
    assert await user_quota_count() == 1


@pytest.mark.asyncio
async def test_unavailable_before_stream_is_json_503_and_refunded(client, monkeypatch):
    ai_service.reset_ai_state()
    monkeypatch.setattr(ai_service, "_ai_state", "failed")
    r = await client.post("/api/chat/stream", json={"query": "easy hike"})
    assert r.status_code == 503
    assert r.json() == {"detail": "The assistant is unavailable right now. Please try again in a minute.",
                        "reason": "assistant_unavailable"}
    assert await user_quota_count() == 0


@pytest.mark.asyncio
async def test_user_quota_applies_to_the_stream(client, monkeypatch):
    monkeypatch.setattr(settings, "USER_AI_DAILY_QUOTA", 1)
    first = await client.post("/api/chat/stream", json={"query": "easy hike near Boulder"})
    assert parse_sse(first.text)[-1][0] == "done"
    second = await client.post("/api/chat/stream", json={"query": "hard hike near Aspen"})
    assert second.status_code == 429 and second.json()["reason"] == "user_quota"


@pytest.mark.asyncio
async def test_ai_gate_applies_to_the_stream(client):
    r = await client.post("/api/chat/stream", json={"query": "easy hike"}, headers=login("nope", ai=False))
    assert r.status_code == 403 and r.json()["reason"] == "ai_not_enabled"


@pytest.mark.asyncio
async def test_cached_answer_counts_toward_quota_and_is_not_shared_with_history(client):
    q = {"query": "Find an easy hike near Boulder"}
    a = parse_sse((await client.post("/api/chat/stream", json=q)).text)[-1][1]
    r = await client.post("/api/chat/stream", json=q, headers=login("other-user"))
    b = parse_sse(r.text)[-1][1]
    assert b["answer"] == a["answer"] and b["message_id"] != a["message_id"]
    assert b["session_id"] != a["session_id"]
    docs = await get_db().ai_usage.find({"route": "chat"}).sort("created_at", 1).to_list(10)
    assert [d["cached"] for d in docs] == [False, True]
    assert docs[1]["input_tokens"] == 0 and docs[1]["uid"] == "other-user"
    assert await user_quota_count("other-user") == 1  # a cached answer is still one question
    # a follow-up (the session now has history) is never answered from the cache
    follow = parse_sse((await client.post(
        "/api/chat/stream", json={**q, "session_id": b["session_id"]}, headers=login("other-user"))).text)[-1][1]
    docs = await get_db().ai_usage.find({"route": "chat"}).sort("created_at", 1).to_list(10)
    assert docs[-1]["cached"] is False and follow["message_id"]


@pytest.mark.asyncio
async def test_client_leaving_before_text_refunds_and_after_text_does_not(client, monkeypatch):
    """A cancelled stream: refund only when no model call finished and no text was written."""
    refunds = []

    async def fake_refund(request):
        refunds.append(1)

    monkeypatch.setattr(chat_route, "refund_quota", fake_refund)
    gate = threading.Event()
    real_stream = FakeChatModel.stream

    def slow(self, messages):
        gate.wait(5)
        yield from real_stream(self, messages)

    monkeypatch.setattr(FakeChatModel, "stream", slow)
    user = {"uid": "test-user"}
    request = SimpleNamespace(state=SimpleNamespace())
    body = chat_route.ChatRequest(query="Find an easy hike near Boulder")

    # Left before the model wrote anything (rule router: no model call yet).
    gen = chat_route.stream_events(body, request, user, "s1", [])
    assert (await gen.__anext__()).startswith("event: meta")
    assert (await gen.__anext__()).startswith("event: status")
    await gen.aclose()
    gate.set()
    for task in list(chat_route._background):
        await task
    assert refunds == [1]

    # Left after text had streamed: the spend is real, no refund.
    gate.set()
    request2 = SimpleNamespace(state=SimpleNamespace())
    gen2 = chat_route.stream_events(body, request2, user, "s2", [])
    async for chunk in gen2:
        if chunk.startswith("event: delta"):
            break
    await gen2.aclose()
    for task in list(chat_route._background):
        await task
    assert refunds == [1]
    doc = await get_db().ai_usage.find_one({"outcome": "cancelled"})
    assert doc is not None
