"""Admin API: every route is 401 signed out, 403 for non-admins, works for admins."""

from datetime import datetime, timezone

import pytest

from backend.app.config import settings
from backend.app.database import get_db
from backend.tests.authutil import login

TID = "cotrex:28996873"

ROUTES = [
    ("get", "/api/admin/overview", None),
    ("get", "/api/admin/users", None),
    ("patch", "/api/admin/users/someone", {"ai_enabled": True}),
    ("get", "/api/admin/questions", None),
    ("get", "/api/admin/reviews", None),
    ("post", "/api/admin/reviews/000000000000000000000000/hide", {"hidden": True}),
    ("get", "/api/admin/client-errors", None),
    ("get", "/api/admin/feedback", None),
    ("get", "/api/admin/top-trails", None),
    ("get", "/api/admin/access-requests", None),
    ("post", "/api/admin/access-requests/someone", {"decision": "approve"}),
    ("get", "/api/admin/export", None),
]


@pytest.fixture(autouse=True)
def _admins(monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "Boss@Example.com, other@example.com")


async def _call(client, method, url, body, headers=None):
    kw = {"headers": headers}
    if body is not None:
        kw["json"] = body
    return await getattr(client, method)(url, **kw)


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url,body", ROUTES)
async def test_signed_out_and_non_admin(client, method, url, body):
    r = await _call(client, method, url, body)
    assert r.status_code == 401 and r.json()["reason"] == "auth_required"
    r = await _call(client, method, url, body, login("alice"))
    assert r.status_code == 403 and r.json()["reason"] == "admin_only"
    r = await _call(client, method, url, body, {"Authorization": "Bearer bad"})
    assert r.status_code == 401 and r.json()["reason"] == "auth_invalid"


@pytest.mark.asyncio
async def test_overview(client):
    boss = login("boss", ai=False)
    login("alice", ai=True)
    login("bob", ai=False)
    db = get_db()
    day = f"{datetime.now(timezone.utc):%Y-%m-%d}"
    await db.ai_usage.insert_many([
        {"day": day, "uid": "alice", "route": "chat", "model": "gpt-4o-mini",
         "input_tokens": 100, "output_tokens": 50, "estimated": False, "cost_usd": 0.1},
        {"day": day, "uid": None, "route": "narrate", "model": "gpt-4o-mini",
         "input_tokens": 10, "output_tokens": 5, "estimated": False, "cost_usd": 0.05},
    ])
    await db.ai_feedback.insert_many([
        {"_id": "a:1", "uid": "alice", "rating": "up"}, {"_id": "a:2", "uid": "alice", "rating": "down"},
        {"_id": "a:3", "uid": "alice", "rating": "up"}])
    r = await client.get("/api/admin/overview?days=3", headers=boss)
    assert r.status_code == 200
    o = r.json()
    assert o["users_total"] == 3 and o["users_ai_enabled"] == 1 and o["active_users_7d"] == 3
    assert len(o["ai_by_day"]) == 3 and o["ai_by_day"][-1]["day"] == day
    assert o["ai_by_day"][-1]["calls"] == 2 and o["ai_by_day"][-1]["input_tokens"] == 110
    assert o["ai_cost_total_usd"] == pytest.approx(0.15)
    assert o["thumbs"]["up"] == 2 and o["thumbs"]["down"] == 1
    assert o["thumbs"]["up_rate"] == pytest.approx(0.667, abs=0.001)
    for k in ("reviews_total", "reviews_reported", "client_errors_7d", "feedback_new"):
        assert isinstance(o[k], int)


@pytest.mark.asyncio
async def test_users_and_patch_ai_enabled(client):
    boss = login("boss")
    login("alice", ai=False)
    await client.post("/api/reviews", headers=login("bob"), json={
        "trail_id": TID, "trail_name": "Mesa Trail", "rating": 3})
    rows = (await client.get("/api/admin/users", headers=boss)).json()
    by = {x["uid"]: x for x in rows}
    assert set(by["alice"]) == {"uid", "name", "email", "photo_url", "created_at", "last_seen_at",
                                "ai_enabled", "is_admin", "ai_calls_today", "ai_calls_total",
                                "reviews_count"}
    assert by["boss"]["is_admin"] is True and by["alice"]["is_admin"] is False
    assert by["bob"]["reviews_count"] == 1 and by["alice"]["ai_enabled"] is False
    created = [x["created_at"] for x in rows]
    assert created == sorted(created, reverse=True)

    r = await client.patch("/api/admin/users/alice", json={"ai_enabled": True}, headers=boss)
    assert r.status_code == 200 and r.json()["ai_enabled"] is True and r.json()["uid"] == "alice"
    assert (await get_db().users.find_one({"_id": "alice"}))["ai_enabled"] is True
    # the user can now use the assistant
    assert (await client.post("/api/chat", json={"query": "hike"}, headers=login("alice", ai=True))).status_code == 200
    r = await client.patch("/api/admin/users/alice", json={"ai_enabled": False}, headers=boss)
    assert r.json()["ai_enabled"] is False
    r = await client.patch("/api/admin/users/ghost", json={"ai_enabled": True}, headers=boss)
    assert r.status_code == 404 and r.json()["reason"] == "not_found"
    r = await client.patch("/api/admin/users/alice", json={"ai_enabled": "maybe"}, headers=boss)
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_questions(client):
    boss = login("boss")
    now = datetime.now(timezone.utc)
    db = get_db()
    await db.chat_history.insert_many([
        {"session_id": "s", "role": "user", "content": c, "timestamp": now}
        for c in ("Easy hike  near Boulder", "easy hike near boulder ", "Dog friendly trails")]
        + [{"session_id": "s", "role": "assistant", "content": "ignored", "timestamp": now}])
    await db.ai_feedback.insert_one({
        "_id": "x:1", "uid": "x", "rating": "down", "reason": "wrong_facts", "comment": "bad",
        "question": "q?", "answer_snippet": "a...", "created_at": now})
    r = (await client.get("/api/admin/questions?days=7&limit=5", headers=boss)).json()
    assert r["top"][0] == {"question": "easy hike near boulder", "count": 2}
    assert {"question": "dog friendly trails", "count": 1} in r["top"]
    assert r["thumbs_down"][0]["reason"] == "wrong_facts"
    assert set(r["thumbs_down"][0]) == {"question", "answer_snippet", "reason", "comment", "model", "created_at"}


@pytest.mark.asyncio
async def test_reviews_hide_and_filters(client):
    boss = login("boss")
    await get_db().reviews.delete_many({"trail_id": TID, "uid": {"$exists": True}})
    rid = (await client.post("/api/reviews", headers=login("alice"), json={
        "trail_id": TID, "trail_name": "Mesa Trail", "rating": 5,
        "accuracy": {"length": "accurate"}})).json()["id"]
    await client.post(f"/api/reviews/{rid}/report", headers=login("bob"), json={})

    r = (await client.get("/api/admin/reviews", headers=boss)).json()
    row = next(x for x in r["reviews"] if x["id"] == rid)
    assert set(row) == {"id", "trail_id", "trail_name", "rating", "body", "accuracy",
                        "condition_tags", "report_count", "hidden", "created_at"}
    assert row["report_count"] == 1 and "alice" not in str(r)
    assert r["accuracy"]["length"]["accurate"] >= 1
    assert [x["id"] for x in (await client.get("/api/admin/reviews?filter=reported", headers=boss)).json()["reviews"]] == [rid]
    assert (await client.get("/api/admin/reviews?filter=hidden", headers=boss)).json()["reviews"] == []
    assert (await client.get("/api/admin/reviews?filter=bogus", headers=boss)).status_code == 422

    r = await client.post(f"/api/admin/reviews/{rid}/hide", json={"hidden": True}, headers=boss)
    assert r.json() == {"id": rid, "hidden": True}
    assert (await client.get(f"/api/reviews/{TID}")).json() == []
    assert len((await client.get("/api/admin/reviews?filter=hidden", headers=boss)).json()["reviews"]) == 1
    await client.post(f"/api/admin/reviews/{rid}/hide", json={"hidden": False}, headers=boss)
    assert len((await client.get(f"/api/reviews/{TID}")).json()) == 1
    r = await client.post("/api/admin/reviews/zzz/hide", json={"hidden": True}, headers=boss)
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_client_errors_feedback_and_top_trails(client):
    boss = login("boss")
    db = get_db()
    day = f"{datetime.now(timezone.utc):%Y-%m-%d}"
    now = datetime.now(timezone.utc)
    await db.client_errors.delete_many({})
    await db.feedback.delete_many({})
    await db.client_errors.insert_many([
        {"kind": "js_error", "message": "old", "created_at": datetime(2026, 1, 1)},
        {"kind": "js_error", "message": "new", "created_at": now}])
    await db.feedback.insert_one({"message": "hi", "status": "new", "created_at": now})
    errs = (await client.get("/api/admin/client-errors?limit=10", headers=boss)).json()
    assert [e["message"] for e in errs] == ["new", "old"] and "id" in errs[0]
    assert errs[0]["created_at"].endswith("Z")
    fb = (await client.get("/api/admin/feedback", headers=boss)).json()
    assert fb[0]["message"] == "hi"
    await db.trail_views.insert_many([
        {"_id": f"{day}:{TID}", "day": day, "trail_id": TID, "count": 5},
        {"_id": f"{day}:cotrex:140226", "day": day, "trail_id": "cotrex:140226", "count": 2},
        {"_id": "2020-01-01:cotrex:140226", "day": "2020-01-01", "trail_id": "cotrex:140226", "count": 99}])
    top = (await client.get("/api/admin/top-trails?days=30&limit=5", headers=boss)).json()
    assert top[0] == {"trail_id": TID, "name": "Mesa Trail", "views": 5}
    assert top[1]["views"] == 2


@pytest.mark.asyncio
async def test_admin_by_verified_email(client, monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "Boss@Example.com")
    assert (await client.get("/api/admin/users", headers=login("boss"))).status_code == 200  # case-insensitive
    assert (await client.get("/api/admin/users", headers=login("alice"))).status_code == 403  # wrong email
    r = await client.get("/api/admin/users", headers={"Authorization": "Bearer unv-boss"})
    assert r.status_code == 403 and r.json()["reason"] == "admin_only"  # unverified
    me = (await client.get("/api/me", headers={"Authorization": "Bearer unv-boss"})).json()
    assert me["is_admin"] is False
    assert (await client.get("/api/me", headers=login("boss"))).json()["is_admin"] is True
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "")
    assert (await client.get("/api/admin/users", headers=login("boss"))).status_code == 403


@pytest.mark.asyncio
async def test_access_request_lifecycle(client):
    boss = login("boss")
    alice = login("alice", ai=False)
    assert (await client.get("/api/me", headers=alice)).json()["ai_access"] == "none"
    assert (await client.post("/api/me/ai-access-request", json={"note": "hiker"})).status_code == 401
    r = await client.post("/api/me/ai-access-request", json={"note": "hiker"}, headers=alice)
    assert r.status_code == 200 and r.json() == {"status": "pending"}
    assert (await client.post("/api/me/ai-access-request", json={"note": "x" * 301}, headers=alice)).status_code == 422
    assert (await client.get("/api/me", headers=alice)).json()["ai_access"] == "pending"
    assert (await client.get("/api/admin/overview", headers=boss)).json()["access_requests_pending"] == 1

    rows = (await client.get("/api/admin/access-requests", headers=boss)).json()
    assert len(rows) == 1 and rows[0]["uid"] == "alice" and rows[0]["note"] == "hiker"
    assert set(rows[0]) == {"uid", "name", "email", "note", "status", "created_at", "decided_at"}

    r = await client.post("/api/admin/access-requests/alice", json={"decision": "deny"}, headers=boss)
    assert r.json() == {"uid": "alice", "status": "denied", "ai_enabled": False}
    assert (await client.get("/api/me", headers=alice)).json()["ai_access"] == "denied"
    assert (await client.get("/api/admin/access-requests", headers=boss)).json() == []
    assert len((await client.get("/api/admin/access-requests?status=all", headers=boss)).json()) == 1
    assert (await client.post("/api/chat", json={"query": "hike"}, headers=alice)).status_code == 403

    # re-request after deny resets to pending
    r = await client.post("/api/me/ai-access-request", json={}, headers=alice)
    assert r.json() == {"status": "pending"}
    doc = await get_db().ai_access_requests.find_one({"_id": "alice"})
    assert doc["decided_at"] is None and doc["status"] == "pending"

    r = await client.post("/api/admin/access-requests/alice", json={"decision": "approve"}, headers=boss)
    assert r.json() == {"uid": "alice", "status": "approved", "ai_enabled": True}
    assert (await client.get("/api/me", headers=alice)).json()["ai_access"] == "approved"
    assert (await client.post("/api/chat", json={"query": "hike"}, headers=alice)).status_code == 200
    assert (await client.post("/api/me/ai-access-request", headers=alice)).json() == {"status": "approved"}
    bad = await client.post("/api/admin/access-requests/alice", json={"decision": "maybe"}, headers=boss)
    assert bad.status_code == 422
    assert (await client.post("/api/admin/access-requests/ghost", json={"decision": "deny"}, headers=boss)).status_code == 404

    await client.delete("/api/me", headers=alice)
    assert await get_db().ai_access_requests.count_documents({"_id": "alice"}) == 0


@pytest.mark.asyncio
async def test_patch_ai_enabled_marks_pending_approved(client):
    boss = login("boss")
    alice = login("alice", ai=False)
    await client.post("/api/me/ai-access-request", json={}, headers=alice)
    await client.patch("/api/admin/users/alice", json={"ai_enabled": True}, headers=boss)
    doc = await get_db().ai_access_requests.find_one({"_id": "alice"})
    assert doc["status"] == "approved" and doc["decided_by"] == "boss" and doc["decided_at"]
    assert (await client.get("/api/admin/overview", headers=boss)).json()["access_requests_pending"] == 0


@pytest.mark.asyncio
async def test_export(client):
    boss = login("boss")
    alice = login("alice", ai=False)
    await client.post("/api/me/ai-access-request", json={"note": "hi"}, headers=alice)
    await client.post("/api/reviews", headers=alice, json={
        "trail_id": TID, "trail_name": "Mesa Trail", "rating": 4})
    await get_db().ai_feedback.insert_one({"_id": "alice:1", "uid": "alice", "rating": "up",
                                           "created_at": datetime.now(timezone.utc)})
    assert (await client.get("/api/admin/export")).status_code == 401
    assert (await client.get("/api/admin/export", headers=alice)).status_code == 403
    r = await client.get("/api/admin/export", headers=boss)
    assert r.status_code == 200 and r.headers["content-type"].startswith("application/json")
    day = f"{datetime.now(timezone.utc):%Y-%m-%d}"
    assert r.headers["content-disposition"] == f'attachment; filename="trailblaze-backup-{day}.json"'
    data = r.json()
    assert set(data) == {"exported_at", "counts", "users", "reviews", "ai_feedback", "ai_access_requests"}
    assert data["counts"]["users"] == len(data["users"]) >= 2
    assert data["counts"]["ai_access_requests"] == 1 and data["counts"]["ai_feedback"] == 1
    rev = next(x for x in data["reviews"] if x.get("uid") == "alice")
    assert isinstance(rev["_id"], str) and isinstance(rev["reported_at"], str)
    assert isinstance(data["users"][0]["created_at"], str)
