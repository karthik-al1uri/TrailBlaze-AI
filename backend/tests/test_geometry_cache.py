"""
Route geometry by trail_id (backend/app/services/geometry_cache.py).

COTREX, USFS and Open-Meteo are replaced by an httpx MockTransport that counts
requests; MongoDB is a throwaway database on the local test instance.
"""

import os
import re
import time
import uuid
from datetime import timedelta
from urllib.parse import parse_qs

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.routes import geometry as geometry_routes
from backend.app.services import geometry_cache as gc

# Mesa Trail: 3 stored paths, the middle one is the longest. The jump between
# paths (about 14 mi) must not count towards the distance.
P1 = [[-105.28, 39.98], [-105.27, 39.96]]
P2 = [[-105.00, 39.80], [-104.98, 39.76], [-104.96, 39.72]]
P3 = [[-105.50, 40.10], [-105.49, 40.09]]
MESA_ID = "cotrex:1"


def _line(*pts):
    return {"geometry": {"paths": [[list(p) for p in pts]]}}


class FakeUpstream:
    """Answers COTREX trail/trailhead queries, USFS EDW and Open-Meteo."""

    def __init__(self):
        self.cotrex_features = []  # [{"name", "manager", "geometry"}]
        self.usfs_features = {}    # name -> [feature]
        self.down = set()          # subset of {"cotrex", "usfs", "elevation"}
        self.calls = []            # (method, url)
        self.cotrex_wheres = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        self.calls.append((request.method, url))
        if url.startswith(gc.OPEN_METEO_ELEVATION_URL):
            if "elevation" in self.down:
                return httpx.Response(503, text="busy")
            n = len(request.url.params["latitude"].split(","))
            return httpx.Response(200, json={"elevation": [1800.0 + 10 * i for i in range(n)]})
        if url.startswith(gc.USFS_URL):
            assert request.method == "POST"
            if "usfs" in self.down:
                return httpx.Response(503, text="down")
            where = parse_qs(request.content.decode())["where"][0]
            name = re.match(r"TRAIL_NAME = '(.*)'$", where).group(1).replace("''", "'")
            return httpx.Response(200, json={"features": self.usfs_features.get(name, [])})
        assert url.startswith(gc.COTREX_URL)
        if "cotrex" in self.down:
            raise httpx.ConnectTimeout("timed out", request=request)
        where = request.url.params["where"]
        if f"/{gc.LAYER_TRAILHEADS}/query" in url:
            return httpx.Response(200, json={"features": [
                {"attributes": {"name": "Mesa Trailhead"}, "geometry": {"x": -105.28, "y": 39.98}}]})
        self.cotrex_wheres.append(where)
        m = re.match(r"name = '(.*?)' AND manager = '(.*)'$", where)
        name, manager = (g.replace("''", "'") for g in m.groups())
        feats = [{"attributes": {"name": f["name"], "manager": f["manager"]},
                  "geometry": f["geometry"]}
                 for f in self.cotrex_features if f["name"] == name and f["manager"] == manager]
        return httpx.Response(200, json={"features": feats})

    def count(self, prefix):
        return sum(1 for _, u in self.calls if u.startswith(prefix))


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
    database = client[name]
    await database.trails.insert_many([
        {"trail_id": MESA_ID, "name": "Mesa Trail", "source": "cotrex", "manager": "City A"},
        {"trail_id": "cotrex:2", "name": "Mesa Trail", "source": "cotrex", "manager": "City B"},
        {"trail_id": "usfs:n-greyrock", "name": "GREYROCK", "source": "USFS", "manager": "Rio Grande NF"},
        {"trail_id": "nps:n-bear", "name": "Bear Pass", "source": "NPS"},
        {"trail_id": "osm:n-way", "name": "Some Way", "source": "OSM"},
    ])
    await database.trail_geometry.insert_one({
        "trail_id": MESA_ID, "source": "cotrex", "name": "Mesa Trail",
        "paths": [P1, P2, P3], "length_mi": 1.0, "origin": "load", "fetched_at": gc._now(),
    })
    yield database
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
    from backend.app.main import app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac


@pytest.mark.asyncio
async def test_stored_geometry_needs_no_network_after_first_elevation_fetch(api, db, upstream):
    resp = await api.get("/api/geometry", params={"ids": MESA_ID})
    assert resp.status_code == 200
    t = resp.json()["trails"][0]
    assert t["trail_id"] == MESA_ID and t["source"] == "cotrex"
    assert t["paths"] == [P1, P2, P3]
    assert t["coordinates"] == P1 + P2 + P3
    assert len(t["elevation_profile"]) == gc.ELEVATION_SAMPLES
    assert resp.json()["trailheads"][0]["name"] == "Mesa Trailhead"
    assert upstream.count(gc.COTREX_URL) == 1  # trailheads only; geometry was stored
    assert upstream.count(gc.OPEN_METEO_ELEVATION_URL) == 1

    # elevation was sampled along the longest path (P2, about 5.6 mi)
    lat_arg = [c for m, c in upstream.calls if c.startswith(gc.OPEN_METEO_ELEVATION_URL)][0]
    lats = [float(x) for x in httpx.URL(lat_arg).params["latitude"].split(",")]
    assert min(lats) == pytest.approx(39.72, abs=1e-3) and max(lats) == pytest.approx(39.80, abs=1e-3)
    assert (await db.trail_geometry.find_one({"trail_id": MESA_ID}))["elevation_complete"] is True

    upstream.calls.clear()
    t0 = time.perf_counter()
    hit = await api.get("/api/geometry", params={"ids": MESA_ID})
    elapsed = time.perf_counter() - t0
    assert hit.json() == resp.json()
    assert elapsed < 2.0
    for path in ("/api/geometry/gpx-data", "/api/geometry/gpx"):
        assert (await api.get(path, params={"id": MESA_ID})).status_code == 200
    assert upstream.calls == []


@pytest.mark.asyncio
async def test_legacy_names_resolve_to_trail_id(api, upstream):
    resp = await api.get("/api/geometry", params={"names": "Mesa Trail,No Such Trail"})
    assert resp.status_code == 200
    trails = resp.json()["trails"]
    assert [t["trail_id"] for t in trails] == [MESA_ID]  # unknown name skipped
    gpx = await api.get("/api/geometry/gpx-data", params={"names": "Mesa Trail"})
    assert gpx.status_code == 200


@pytest.mark.asyncio
async def test_cotrex_on_demand_uses_only_the_trails_own_manager(api, db, upstream):
    upstream.cotrex_features = [
        {"name": "Mesa Trail", "manager": "City B", "geometry": {"paths": [P1]}},
        {"name": "Mesa Trail", "manager": "City B", "geometry": {"paths": [P3]}},
        {"name": "Mesa Trail", "manager": "City A", "geometry": {"paths": [P2]}},
    ]
    resp = await api.get("/api/geometry", params={"ids": "cotrex:2"})
    assert resp.status_code == 200
    assert resp.json()["trails"][0]["paths"] == [P1, P3]
    assert "manager = 'City B'" in upstream.cotrex_wheres[0]
    doc = await db.trail_geometry.find_one({"trail_id": "cotrex:2"})
    assert doc["origin"] == "on_demand" and len(doc["paths"]) == 2
    assert await db.trail_geometry.count_documents({"trail_id": MESA_ID}) == 1


@pytest.mark.asyncio
async def test_usfs_on_demand_merges_features_and_is_cached(api, db, upstream):
    upstream.usfs_features["GREYROCK"] = [
        {"attributes": {"trail_name": "GREYROCK"}, "geometry": {"paths": [P1]}},
        {"attributes": {"trail_name": "GREYROCK"}, "geometry": {"paths": [P3]}},
    ]
    resp = await api.get("/api/geometry/gpx-data", params={"id": "usfs:n-greyrock"})
    assert resp.status_code == 200
    assert resp.json()["stats"]["waypoint_count"] == 4
    doc = await db.trail_geometry.find_one({"trail_id": "usfs:n-greyrock"})
    assert doc["origin"] == "on_demand" and doc["source"] == "usfs" and len(doc["paths"]) == 2
    assert upstream.count(gc.USFS_URL) == 1
    assert upstream.count(gc.COTREX_URL) == 0  # no trailheads for USFS

    await api.get("/api/geometry/gpx-data", params={"id": "usfs:n-greyrock"})
    assert upstream.count(gc.USFS_URL) == 1  # served from the cache


@pytest.mark.asyncio
async def test_source_down_returns_502_and_caches_nothing(api, db, upstream):
    upstream.down = {"cotrex", "usfs"}
    for tid in ("cotrex:2", "usfs:n-greyrock"):
        assert (await api.get("/api/geometry", params={"ids": tid})).status_code == 502
        assert (await api.get("/api/geometry/gpx-data", params={"id": tid})).status_code == 502
    assert await db.trail_geometry.count_documents({"trail_id": {"$ne": MESA_ID}}) == 0


@pytest.mark.asyncio
async def test_no_features_is_cached_as_not_found_for_24h(api, db, upstream):
    assert (await api.get("/api/geometry/gpx-data", params={"id": "usfs:n-greyrock"})).status_code == 404
    calls = len(upstream.calls)
    assert (await api.get("/api/geometry/gpx-data", params={"id": "usfs:n-greyrock"})).status_code == 404
    assert len(upstream.calls) == calls
    doc = await db.trail_geometry.find_one({"trail_id": "usfs:n-greyrock"})
    assert doc["found"] is False

    await db.trail_geometry.update_one(
        {"trail_id": "usfs:n-greyrock"},
        {"$set": {"fetched_at": gc._now() - gc.NOT_FOUND_TTL - timedelta(minutes=1)}})
    await api.get("/api/geometry/gpx-data", params={"id": "usfs:n-greyrock"})
    assert len(upstream.calls) > calls


@pytest.mark.asyncio
async def test_nps_and_osm_without_stored_geometry_are_404(api, upstream):
    for tid in ("nps:n-bear", "osm:n-way", "nps:n-unknown"):
        assert (await api.get("/api/geometry/gpx-data", params={"id": tid})).status_code == 404
    assert upstream.calls == []
    resp = await api.get("/api/geometry", params={"ids": "nps:n-bear"})
    assert resp.status_code == 200 and resp.json()["trails"] == []


@pytest.mark.asyncio
async def test_gpx_has_one_trkseg_per_path_and_distance_excludes_jumps(api, upstream):
    gpx = await api.get("/api/geometry/gpx", params={"id": MESA_ID})
    assert gpx.status_code == 200
    assert gpx.text.count("<trkseg>") == 3
    assert gpx.headers["content-disposition"].endswith('Mesa_Trail.gpx"')

    stats = (await api.get("/api/geometry/gpx-data", params={"id": MESA_ID})).json()["stats"]
    expected = sum(gc.path_length_mi(p) for p in (P1, P2, P3))
    assert stats["distance_mi"] == pytest.approx(expected, abs=0.01)
    flat = P1 + P2 + P3
    with_jumps = gc.path_length_mi(flat)
    assert with_jumps - stats["distance_mi"] > 10  # the jumps are not counted
    assert stats["waypoint_count"] == 7


@pytest.mark.asyncio
async def test_elevation_failure_keeps_route_and_retries_profile_later(api, db, upstream):
    upstream.down = {"elevation"}
    resp = await api.get("/api/geometry", params={"ids": MESA_ID})
    assert resp.status_code == 200
    assert resp.json()["trails"][0]["elevation_profile"] == []

    upstream.down = set()
    upstream.calls.clear()
    await api.get("/api/geometry", params={"ids": MESA_ID})
    assert upstream.calls == []  # too soon to retry

    await db.trail_geometry.update_one(
        {"trail_id": MESA_ID},
        {"$set": {"elevation_attempted_at": gc._now() - timedelta(hours=2)}})
    resp = await api.get("/api/geometry", params={"ids": MESA_ID})
    assert upstream.count(gc.OPEN_METEO_ELEVATION_URL) == 1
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
    xml = geometry_routes._gpx_xml("Rock & Roll <Loop>", [[[-105.0, 39.0]]])
    assert "<name>Rock &amp; Roll &lt;Loop&gt;</name>" in xml
