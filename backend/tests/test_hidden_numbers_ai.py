"""Low-confidence trails: the AI paths (narrate, itineraries) never hand out the hidden numbers,
and the featured cards cache builds once for concurrent misses. No model calls."""

import asyncio

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.routes import itineraries as itin
from backend.app.routes import narrate as nr
from backend.app.routes import trails as trails_routes

DRY = "osm:hid-dry-saint-vrain"
OK = "osm:hid-fine-ridge"
IDS = [DRY, OK]


@pytest_asyncio.fixture
async def db():
    await connect_db()
    d = get_db()
    for c in ("trails", "trail_metrics"):
        await d[c].delete_many({"trail_id": {"$in": IDS}})
    await d.trails.insert_many([
        {"trail_id": DRY, "name": "DRY SAINT VRAIN", "source": "OSM", "difficulty": "moderate",
         "length_miles": 0.1, "elevation_gain_ft": 20, "nearby_city": "Lyons"},
        {"trail_id": OK, "name": "Fine Ridge Trail", "source": "OSM", "difficulty": "easy",
         "length_miles": 2.5, "elevation_gain_ft": 300, "nearby_city": "Lyons"}])
    await d.trail_metrics.insert_one({
        "trail_id": DRY, "length_mi": 0.1, "listed_length_mi": 0.1, "mapped_length_mi": 0.1,
        "elevation_gain_ft": 20, "est_time_min": 3, "hidden_fields": [],
        "low_confidence": True, "low_confidence_reasons": ["merged_same_name"]})
    yield d
    for c in ("trails", "trail_metrics"):
        await d[c].delete_many({"trail_id": {"$in": IDS}})
    await d.itineraries.delete_many({"title": "hid-test"})
    await close_db()


@pytest.mark.asyncio
async def test_narrate_facts_and_prompt_for_merged_same_name_have_no_numbers(db):
    req = nr.NarrateRequest(trail_name="DRY SAINT VRAIN", trail_id=DRY)
    facts = await nr.trail_facts(db, req)
    assert facts["length_mi"] is None and facts["gain_ft"] is None
    assert set(facts["hidden"]) >= {"length", "elevation", "time"}
    prompt = nr.build_prompt(req, {**facts, "weather": "clear", "season": "fall"})
    assert "Length: not reliable for this trail" in prompt
    assert "Elevation gain: not reliable for this trail" in prompt
    assert "Time: not reliable for this trail" in prompt
    for number in ("0.1", "20 ft", "3 min"):
        assert number not in prompt


@pytest.mark.asyncio
async def test_narrate_keeps_numbers_for_a_normal_trail(db):
    facts = await nr.trail_facts(db, nr.NarrateRequest(trail_name="Fine Ridge Trail", trail_id=OK))
    prompt = nr.build_prompt(nr.NarrateRequest(trail_name="x"), facts)
    assert "Length: 2.5 miles" in prompt and "Elevation gain: 300 ft" in prompt
    assert "not reliable" not in prompt.split("Use only")[0]


@pytest.mark.asyncio
async def test_itinerary_prompt_list_hides_the_length_and_uses_one_metrics_query(db, monkeypatch):
    from backend.app.services import trail_metrics as tm
    calls = []
    real = tm.metrics_by_id

    async def counting(d, ids=None):
        calls.append(list(ids or []))
        return await real(d, ids)

    monkeypatch.setattr(tm, "metrics_by_id", counting)
    sample = await db.trails.find({"trail_id": {"$in": IDS}}, {"_id": 0}).to_list(length=None)
    text = await itin.itinerary_trail_list(db, sample)
    assert len(calls) == 1 and set(calls[0]) == set(IDS)
    dry = next(l for l in text.splitlines() if "DRY SAINT VRAIN" in l)
    assert "length not reliable" in dry and "0.1" not in dry
    assert "2.5 mi" in next(l for l in text.splitlines() if "Fine Ridge" in l)


@pytest.mark.asyncio
async def test_saved_itinerary_treats_hidden_lengths_as_unknown(db):
    items = [{"trails": [
        {"name": "DRY SAINT VRAIN", "trail_id": DRY, "length_miles": 0.1},
        {"name": "Fine Ridge Trail", "trail_id": OK, "length_miles": 2.5},
        {"name": "Typed by hand", "length_miles": 1.0}]}]
    await itin.hide_unreliable_lengths(db, items)
    got = [t["length_miles"] for t in items[0]["trails"]]
    assert got == [None, 2.5, 1.0]


@pytest.mark.asyncio
async def test_featured_cards_cache_builds_once_for_concurrent_misses(monkeypatch):
    builds = []

    async def slow_build(limit, difficulty):
        builds.append(1)
        await asyncio.sleep(0.2)
        return []

    monkeypatch.setattr(trails_routes, "_map_trails", slow_build)
    trails_routes._cards_cache.update(at=0.0, trails=None)
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            rs = await asyncio.gather(*[ac.get("/api/trails/featured/cards") for _ in range(6)])
            assert all(r.status_code == 200 for r in rs)
            assert len(builds) == 1
            await ac.get("/api/trails/featured/cards")  # fresh cache: still one build
            assert len(builds) == 1
    finally:
        trails_routes._cards_cache.update(at=0.0, trails=None)
