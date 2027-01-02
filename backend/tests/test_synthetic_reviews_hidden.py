"""Embedded synthetic reviews ({"source": "synthetic"} in trails.reviews) never reach a user:
no rating, count or review text in any trail response, and the score ignores them."""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app

SYN, PLAIN = "osm:syn-only", "osm:syn-none"
IDS = [SYN, PLAIN]
FAKE = [{"text": "Loved it", "rating": 5, "source": "synthetic"} for _ in range(12)]
BASE = {"source": "OSM", "difficulty": "easy", "length_miles": 3.0, "elevation_gain_ft": 300,
        "surface": "dirt", "dogs": "yes", "region": "Front Range", "manager": "Boulder OSMP"}


@pytest_asyncio.fixture
async def client():
    await connect_db()
    db = get_db()
    for c in ("trails", "trail_locations", "reviews"):
        await db[c].delete_many({"trail_id": {"$in": IDS}})
    await db.trails.insert_many([
        {**BASE, "trail_id": SYN, "name": "Syn Only Trail", "reviews": FAKE, "cotrex_fid": 987001},
        {**BASE, "trail_id": PLAIN, "name": "Syn None Trail", "cotrex_fid": 987002},
    ])
    await db.trail_locations.insert_many([
        {"trail_id": SYN, "source": "osm", "name": "Syn Only Trail", "lat": 39.95, "lng": -105.3},
        {"trail_id": PLAIN, "source": "osm", "name": "Syn None Trail", "lat": 39.951, "lng": -105.3},
    ])
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    for c in ("trails", "trail_locations", "reviews"):
        await db[c].delete_many({"trail_id": {"$in": IDS}})
    await close_db()


def _no_reviews(t: dict):
    assert not t.get("avg_rating")
    assert not t.get("review_count")
    assert not t.get("reviews")


@pytest.mark.asyncio
async def test_every_trail_endpoint_hides_synthetic_reviews(client):
    found = {}
    r = (await client.get(f"/api/trails/by-id/{SYN}")).json(); found["by-id"] = r
    found["fid"] = (await client.get("/api/trails/987001")).json()
    found["search"] = next(t for t in (await client.get("/api/trails/search/Syn Only")).json()["trails"] if t["trail_id"] == SYN)
    found["list"] = next(t for t in (await client.get("/api/trails", params={"search": "Syn Only"})).json()["trails"] if t["trail_id"] == SYN)
    found["region"] = next(t for t in (await client.get("/api/trails/by-region/Front Range", params={"limit": 500})).json() if t["trail_id"] == SYN)
    found["featured"] = next(t for t in (await client.get("/api/trails/featured")).json()["trails"] if t["trail_id"] == SYN)
    found["nearby"] = next(t for t in (await client.get("/api/trails/nearby", params={"lat": 39.95, "lng": -105.3, "radius_miles": 2, "limit": 5})).json() if t["trail_id"] == SYN)
    for name, t in found.items():
        _no_reviews(t)
    assert "Loved it" not in str(found)


@pytest.mark.asyncio
async def test_score_is_not_driven_by_synthetic_reviews(client):
    a = (await client.get(f"/api/trails/by-id/{SYN}")).json()["trailblaze_score"]
    b = (await client.get(f"/api/trails/by-id/{PLAIN}")).json()["trailblaze_score"]
    assert a == b
    feat = {t["trail_id"]: t for t in (await client.get("/api/trails/featured")).json()["trails"]}
    assert feat[SYN]["trailblaze_score"] == feat[PLAIN]["trailblaze_score"]


@pytest.mark.asyncio
async def test_real_reviews_still_count(client):
    db = get_db()
    await db.reviews.insert_one({"trail_id": SYN, "uid": "u1", "rating": 4, "text": "real", "trail_name": "Syn Only Trail"})
    t = (await client.get(f"/api/trails/by-id/{SYN}")).json()
    assert t["review_count"] == 1 and t["avg_rating"] == 4.0 and t["reviews"] == []
