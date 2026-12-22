"""
Route geometry cache (backend/app/services/geometry_cache.py).

COTREX and Open-Meteo are replaced by an httpx MockTransport that counts
requests; MongoDB is a throwaway database on the local test instance.
"""

import os
import time
import uuid
from datetime import timedelta

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.routes import geometry as geometry_routes
from backend.app.services import geometry_cache as gc

MESA = {
    "attributes": {"name": "Mesa Trail", "feature_id": 42, "FID": 7},
    "geometry": {"paths": [[[-105.28, 39.98], [-105.27, 39.96]], [[-105.27, 39.96], [-105.26, 39.94]]]},
}
TRAILHEAD = {"attributes": {"name": "Mesa Trailhead"}, "geometry": {"x": -105.28, "y": 39.98}}


class FakeUpstream:
    """Answers COTREX trail/trailhead queries and Open-Meteo elevation."""

    def __init__(self, trails=None, cotrex_down=False, elevation_down=False):
        self.trails = trails if trails is not None else {"Mesa Trail": MESA}
        self.cotrex_down = cotrex_down
        self.elevation_down = elevation_down
        self.calls = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.calls.append(url)
        if url.startswith(gc.OPEN_METEO_ELEVATION_URL):
            if self.elevation_down:
                return httpx.Response(503, text="busy")
            n = len(request.url.params["latitude"].split(","))
            return httpx.Response(200, json={"elevation": [1800.0 + 10 * i for i in range(n)]})
        if self.cotrex_down:
            raise httpx.ConnectTimeout("timed out", request=request)
        where = request.url.params["where"]
        if f"/{gc.LAYER_TRAILHEADS}/query" in url:
            return httpx.Response(200, json={"features": [TRAILHEAD]})
        name = where.split("'", 1)[1].rsplit("'", 1)[0].replace("''", "'")
        feat = self.trails.get(name)
        return httpx.Response(200, json={"features": [feat] if feat else []})

    def count(self, prefix):
        return sum(1 for c in self.calls if c.startswith(prefix))


@pytest_asyncio.fixture
async def db():
    motor = pytest.importorskip("motor.motor_asyncio")
    uri = os.environ.get("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
    host = httpx.URL(uri.replace("mongodb://", "http://", 1)).host
    if host not in ("127.0.0.1", "localhost"):
        pytest.skip("TEST_MONGO_URI is not local")
    client = motor.AsyncIOMotorClient(uri, serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    name = f"test_geometry_{uuid.uuid4().hex[:8]}"
    gc._indexed.discard(name)
    yield client[name]
    await client.drop_database(name)
    client.close()


@pytest.fixture
def upstream(monkeypatch):
    fake = FakeUpstream()
    monkeypatch.setattr(gc, "_http_client",
                        lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake)))
    return fake


@pytest_asyncio.fixture
async def api(db, monkeypatch):
    monkeypatch.setattr(geometry_routes, "get_db", lambda: db)
    async with AsyncClient(transport=ASGITransport(app=_app()), base_url="http://test") as ac:
        yield ac


def _app():
    from backend.app.main import app
    return app


@pytest.mark.asyncio
async def test_first_request_caches_and_second_is_served_from_mongodb(api, db, upstream):
    resp = await api.get("/api/geometry", params={"names": "Mesa Trail"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["trails"][0]["name"] == "Mesa Trail"
    assert len(body["trails"][0]["coordinates"]) == 4  # both paths flattened
    assert len(body["trails"][0]["elevation_profile"]) == gc.ELEVATION_SAMPLES
    assert body["trailheads"] == [{"name": "Mesa Trailhead", "latitude": 39.98, "longitude": -105.28}]
    # one trail query, one trailhead query, one elevation query
    assert upstream.count(gc.COTREX_URL) == 2
    assert upstream.count(gc.OPEN_METEO_ELEVATION_URL) == 1

    doc = await db[gc.COLLECTION].find_one({"query_name": "Mesa Trail"})
    assert doc["found"] is True and doc["elevation_complete"] is True

    upstream.calls.clear()
    t0 = time.perf_counter()
    hit = await api.get("/api/geometry", params={"names": "Mesa Trail"})
    elapsed = time.perf_counter() - t0
    assert hit.status_code == 200
    assert hit.json() == body
    assert upstream.calls == []  # no network on a cache hit
    assert elapsed < 2.0

    gpx = await api.get("/api/geometry/gpx-data", params={"names": "Mesa Trail"})
    assert gpx.status_code == 200
    assert gpx.json()["stats"]["waypoint_count"] == 4
    assert gpx.json()["stats"]["elevation_gain_ft"] > 0
    assert upstream.calls == []


@pytest.mark.asyncio
async def test_unknown_trail_is_cached_as_not_found(api, db, upstream):
    assert (await api.get("/api/geometry/gpx-data", params={"names": "No Such Trail"})).status_code == 404
    calls = len(upstream.calls)
    assert (await api.get("/api/geometry/gpx-data", params={"names": "No Such Trail"})).status_code == 404
    assert len(upstream.calls) == calls  # served from the negative cache

    # after the TTL it is looked up again
    await db[gc.COLLECTION].update_one(
        {"query_name": "No Such Trail"},
        {"$set": {"fetched_at": gc._now() - gc.NOT_FOUND_TTL - timedelta(minutes=1)}})
    await api.get("/api/geometry/gpx-data", params={"names": "No Such Trail"})
    assert len(upstream.calls) > calls


@pytest.mark.asyncio
async def test_cotrex_down_returns_502_and_caches_nothing(api, db, upstream):
    upstream.cotrex_down = True
    assert (await api.get("/api/geometry", params={"names": "Mesa Trail"})).status_code == 502
    assert (await api.get("/api/geometry/gpx-data", params={"names": "Mesa Trail"})).status_code == 502
    assert await db[gc.COLLECTION].count_documents({}) == 0

    upstream.cotrex_down = False  # a retry works once COTREX is back
    assert (await api.get("/api/geometry", params={"names": "Mesa Trail"})).status_code == 200


@pytest.mark.asyncio
async def test_elevation_failure_keeps_route_and_retries_profile_later(api, db, upstream):
    upstream.elevation_down = True
    resp = await api.get("/api/geometry", params={"names": "Mesa Trail"})
    assert resp.status_code == 200
    assert resp.json()["trails"][0]["elevation_profile"] == []

    upstream.elevation_down = False
    upstream.calls.clear()
    await api.get("/api/geometry", params={"names": "Mesa Trail"})
    assert upstream.calls == []  # too soon to retry

    await db[gc.COLLECTION].update_one(
        {"query_name": "Mesa Trail"},
        {"$set": {"elevation_attempted_at": gc._now() - timedelta(hours=2)}})
    resp = await api.get("/api/geometry", params={"names": "Mesa Trail"})
    assert upstream.count(gc.OPEN_METEO_ELEVATION_URL) == 1
    assert upstream.count(gc.COTREX_URL) == 0
    assert len(resp.json()["trails"][0]["elevation_profile"]) == gc.ELEVATION_SAMPLES


@pytest.mark.asyncio
async def test_elevation_is_converted_from_metres_to_feet():
    def handler(request):
        return httpx.Response(200, json={"elevation": [1000.0] * gc.ELEVATION_SAMPLES})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        profile = await gc.fetch_elevation_profile(client, [[-105.28, 39.98], [-105.26, 39.94]])
    assert len(profile) == gc.ELEVATION_SAMPLES
    assert profile[0] == {"distance_mi": 0.0, "elev_ft": 3281.0}
    assert profile[-1]["distance_mi"] > 2.9


def test_gpx_escapes_trail_name():
    xml = geometry_routes._gpx_xml("Rock & Roll <Loop>", [[-105.0, 39.0]])
    assert "<name>Rock &amp; Roll &lt;Loop&gt;</name>" in xml
