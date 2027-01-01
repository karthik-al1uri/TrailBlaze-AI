"""Ask AI answer quality through the routes: the replace event, the saved answer, cards, follow-ups."""

import json

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from ai.eval.fakes import FakeAgentModel
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services import ai_service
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


@pytest.fixture
def inventing_model(monkeypatch):
    import ai.langgraph.agents as agents
    monkeypatch.setattr(agents, "_get_llm", lambda: FakeAgentModel(invent=True))


@pytest.fixture
def honest_model(monkeypatch):
    import ai.langgraph.agents as agents
    monkeypatch.setattr(agents, "_get_llm", lambda: FakeAgentModel())


@pytest.mark.asyncio
async def test_replace_event_carries_the_checked_text_and_only_that_is_saved(client, inventing_model):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    events = parse_sse(r.text)
    names = [n for n, _ in events]
    assert names.count("replace") == 1 and names[-1] == "done"
    assert names.index("replace") > max(i for i, n in enumerate(names) if n == "delta")
    streamed = "".join(d["text"] for n, d in events if n == "delta")
    replaced = next(d["text"] for n, d in events if n == "replace")
    done = events[-1][1]
    assert "Phantom Ridge" in streamed and "Phantom" not in replaced
    assert done["answer"] == replaced
    saved = await get_db().chat_history.find({"session_id": done["session_id"]}).to_list(10)
    assert [m["role"] for m in saved] == ["user", "assistant"]
    assert saved[1]["content"] == replaced and "Phantom" not in saved[1]["content"]
    # the trail cards are the trails the checked answer names, as structured data
    assert done["trail_ids"] and [t["trail_id"] for t in done["trails_referenced"]] == done["trail_ids"]
    assert saved[1]["trails"] == [{"trail_id": t["trail_id"], "name": t["name"]} for t in done["trails_referenced"]]


@pytest.mark.asyncio
async def test_no_replace_event_for_a_clean_answer_and_existing_events_are_unchanged(client, honest_model):
    r = await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})
    names = [n for n, _ in parse_sse(r.text)]
    assert "replace" not in names
    assert names[0] == "meta" and names[-1] == "done" and "status" in names and "delta" in names


@pytest.mark.asyncio
async def test_plain_json_chat_returns_the_checked_answer_and_trail_ids(client, inventing_model):
    r = await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})
    body = r.json()
    assert "Phantom" not in body["answer"] and body["trail_ids"]
    assert body["trails_referenced"][0]["trail_id"] == body["trail_ids"][0]


@pytest.mark.asyncio
async def test_follow_up_resolves_against_the_trail_the_first_answer_showed(client, honest_model):
    first = (await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})).json()
    shown = first["trail_ids"]
    assert len(shown) == 1
    second = (await client.post("/api/chat", json={
        "query": "How long is it?", "session_id": first["session_id"]})).json()
    assert second["trail_ids"] == shown                                   # "it" = the one trail shown


@pytest.mark.asyncio
async def test_app_context_open_trail_is_used_and_junk_is_ignored(client, honest_model):
    first = (await client.post("/api/chat", json={"query": "Find an easy hike near Boulder"})).json()
    tid = first["trail_ids"][0]
    r = await client.post("/api/chat", json={
        "query": "How long is it?", "app_context": {
            "open_trail": tid, "evil": "<script>", "user_location": {"lat": "x"}, "place": "a" * 500}})
    assert r.status_code == 200 and r.json()["trail_ids"] == [tid]
    bad = await client.post("/api/chat", json={"query": "How long is it?", "app_context": "nonsense"})
    assert bad.status_code == 422                                       # not an object: rejected up front


@pytest.mark.asyncio
async def test_app_context_questions_are_never_served_from_the_shared_answer_cache(client, honest_model):
    key = ai_service.answer_cache_key("easy hikes near boulder", [], "en", {"place": "Boulder"})
    assert key is None and ai_service.answer_cache_key("easy hikes near boulder", [], "en") is not None


@pytest.mark.asyncio
async def test_gemma_thought_block_is_never_saved(client, monkeypatch):
    import ai.langgraph.agents as agents
    from langchain_core.messages import AIMessageChunk

    class Thinking(FakeAgentModel):
        def stream(self, messages):
            yield AIMessageChunk(content="<thought>secret reasoning</thought>\n")
            yield from super().stream(messages)

    monkeypatch.setattr(agents, "_get_llm", lambda: Thinking())
    events = parse_sse((await client.post("/api/chat/stream", json={"query": "Find an easy hike near Boulder"})).text)
    assert "secret" not in json.dumps(events)
    saved = await get_db().chat_history.find({"role": "assistant"}).to_list(5)
    assert saved and "secret" not in saved[0]["content"] and "thought" not in saved[0]["content"]
