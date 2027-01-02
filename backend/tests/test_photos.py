"""GET /api/photos: serves the cached trail_photos_v2 photos only, never an expired signed url."""

import time

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app

TID = "osm:photos-test-1"


def photo(url, **kw):
    return {"title": "Lake", "url": url, "thumb_url": url, "credit": "Jane Doe", "license": "CC BY 4.0",
            "license_url": "https://creativecommons.org/licenses/by/4.0/", "source": "wikimedia",
            "source_page_url": "https://commons.wikimedia.org/wiki/File:Lake.jpg", "distance_m": 80, **kw}


@pytest_asyncio.fixture
async def client():
    await connect_db()
    db = get_db()
    await db.trails.delete_many({"trail_id": TID})
    await db.trail_photos_v2.delete_many({"trail_id": TID})
    await db.trail_routes.delete_many({"trail_id": TID})
    await db.trails.insert_one({"trail_id": TID, "name": "Photos Test Trail", "source": "OSM"})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    await db.trails.delete_many({"trail_id": TID})
    await db.trail_photos_v2.delete_many({"trail_id": TID})
    await db.trail_routes.delete_many({"trail_id": TID})
    await close_db()


@pytest.mark.asyncio
async def test_photos_carry_credit_licence_and_label(client):
    await get_db().trail_photos_v2.insert_one(
        {"trail_id": TID, "photos": [photo(f"https://x/{i}.jpg") for i in range(8)]})
    r = await client.get("/api/photos", params={"trail_id": TID})
    body = r.json()
    assert r.status_code == 200 and body["label"] == "Photo near this trail"
    assert len(body["photos"]) == 6                                   # at most 6
    p = body["photos"][0]
    assert p["credit"] == "Jane Doe" and p["license"] == "CC BY 4.0" and p["source"] == "wikimedia"
    assert p["license_url"] and p["source_page_url"] and p["distance_m"] == 80


@pytest.mark.asyncio
async def test_expired_mapillary_urls_are_dropped(client):
    now = int(time.time())
    await get_db().trail_photos_v2.insert_one({"trail_id": TID, "photos": [
        photo("https://x/old.jpg", source="mapillary", expires_at=now - 10),
        photo("https://x/fresh.jpg", source="mapillary", expires_at=now + 86400),
        photo("https://x/commons.jpg")]})
    urls = [p["url"] for p in (await client.get("/api/photos", params={"trail_id": TID})).json()["photos"]]
    assert urls == ["https://x/fresh.jpg", "https://x/commons.jpg"]


@pytest.mark.asyncio
async def test_no_photos_is_an_empty_list(client):
    r = await client.get("/api/photos", params={"trail_id": TID})
    assert r.status_code == 200 and r.json()["photos"] == []
    assert (await client.get("/api/photos")).status_code == 422


ROUTE = [[-105.0, 40.0], [-105.0, 40.01]]  # about 1.1 km north-south


@pytest.mark.asyncio
async def test_photos_far_from_the_current_route_are_dropped(client):
    db = get_db()
    await db.trail_routes.insert_one({"trail_id": TID, "paths": [ROUTE]})
    await db.trail_photos_v2.insert_one({"trail_id": TID, "photos": [
        photo("https://x/near.jpg", lat=40.005, lng=-105.001),     # about 85 m from the line
        photo("https://x/far.jpg", lat=40.005, lng=-105.01),       # about 850 m away
        photo("https://x/nps.jpg", source="nps", lat=40.005, lng=-105.5),  # park-level: own rule
        photo("https://x/nocoords.jpg")]})
    urls = [p["url"] for p in (await client.get("/api/photos", params={"trail_id": TID})).json()["photos"]]
    assert urls == ["https://x/near.jpg", "https://x/nps.jpg", "https://x/nocoords.jpg"]


@pytest.mark.asyncio
async def test_without_a_route_the_trail_location_is_used(client):
    db = get_db()
    await db.trail_locations.delete_many({"trail_id": TID})
    await db.trail_locations.insert_one({"trail_id": TID, "lat": 40.0, "lng": -105.0})
    try:
        await db.trail_photos_v2.insert_one({"trail_id": TID, "photos": [
            photo("https://x/near.jpg", lat=40.001, lng=-105.0),
            photo("https://x/far.jpg", lat=40.05, lng=-105.0)]})
        urls = [p["url"] for p in (await client.get("/api/photos", params={"trail_id": TID})).json()["photos"]]
    finally:
        await db.trail_locations.delete_many({"trail_id": TID})
    assert urls == ["https://x/near.jpg"]
