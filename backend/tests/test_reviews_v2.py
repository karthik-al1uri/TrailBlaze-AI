"""Account-based reviews: CRUD, visibility filters, reports, privacy."""

from datetime import datetime, timedelta, timezone

import pytest

from backend.app.config import settings
from backend.app.database import get_db
from backend.tests.authutil import login

TID = "cotrex:28996873"
NAME = "Mesa Trail"
PUBLIC_KEYS = {"id", "rating", "title", "body", "hike_date", "difficulty_felt",
               "condition_tags", "accuracy", "created_at", "updated_at", "mine"}


def _body(**kw):
    return {"trail_id": TID, "trail_name": NAME, "rating": 4, "title": "Great", "body": "Lovely",
            "condition_tags": ["muddy", "bugs"],
            "accuracy": {"length": "accurate", "difficulty": "inaccurate"}, **kw}


async def _clear_trail_reviews():
    await get_db().reviews.delete_many({"trail_id": TID, "uid": {"$exists": True}})


@pytest.mark.asyncio
async def test_create_and_read(client):
    await _clear_trail_reviews()
    h = login("alice")
    r = await client.post("/api/reviews", json=_body(), headers=h)
    assert r.status_code == 201
    rid = r.json()["id"]
    assert r.json()["mine"] is True and r.json()["condition_tags"] == ["muddy", "bugs"]

    for headers, mine in ((h, True), (login("bob"), False), (None, False)):
        rows = (await client.get(f"/api/reviews/{TID}", headers=headers)).json()
        assert [x["id"] for x in rows] == [rid]
        assert set(rows[0]) == PUBLIC_KEYS
        assert rows[0]["mine"] is mine
        text = str(rows)
        assert "alice" not in text and "@example.com" not in text and "Name " not in text

    s = (await client.get(f"/api/reviews/{TID}/summary")).json()
    assert s["total_reviews"] == 1 and s["average_rating"] == 4.0
    assert s["accuracy"]["length"] == {"accurate": 1, "inaccurate": 0, "not_sure": 0}
    assert s["accuracy"]["difficulty"]["inaccurate"] == 1
    assert s["accuracy"]["conditions"] == {"accurate": 0, "inaccurate": 0, "not_sure": 0}


@pytest.mark.asyncio
async def test_auth_and_validation(client):
    h = login("alice")
    r = await client.post("/api/reviews", json=_body())
    assert r.status_code == 401 and r.json()["reason"] == "auth_required"
    assert (await client.post("/api/reviews", json=_body(rating=6), headers=h)).status_code == 422
    assert (await client.post("/api/reviews", json=_body(title="x" * 81), headers=h)).status_code == 422
    assert (await client.post("/api/reviews", json=_body(body="x" * 1001), headers=h)).status_code == 422
    assert (await client.post("/api/reviews", json=_body(condition_tags=["lava"]), headers=h)).status_code == 422
    assert (await client.post("/api/reviews", json=_body(accuracy={"length": "yes"}), headers=h)).status_code == 422
    future = (datetime.now(timezone.utc) + timedelta(days=3)).strftime("%Y-%m-%d")
    assert (await client.post("/api/reviews", json=_body(hike_date=future), headers=h)).status_code == 422
    assert (await client.post("/api/reviews", json=_body(hike_date="nope"), headers=h)).status_code == 422
    r = await client.post("/api/reviews", json={"trail_name": "No Such Trail", "rating": 3}, headers=h)
    assert r.status_code == 404 and r.json()["reason"] == "not_found"


@pytest.mark.asyncio
async def test_one_review_per_trail_409(client):
    await _clear_trail_reviews()
    h = login("alice")
    assert (await client.post("/api/reviews", json=_body(), headers=h)).status_code == 201
    r = await client.post("/api/reviews", json=_body(), headers=h)
    assert r.status_code == 409 and r.json()["reason"] == "review_exists"
    assert (await client.post("/api/reviews", json=_body(), headers=login("bob"))).status_code == 201


@pytest.mark.asyncio
async def test_update_and_delete_owner_only(client):
    await _clear_trail_reviews()
    a, b = login("alice"), login("bob")
    rid = (await client.post("/api/reviews", json=_body(), headers=a)).json()["id"]
    upd = {"rating": 2, "title": "Meh", "condition_tags": ["snow"], "accuracy": {"length": "not_sure"}}
    r = await client.put(f"/api/reviews/{rid}", json=upd, headers=b)
    assert r.status_code == 404 and r.json()["reason"] == "not_found"
    assert (await client.put(f"/api/reviews/{rid}", json=upd)).status_code == 401
    r = await client.put(f"/api/reviews/{rid}", json=upd, headers=a)
    assert r.status_code == 200
    assert r.json()["rating"] == 2 and r.json()["condition_tags"] == ["snow"]
    assert r.json()["accuracy"] == {"length": "not_sure"}
    assert r.json()["updated_at"] >= r.json()["created_at"]
    assert (await client.delete(f"/api/reviews/{rid}", headers=b)).status_code == 404
    assert await get_db().reviews.count_documents({"trail_id": TID, "uid": "alice"}) == 1
    assert (await client.delete(f"/api/reviews/{rid}", headers=a)).status_code == 204
    assert await get_db().reviews.count_documents({"trail_id": TID, "uid": {"$exists": True}}) == 0
    assert (await client.delete(f"/api/reviews/{rid}", headers=a)).status_code == 404
    assert (await client.delete("/api/reviews/not-an-id", headers=a)).status_code == 404


@pytest.mark.asyncio
async def test_report_idempotent_and_not_own(client):
    await _clear_trail_reviews()
    a, b = login("alice"), login("bob")
    rid = (await client.post("/api/reviews", json=_body(), headers=a)).json()["id"]
    assert (await client.post(f"/api/reviews/{rid}/report", json={}, headers=a)).status_code == 400
    assert (await client.post(f"/api/reviews/{rid}/report", json={})).status_code == 401
    for _ in range(2):
        r = await client.post(f"/api/reviews/{rid}/report", json={"reason": "spam"}, headers=b)
        assert r.status_code == 200 and r.json() == {"reported": True}
    assert (await client.post(f"/api/reviews/{rid}/report", headers=login("cara"))).status_code == 200
    doc = await get_db().reviews.find_one({"uid": "alice", "trail_id": TID})
    assert doc["report_count"] == 2 and sorted(doc["reported_by"]) == ["bob", "cara"]
    # reported_by is never returned
    assert "reported_by" not in str((await client.get(f"/api/reviews/{TID}")).json())
    assert (await client.post("/api/reviews/zzz/report", headers=b)).status_code == 404


@pytest.mark.asyncio
async def test_hidden_and_sample_reviews_are_filtered(client, monkeypatch):
    await _clear_trail_reviews()
    mine_titles = {"title": {"$in": ["visible", "hidden", "sample", "legacy no uid"]}}
    await get_db().reviews.delete_many(mine_titles)
    base = {"trail_id": TID, "trail_name": NAME, "rating": 5, "reported_at": datetime.now(timezone.utc)}
    await get_db().reviews.insert_many([
        {**base, "uid": "u1", "title": "visible"},
        {**base, "uid": "u2", "title": "hidden", "hidden": True},
        {**base, "uid": "u3", "title": "sample", "is_sample": True},
        {**base, "title": "legacy no uid"},
    ])
    mine = {"visible", "hidden", "sample", "legacy no uid"}
    titles = lambda rows: sorted(x["title"] for x in rows if x["title"] in mine)
    rows = (await client.get(f"/api/reviews/{TID}?limit=50")).json()
    assert titles(rows) == ["visible"]
    assert (await client.get(f"/api/reviews/{TID}/summary")).json()["total_reviews"] == 1
    monkeypatch.setattr(settings, "SHOW_SAMPLE_REVIEWS", True)
    rows = (await client.get(f"/api/reviews/{TID}?limit=50")).json()
    assert titles(rows) == ["legacy no uid", "sample", "visible"]  # hidden stays hidden
    assert (await client.get(f"/api/reviews/{TID}/summary")).json()["total_reviews"] >= 3
    await get_db().reviews.delete_many(mine_titles)  # legacy doc has no uid: not auto-cleaned


def test_seed_script_marks_samples():
    from backend.scripts import seed_reviews
    assert seed_reviews.make_review("Mesa Trail", 3)["is_sample"] is True


@pytest.mark.asyncio
async def test_conditions_report_needs_sign_in_and_hides_uid(client):
    body = {"trail_name": NAME, "trail_id": TID, "condition": "Muddy"}
    r = await client.post("/api/conditions/report", json=body)
    assert r.status_code == 401
    r = await client.post("/api/conditions/report", json=body, headers=login("alice"))
    assert r.status_code == 200 and "uid" not in r.json()
    stored = await get_db().conditions.find_one({"uid": "alice"})
    assert stored is not None
    assert "uid" not in str((await client.get(f"/api/conditions/{TID}")).json())
    assert (await client.get("/api/conditions/recent")).status_code == 200


@pytest.mark.asyncio
async def test_review_stores_canonical_trail_name(client):
    await _clear_trail_reviews()
    canonical = (await get_db().trails.find_one({"trail_id": TID}, {"name": 1}))["name"]
    r = await client.post("/api/reviews", json=_body(trail_name="Spoofed <b>name</b>"),
                          headers=login("alice"))
    assert r.status_code == 201
    assert r.json()["trail_name"] == canonical
    doc = await get_db().reviews.find_one({"trail_id": TID, "uid": "alice"})
    assert doc["trail_name"] == canonical
    await _clear_trail_reviews()
