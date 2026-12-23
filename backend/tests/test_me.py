"""GET/DELETE /api/me."""

import pytest

from backend.app.database import get_db
from backend.tests.authutil import login


@pytest.mark.asyncio
async def test_me_shape_and_quota(client, monkeypatch):
    from backend.app.config import settings
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "boss@example.com")
    h = login("alice", ai=True)
    me = (await client.get("/api/me", headers=h)).json()
    assert set(me) == {"ai_access", "uid", "name", "email", "photo_url", "ai_enabled", "is_admin", "ai_quota"}
    assert me["uid"] == "alice" and me["ai_enabled"] is True and me["is_admin"] is False
    assert me["ai_quota"]["limit"] == settings.USER_AI_DAILY_QUOTA
    assert me["ai_quota"]["used"] == 0
    assert me["ai_quota"]["resets_at"].endswith("Z")
    assert (await client.get("/api/me", headers=login("boss"))).json()["is_admin"] is True
    doc = await get_db().users.find_one({"_id": "alice"})
    assert doc["last_seen_at"] and doc["created_at"]


@pytest.mark.asyncio
async def test_delete_me_removes_everything(client):
    h = login("gone")
    other = login("stays")
    db = get_db()
    sid = (await client.post("/api/sessions", headers=h)).json()["session_id"]
    await client.post("/api/chat", json={"query": "easy hike near Boulder", "session_id": sid}, headers=h)
    rv = await client.post("/api/reviews", headers=h, json={
        "trail_name": "Mesa Trail", "trail_id": "cotrex:28996873", "rating": 4})
    assert rv.status_code == 201
    await client.post("/api/itineraries", headers=h, json={"title": "x"})
    await db.ai_feedback.insert_one({"_id": "gone:1", "uid": "gone"})
    await client.post("/api/sessions", headers=other)
    n_other_reviews = await db.reviews.count_documents({"uid": "stays"})

    assert (await db.ai_usage.count_documents({"uid": "gone"})) >= 1
    r = await client.delete("/api/me", headers=h)
    assert r.status_code == 204
    for coll in ("users",):
        assert await db[coll].count_documents({"_id": "gone"}) == 0
    for coll in ("sessions", "reviews", "ai_feedback", "user_quota", "itineraries", "ai_usage"):
        assert await db[coll].count_documents({"uid": "gone"}) == 0, coll
    assert await db.chat_history.count_documents({"session_id": sid}) == 0
    assert await db.ai_usage.count_documents({"uid": {"$exists": False}}) >= 1  # cost rows kept
    assert await db.sessions.count_documents({"uid": "stays"}) == 1
    assert await db.reviews.count_documents({"uid": "stays"}) == n_other_reviews
