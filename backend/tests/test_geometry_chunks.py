"""/api/geometry answers at most MAX_NAMES refs per request and says which ones it answered."""

import pytest
from httpx import ASGITransport, AsyncClient

from backend.app.routes import geometry as g
from backend.app.services.geometry_cache import GeometryUnavailable

PATH = [[-105.0, 40.0], [-105.01, 40.01]]


@pytest.fixture
def api_env(monkeypatch):
    """Eight trails t:0..t:7: t:3 has no route, t:1 is unreachable; t:404 matches no trail."""
    async def fake_resolve(db, ref, proj=None):
        return None if ref == "t:404" else {"trail_id": ref, "name": ref.upper(), "source": "osm"}

    async def fake_many(db, docs):
        out = []
        for d in docs:
            if d["trail_id"] == "t:1":
                out.append(GeometryUnavailable("down"))
            elif d["trail_id"] == "t:3":
                out.append(None)
            else:
                out.append({"trail_id": d["trail_id"], "name": d["name"], "paths": [PATH], "coordinates": PATH,
                            "trailheads": [], "elevation_profile": []})
        return out

    monkeypatch.setattr(g, "resolve_trail", fake_resolve)
    monkeypatch.setattr(g, "get_many", fake_many)
    monkeypatch.setattr(g, "get_db", lambda: None)


async def _get(ids):
    from backend.app.main import app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        return await ac.get("/api/geometry", params={"ids": ids})


@pytest.mark.asyncio
async def test_more_than_five_ids_are_truncated_explicitly(api_env):
    ids = [f"t:{i}" for i in (0, 2, 4, 5, 6, 7, 8)]
    r = await _get(",".join(ids))
    assert r.status_code == 200
    body = r.json()
    assert [t["trail_id"] for t in body["trails"]] == ids[:5]
    assert body["processed"] == ids[:5]
    assert body["skipped"] == ids[5:]


@pytest.mark.asyncio
async def test_processed_separates_no_route_from_unreachable(api_env):
    r = await _get("t:0,t:1,t:3,t:404")
    body = r.json()
    assert [t["trail_id"] for t in body["trails"]] == ["t:0"]
    # t:3 (no route) and t:404 (no such trail) are answered; t:1 (source down) is not, so it can be retried
    assert body["processed"] == ["t:0", "t:3", "t:404"]
    assert body["skipped"] == []


@pytest.mark.asyncio
async def test_duplicates_do_not_eat_the_limit(api_env):
    r = await _get("t:0,t:0,t:2,t:4,t:5,t:6")
    body = r.json()
    assert len(body["trails"]) == 5 and body["skipped"] == []
