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


async def _wait_for(event: threading.Event, seconds: float = 5.0) -> None:
    import asyncio
    for _ in range(int(seconds * 100)):
        if event.is_set():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("worker never reached the model call")


@pytest.mark.asyncio
async def test_client_leaving_refunds_only_when_no_paid_call_was_started(client, monkeypatch):
    """A cancelled stream: refund only when no paid model call was started (CR-04)."""
    import ai.langgraph.agents as agents
    refunds = []

    async def fake_refund(request):
        refunds.append(1)

    monkeypatch.setattr(chat_route, "refund_quota", fake_refund)
    gate = threading.Event()
    at_retrieval = threading.Event()
    real_vector = agents.vector_agent

    def slow_retrieval(state, faiss_index):
        at_retrieval.set()
        gate.wait(5)
        return real_vector(state, faiss_index)

    monkeypatch.setattr(agents, "vector_agent", slow_retrieval)
    user = {"uid": "test-user"}
    body = chat_route.ChatRequest(query="Find an easy hike near Boulder")

    # Left during retrieval (rule router, no model call yet): nothing was spent, refund.
    gen = chat_route.stream_events(body, SimpleNamespace(state=SimpleNamespace()), user, "s1", [])
    async for chunk in gen:
        if chunk.startswith("event: status") and "searching" in chunk:
            break
    await _wait_for(at_retrieval)
    await gen.aclose()
    gate.set()
    for task in list(chat_route._background):
        await task
    assert refunds == [1]

    # Left after text had streamed: the spend is real, no refund.
    gen2 = chat_route.stream_events(body, SimpleNamespace(state=SimpleNamespace()), user, "s2", [])
    async for chunk in gen2:
        if chunk.startswith("event: delta"):
            break
    await gen2.aclose()
    for task in list(chat_route._background):
        await task
    assert refunds == [1]
    assert await get_db().ai_usage.find_one({"outcome": "cancelled"}) is not None


@pytest.mark.asyncio
async def test_disconnect_during_the_router_call_is_not_refunded(client, monkeypatch):
    """The router model call is in flight (cannot be cancelled) when the client leaves."""
    import ai.langgraph.agents as agents
    refunds, entered, gate = [], threading.Event(), threading.Event()

    async def fake_refund(request):
        refunds.append(1)

    def slow_router(self, messages):
        entered.set()
        gate.wait(5)
        return SimpleNamespace(content="trail", usage_metadata=None)

    monkeypatch.setattr(chat_route, "refund_quota", fake_refund)
    monkeypatch.setattr(agents, "rules_enabled", lambda: False)
    monkeypatch.setattr(agents, "rule_route", lambda *a, **k: None)
    monkeypatch.setattr(FakeChatModel, "invoke", slow_router, raising=False)
    body = chat_route.ChatRequest(query="hmm, what should I do this weekend")
    gen = chat_route.stream_events(body, SimpleNamespace(state=SimpleNamespace()),
                                   {"uid": "test-user"}, "s1", [])
    await gen.__anext__()  # meta
    await gen.__anext__()  # status routing
    await _wait_for(entered)
    await gen.aclose()
    gate.set()
    import asyncio
    await asyncio.sleep(0.3)  # let the worker thread finish before the loop closes
    for task in list(chat_route._background):
        await task
    assert refunds == []
    assert (await get_db().ai_usage.find_one({"outcome": "cancelled"})) is not None


@pytest.mark.asyncio
async def test_disconnect_during_synthesis_keeps_the_quota_charged_once(client, monkeypatch):
    """The client cancels while the synthesis call is in flight and has produced no text."""
    import asyncio
    entered, gate = threading.Event(), threading.Event()

    def silent(self, messages):
        entered.set()
        gate.wait(5)  # the request is sent and billed; no token has come back yet
        return
        yield

    monkeypatch.setattr(FakeChatModel, "stream", silent)
    task = asyncio.ensure_future(
        client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"}))
    await _wait_for(entered)
    assert await user_quota_count() == 1
    task.cancel()
    try:
        await task
    except BaseException:
        pass
    gate.set()
    await asyncio.sleep(0.3)
    for t in list(chat_route._background):
        await t
    assert await user_quota_count() == 1  # charged once, not refunded
    doc = await get_db().ai_usage.find_one({"outcome": "cancelled"})
    assert doc is not None
    assert await get_db().chat_history.count_documents({"role": "assistant"}) == 0


@pytest.mark.asyncio
async def test_cold_start_sends_status_and_keepalives_before_the_warmup_ends(client, monkeypatch):
    """CR-16: the stream starts at once, keep-alives flow during the wait, then the answer."""
    import asyncio
    release = asyncio.Event()

    async def slow_ready(timeout=45):
        await release.wait()
        return True

    monkeypatch.setattr(ai_service, "ensure_ai_ready", slow_ready)
    monkeypatch.setattr(ai_service, "ai_ready_now", lambda: False)
    monkeypatch.setattr(chat_route, "KEEPALIVE_SECONDS", 0.05)
    body = chat_route.ChatRequest(query="Find an easy hike near Boulder")
    gen = chat_route.warming_events(body, SimpleNamespace(state=SimpleNamespace()),
                                    {"uid": "test-user"})
    assert (await gen.__anext__()) == 'event: status\ndata: {"step":"starting"}\n\n'
    assert (await gen.__anext__()) == ": keep-alive\n\n"
    assert (await gen.__anext__()) == ": keep-alive\n\n"
    release.set()
    names = [c.split("\n")[0] for c in [x async for x in gen]]
    assert names[0] == "event: meta" and names[-1] == "event: done"


@pytest.mark.asyncio
async def test_cold_start_over_http_answers_after_a_slow_warmup(client, monkeypatch):
    import asyncio
    real = ai_service.ensure_ai_ready

    async def slow_ready(timeout=45):
        await asyncio.sleep(0.2)
        return await real(timeout)

    monkeypatch.setattr(ai_service, "ensure_ai_ready", slow_ready)
    monkeypatch.setattr(ai_service, "ai_ready_now", lambda: False)
    monkeypatch.setattr(chat_route, "KEEPALIVE_SECONDS", 0.05)
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    assert r.status_code == 200
    assert r.text.startswith('event: status\ndata: {"step":"starting"}')
    assert ": keep-alive" in r.text
    names = [n for n, _ in parse_sse("\n\n".join(
        b for b in r.text.strip().split("\n\n") if not b.startswith(":")))]
    assert names[0] == "status" and names[1] == "meta" and names[-1] == "done"


@pytest.mark.asyncio
async def test_warmup_failing_after_the_stream_started_sends_error_and_refunds(client, monkeypatch):
    async def failed(timeout=45):
        return False

    monkeypatch.setattr(ai_service, "ensure_ai_ready", failed)
    monkeypatch.setattr(ai_service, "ai_ready_now", lambda: False)
    r = await client.post("/api/chat/stream", json={"query": "easy hike"})
    assert r.status_code == 200
    events = parse_sse(r.text)
    assert events[0] == ("status", {"step": "starting"})
    assert events[-1] == ("error", {"reason": "assistant_unavailable", "refunded": True})
    assert await user_quota_count() == 0
    assert await get_db().chat_history.count_documents({}) == 0  # no dangling user message
