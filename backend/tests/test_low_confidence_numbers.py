"""Every low-confidence reason that makes the numbers untrustworthy hides length, elevation and time
in the API (computed at read time; the trail_metrics docs are only read), and the region shows up."""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services import trail_metrics as tm

REASONS = {
    "short_geometry": True, "merged_same_name": True, "outside_colorado": True, "no_location": True,
    "suspect_manager": False,   # only the manager is doubtful: the numbers stay
    "some_future_reason": True,  # unknown reasons hide the numbers (safe default)
}
IDS = {r: f"osm:lc-{r.replace('_', '-')}" for r in REASONS}
ALL = list(IDS.values())
COLLS = ("trails", "trail_metrics", "trail_geometry", "trail_locations", "trail_profiles")
PATH = [[[-105.3, 40.0], [-105.3, 40.01], [-105.3, 40.02]]]


def metrics(tid, reason):
    return {"trail_id": tid, "listed_length_mi": 3.0, "mapped_length_mi": 0.1, "length_primary": "listed",
            "length_mi": 3.0, "elevation_gain_ft": 500, "elevation_gain_source": "computed", "est_time_min": 90,
            "flags": [reason], "low_confidence": True, "low_confidence_reasons": [reason],
            "hidden_fields": ["manager"] if reason == "suspect_manager" else [], "exclude_from_map": False}


@pytest_asyncio.fixture
async def client():
    await connect_db()
    db = get_db()
    for c in COLLS:
        await db[c].delete_many({"trail_id": {"$in": ALL}})
    await db.trails.insert_many([
        {"trail_id": tid, "name": f"LC {r}", "source": "OSM", "difficulty": "easy", "length_miles": 3.0,
         "elevation_gain_ft": 500, "manager": "Rio Grande NF", "region": "Colorado"} for r, tid in IDS.items()])
    await db.trail_metrics.insert_many([metrics(tid, r) for r, tid in IDS.items()])
    await db.trail_locations.insert_many([{"trail_id": tid, "source": "osm", "name": "x", "lat": 37.7, "lng": -106.5} for tid in ALL])
    await db.trail_geometry.insert_many([
        {"trail_id": tid, "source": "OSM", "name": f"LC {r}", "paths": PATH, "length_mi": 1.4, "found": True,
         "elevation_profile": [{"distance_mi": i * 0.1, "elev_ft": 8000 + i * 30} for i in range(10)], "elevation_complete": True}
        for r, tid in IDS.items()])
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    for c in COLLS:
        await db[c].delete_many({"trail_id": {"$in": ALL}})
    await close_db()


def test_effective_hidden_table():
    for reason, hides in REASONS.items():
        got = tm.effective_hidden(metrics("x", reason))
        assert ({"length", "elevation", "time"} <= set(got)) is hides, reason
    assert tm.effective_hidden(None) == []
    assert tm.effective_hidden({"low_confidence_reasons": []}) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", list(REASONS))
async def test_detail_and_lists_follow_the_table(client, reason):
    tid, hides = IDS[reason], REASONS[reason]
    detail = (await client.get(f"/api/trails/by-id/{tid}")).json()
    search = next(t for t in (await client.get(f"/api/trails/search/LC {reason}")).json()["trails"] if t["trail_id"] == tid)
    rows = [detail, search]
    if reason not in ("outside_colorado", "no_location"):  # these are off the map by design
        rows.append(next(t for t in (await client.get("/api/trails/featured")).json()["trails"] if t["trail_id"] == tid))
    for t in rows:
        assert t["low_confidence"] is True
        if hides:
            assert {"length", "elevation", "time"} <= set(t["hidden_fields"]), reason
            assert not t.get("length_miles") and not t.get("elevation_gain_ft") and not t.get("est_time_min")
            assert not t.get("listed_length_miles") and not t.get("mapped_length_miles")
        else:
            assert t["length_miles"] == 3.0 and t["elevation_gain_ft"] == 500 and t["est_time_min"] == 90
            assert "length" not in t["hidden_fields"] and "manager" in t["hidden_fields"]


@pytest.mark.asyncio
@pytest.mark.parametrize("reason", list(REASONS))
async def test_route_endpoints_hide_length_and_elevation(client, reason):
    tid, hides = IDS[reason], REASONS[reason]
    g = (await client.get("/api/geometry", params={"ids": tid})).json()["trails"][0]
    data = (await client.get("/api/geometry/gpx-data", params={"id": tid})).json()
    if hides:
        assert g["elevation_profile"] == [] and g["length_mi"] is None
        assert "distance_mi" not in data["stats"] and "max_elevation_ft" not in data["stats"]
        assert data["elevation_profile"] == []
    else:
        assert len(g["elevation_profile"]) == 10
        assert data["stats"]["distance_mi"] > 0 and "max_elevation_ft" in data["stats"]


@pytest.mark.asyncio
async def test_nothing_is_written(client):
    before = await get_db().trail_metrics.find({"trail_id": {"$in": ALL}}, {"_id": 0}).to_list(None)
    for tid in ALL:
        await client.get(f"/api/trails/by-id/{tid}")
    await client.get("/api/trails/featured")
    after = await get_db().trail_metrics.find({"trail_id": {"$in": ALL}}, {"_id": 0}).to_list(None)
    assert before == after


@pytest.mark.asyncio
async def test_by_id_carries_the_managers_area_for_the_region_line(client):
    t = (await client.get(f"/api/trails/by-id/{IDS['short_geometry']}")).json()
    assert t["region"] == "Colorado"                    # the stored value, generic: the UI hides it
    assert t["location"] and "Colorado" in t["location"]  # the manager's area (Rio Grande NF)
    assert t["nearby_city"]
