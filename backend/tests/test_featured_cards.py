"""/api/trails/featured/cards: the few trails of the home row, without the whole list."""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.routes import trails as trails_routes

PFX = "osm:fc-"


def doc(i, **over):
    d = {"trail_id": f"{PFX}{i}", "name": f"Card Trail {chr(97 + i)}", "source": "OSM", "difficulty": "easy",
         "length_miles": 2.0 + i * 0.1, "elevation_gain_ft": 100 + i, "manager": "Rio Grande NF"}
    d.update(over)
    return d


@pytest_asyncio.fixture
async def client():
    await connect_db()
    db = get_db()
    ids = []
    docs = [doc(0), doc(1), doc(2, name="County Road 12"), doc(3, length_miles=0.4), doc(4, difficulty="unknown"),
            doc(5, name="Card Trail a")]  # same name as trail 0
    docs += [doc(6 + i, name=f"Far Trail {chr(97 + i)}") for i in range(4)]
    ids = [d["trail_id"] for d in docs]
    for c in ("trails", "trail_locations", "trail_metrics"):
        await db[c].delete_many({"trail_id": {"$in": ids}})
    await db.trails.insert_many(docs)
    locs = []
    for i, d in enumerate(docs):
        # one trail per half-degree cell, except 0/1 which share a cell (only the better one is picked)
        lat, lng = (38.0 + i * 0.6, -106.0) if i > 1 else (37.0 + i * 0.01, -106.0 - i * 0.01)
        locs.append({"trail_id": d["trail_id"], "source": "osm", "name": d["name"], "lat": lat, "lng": lng})
    await db.trail_locations.insert_many(locs)
    await db.trail_metrics.insert_one({"trail_id": f"{PFX}9", "listed_length_mi": 3.0, "flags": ["merged_same_name"],
                                       "low_confidence": True, "low_confidence_reasons": ["merged_same_name"],
                                       "hidden_fields": [], "exclude_from_map": False})
    trails_routes._cards_cache.update(at=0.0, trails=None)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    for c in ("trails", "trail_locations", "trail_metrics"):
        await db[c].delete_many({"trail_id": {"$in": ids}})
    trails_routes._cards_cache.update(at=0.0, trails=None)
    await close_db()


@pytest.mark.asyncio
async def test_cards_pick_good_spread_trails_and_are_small(client):
    r = await client.get("/api/trails/featured/cards", params={"n": 24})
    assert r.status_code == 200
    assert "max-age=60" in r.headers["cache-control"]
    body = r.json()
    mine = [t for t in body["trails"] if t["trail_id"].startswith(PFX)]
    names = [t["name"] for t in mine]
    assert "County Road 12" not in names                      # a road, not a trail
    assert f"{PFX}3" not in [t["trail_id"] for t in mine]      # under 1 mile
    assert f"{PFX}4" not in [t["trail_id"] for t in mine]      # unknown difficulty
    assert len(set(names)) == len(names)                       # one trail per name (trails 0 and 5 share one)
    assert f"{PFX}9" not in [t["trail_id"] for t in mine]      # length hidden (low confidence)
    cells = {(round(t["lat"] * 2), round(t["lng"] * 2)) for t in mine}
    assert len(cells) == len(mine)                             # one per half-degree cell
    assert body["total"] == len(body["trails"]) <= 24
    assert all("name" in t and "difficulty" in t for t in body["trails"])


@pytest.mark.asyncio
async def test_n_limits_the_answer_and_featured_still_has_everything(client):
    one = (await client.get("/api/trails/featured/cards", params={"n": 1})).json()
    assert len(one["trails"]) == 1
    full = (await client.get("/api/trails/featured")).json()
    ids = {t["trail_id"] for t in full["trails"]}
    assert {f"{PFX}2", f"{PFX}3", f"{PFX}4"} <= ids           # the old endpoint is unchanged: all trails
    assert len(full["trails"]) > 1


@pytest.mark.asyncio
async def test_cards_match_the_records_in_featured(client):
    cards = (await client.get("/api/trails/featured/cards", params={"n": 24})).json()["trails"]
    full = {t["trail_id"]: t for t in (await client.get("/api/trails/featured")).json()["trails"]}
    for c in cards:
        assert full[c["trail_id"]] == c
