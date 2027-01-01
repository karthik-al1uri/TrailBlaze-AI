"""
GET /api/geometry/previews: small route outlines for several trails in one request.

MongoDB is a throwaway database on the local test instance; nothing is fetched from a trail's source.
"""

import math
import os
import uuid

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.routes import geometry as geometry_routes
from backend.app.routes.geometry import PREVIEW_POINTS, simplify_path, simplify_paths


def _wiggle(n: int, lng0=-105.3, lat0=40.0):
    """A long wavy line of n points."""
    return [[lng0 + i * 0.0005, lat0 + 0.01 * math.sin(i / 25)] for i in range(n)]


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
    name = f"test_previews_{uuid.uuid4().hex[:8]}"
    database = client[name]
    await database.trail_geometry.insert_many([
        {"trail_id": "cotrex:long", "paths": [_wiggle(900)], "found": True},
        {"trail_id": "cotrex:short", "paths": [[[-105.0, 40.0], [-105.01, 40.01], [-105.02, 40.0]]]},
        {"trail_id": "cotrex:multi", "paths": [_wiggle(300), _wiggle(200, lat0=40.2), [[-105.5, 40.5]]]},
        {"trail_id": "cotrex:gone", "found": False, "paths": []},
    ])
    yield database
    await client.drop_database(name)
    client.close()


@pytest_asyncio.fixture
async def api(db, monkeypatch):
    monkeypatch.setattr(geometry_routes, "get_db", lambda: db)
    from backend.app.main import app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac


def test_simplify_path_keeps_the_ends_and_the_budget():
    line = _wiggle(500)
    out = simplify_path(line, 40)
    assert len(out) == 40
    assert out[0] == line[0] and out[-1] == line[-1]
    # points stay in their original order
    assert [p[0] for p in out] == sorted(p[0] for p in out)
    assert simplify_path(line[:10], 40) == line[:10]


def test_simplify_paths_total_is_within_budget():
    out = simplify_paths([_wiggle(600), _wiggle(400, lat0=40.3), _wiggle(50, lat0=40.6)])
    assert 0 < sum(len(p) for p in out) <= PREVIEW_POINTS
    assert all(len(p) >= 2 for p in out)
    assert simplify_paths([[[1.0, 2.0]]]) == []  # a single point is not a route


@pytest.mark.asyncio
async def test_previews_one_request_at_most_80_points_missing_omitted(api):
    resp = await api.get("/api/geometry/previews", params={"ids": "cotrex:long,cotrex:short,cotrex:nope,cotrex:gone,cotrex:multi"})
    assert resp.status_code == 200
    previews = resp.json()["previews"]
    # asked-for order; unknown and not-found trails are left out, not errors
    assert [p["trail_id"] for p in previews] == ["cotrex:long", "cotrex:short", "cotrex:multi"]
    for p in previews:
        assert 0 < sum(len(seg) for seg in p["paths"]) <= PREVIEW_POINTS
    short = next(p for p in previews if p["trail_id"] == "cotrex:short")
    assert short["paths"] == [[[-105.0, 40.0], [-105.01, 40.01], [-105.02, 40.0]]]
    multi = next(p for p in previews if p["trail_id"] == "cotrex:multi")
    assert len(multi["paths"]) == 2  # the one-point segment is dropped


@pytest.mark.asyncio
async def test_previews_validates_ids(api):
    assert (await api.get("/api/geometry/previews")).status_code == 400
    assert (await api.get("/api/geometry/previews", params={"ids": " , "})).status_code == 400
    twelve = ",".join(f"cotrex:{i}" for i in range(12))
    assert (await api.get("/api/geometry/previews", params={"ids": twelve})).status_code == 200
    assert (await api.get("/api/geometry/previews", params={"ids": twelve + ",cotrex:13"})).status_code == 400
    # repeated ids count once
    assert (await api.get("/api/geometry/previews", params={"ids": ",".join(["cotrex:long"] * 20)})).status_code == 200
