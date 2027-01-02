"""Trail-id aware readers (backend/app/services/trail_lookup.py and routes).

Throwaway database on the local MongoDB; no network (weather calls are patched).
"""

import os
import uuid

import httpx
from datetime import datetime

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.tests.authutil import login
from backend.app.routes import conditions, photos, reviews, similar, trails
from backend.app.services import auth, trail_lookup as tl

COT = "cotrex:100"
USF = "usfs:n-columbine-trail"
OSM = "osm:555"


def _trail(tid, source, name="Columbine Trail", **kw):
    return {"trail_id": tid, "source": source, "name": name, "difficulty": "easy",
            "length_miles": 2.0, "manager": "Test", **kw}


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
    d = client[f"test_trail_ids_{uuid.uuid4().hex[:8]}"]
    await d.trails.insert_many([
        _trail(COT, "cotrex", cotrex_fid=100),
        _trail(USF, "usfs"),
        _trail(OSM, "osm", name="Columbine Trail"),
        _trail("cotrex:7", "cotrex", name="Near Trail"),
    ])
    await d.trail_locations.insert_many([
        {"trail_id": COT, "source": "cotrex", "name": "Columbine Trail", "lat": 39.0, "lng": -105.0},
        {"trail_id": USF, "source": "usfs", "name": "Columbine Trail", "lat": 38.0, "lng": -106.0},
        {"trail_id": "cotrex:7", "source": "cotrex", "name": "Near Trail", "lat": 39.01, "lng": -105.0},
    ])
    # legacy name centroid pointing somewhere else: must not be used
    await d.trail_centroids.insert_one({"name": "Columbine Trail", "lat": 10.0, "lng": 10.0})
    yield d
    await client.drop_database(d.name)
    client.close()


@pytest_asyncio.fixture
async def api(db, monkeypatch):
    for mod in (trails, reviews, conditions, photos, similar, auth):
        monkeypatch.setattr(mod, "get_db", lambda: db)
    from backend.app.main import app
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", headers=login()) as ac:
        yield ac


def test_is_trail_id():
    assert tl.is_trail_id("cotrex:1") and tl.is_trail_id("usfs:n-x") and tl.is_trail_id("osm:r5")
    assert tl.is_trail_id("nps:n-x")
    assert not tl.is_trail_id("Columbine Trail") and not tl.is_trail_id("foo:bar") and not tl.is_trail_id("")


@pytest.mark.asyncio
async def test_resolve_by_id_name_and_priority(db):
    assert (await tl.resolve_trail(db, USF))["source"] == "usfs"
    assert (await tl.resolve_trail(db, "Columbine Trail"))["trail_id"] == COT  # cotrex first
    assert (await tl.resolve_trail(db, "columbine trail"))["trail_id"] == COT  # case-insensitive
    assert await tl.resolve_trail(db, "nope") is None
    assert await tl.resolve_trail(db, "cotrex:999") is None
    await db.trails.delete_one({"trail_id": COT})
    assert (await tl.resolve_trail(db, "Columbine Trail"))["trail_id"] == USF  # usfs before osm


@pytest.mark.asyncio
async def test_priority_with_real_source_casing(db):
    await db.trails.insert_many([
        {"trail_id": "osm:1", "source": "OSM", "name": "Shared A"},
        {"trail_id": "nps:n-a", "source": "NPS", "name": "Shared A"},
        {"trail_id": "osm:2", "source": "OSM", "name": "Shared B"},
        {"trail_id": "usfs:n-b", "source": "USFS", "name": "Shared B"},
    ])
    assert (await tl.resolve_trail(db, "Shared A"))["trail_id"] == "nps:n-a"
    assert (await tl.resolve_trail(db, "Shared B"))["trail_id"] == "usfs:n-b"


@pytest.mark.asyncio
async def test_locations(db):
    assert (await tl.location_for(db, USF))["lat"] == 38.0
    assert await tl.location_for(db, OSM) is None
    got = await tl.locations_for(db, [COT, USF, OSM])
    assert set(got) == {COT, USF}


@pytest.mark.asyncio
async def test_featured_uses_trail_locations_per_trail(api):
    body = (await api.get("/api/trails/featured")).json()
    by_id = {t["trail_id"]: t for t in body["trails"]}
    assert by_id[COT]["lat"] == 39.0 and by_id[COT]["source"] == "cotrex"
    assert by_id[USF]["lat"] == 38.0 and by_id[USF]["lng"] == -106.0
    assert by_id[USF]["source"] == "usfs"


@pytest.mark.asyncio
async def test_featured_payload_is_trimmed(api, db):
    await db.trails.insert_one(_trail(
        "osm:rich", "osm", name="Rich Trail", length_miles=3.14159, trailblaze_score=77.777,
        hiking=True, hp_rating=4.5, hp_condition="Dry", hp_summary=None, dogs=None,
        wildlife_alert=False, wildlife_alert_species=[]))
    # Stage 4.5a: stats come from reviews that count (real users), not embedded reviews.
    await db.reviews.insert_many([
        {"trail_id": "osm:rich", "uid": f"u{i}", "rating": r, "text": "x", "hidden": False}
        for i, r in enumerate([4, 5, 4])])
    await db.trail_locations.insert_one(
        {"trail_id": "osm:rich", "source": "osm", "name": "Rich Trail", "lat": 39.123456789, "lng": -105.987654321})
    body = (await api.get("/api/trails/featured")).json()
    rich = {t["trail_id"]: t for t in body["trails"]}["osm:rich"]
    assert rich["lat"] == 39.12346 and rich["lng"] == -105.98765
    assert rich["trailblaze_score"] == 77.8 and rich["avg_rating"] == 4.3
    assert rich["length_miles"] == 3.14
    assert rich["review_count"] == 3
    # fields no client code reads, nulls and inactive alerts are not sent
    allowed = {"trail_id", "name", "difficulty", "length_miles", "elevation_gain_ft", "manager", "region",
               "source", "location", "nearby_city", "lat", "lng", "dogs", "surface", "avg_rating",
               "review_count", "hp_summary", "trailblaze_score", "wildlife_alert", "wildlife_alert_species"}
    # Stage 4.5a data-quality fields are part of the contract (sent only when set)
    allowed |= {"length_source", "listed_length_miles", "mapped_length_miles", "elevation_gain_source",
                "est_time_min", "low_confidence", "low_confidence_reasons", "hidden_fields"}
    for t in body["trails"]:
        assert set(t) <= allowed
        assert None not in t.values()
    assert not {"hiking", "hp_rating", "hp_condition", "wildlife_alert"} & set(rich)
    assert len((await api.get("/api/trails/featured")).content) < 2000 * len(body["trails"])


@pytest.mark.asyncio
async def test_featured_returns_unrated_trails(api, db):
    await db.trails.insert_many([
        _trail("osm:u1", "osm", name="Unrated One", difficulty="unknown"),
        _trail("osm:u2", "osm", name="Unrated Two", difficulty="unknown"),
        _trail("osm:u3", "osm", name="Unrated No Coords", difficulty="unknown"),
    ])
    await db.trail_locations.insert_many([
        {"trail_id": "osm:u1", "source": "osm", "name": "Unrated One", "lat": 37.5, "lng": -107.0},
        {"trail_id": "osm:u2", "source": "osm", "name": "Unrated Two", "lat": 37.6, "lng": -107.1},
    ])
    body = (await api.get("/api/trails/featured")).json()
    by_id = {t["trail_id"]: t for t in body["trails"]}
    assert by_id["osm:u1"]["difficulty"] == "unknown"
    assert "osm:u2" in by_id and by_id[COT]["difficulty"] == "easy"
    assert "osm:u3" not in by_id  # no coordinates: dropped as before
    assert body["total"] == len(body["trails"])

    for alias in ("unrated", "unknown"):
        only = (await api.get("/api/trails/featured", params={"difficulty": alias})).json()
        assert {t["trail_id"] for t in only["trails"]} == {"osm:u1", "osm:u2"}
    easy = (await api.get("/api/trails/featured", params={"difficulty": "easy"})).json()
    assert {t["trail_id"] for t in easy["trails"]}.isdisjoint({"osm:u1", "osm:u2"})
    assert COT in {t["trail_id"] for t in easy["trails"]}


@pytest.mark.asyncio
async def test_nearby_own_location_and_exclusion(api):
    r = (await api.get("/api/trails/nearby", params={"lat": 38.0, "lng": -106.0, "radius_miles": 5})).json()
    assert [t["trail_id"] for t in r] == [USF]
    r = (await api.get("/api/trails/nearby", params={"lat": 39.0, "lng": -105.0, "radius_miles": 5})).json()
    assert {t["trail_id"] for t in r} == {COT, "cotrex:7"}
    r = (await api.get("/api/trails/nearby", params={
        "lat": 39.0, "lng": -105.0, "radius_miles": 5, "exclude_trail_id": COT})).json()
    assert [t["trail_id"] for t in r] == ["cotrex:7"]
    r = (await api.get("/api/trails/nearby", params={
        "lat": 39.0, "lng": -105.0, "radius_miles": 5, "exclude_name": "Near Trail"})).json()
    assert [t["trail_id"] for t in r] == [COT]


@pytest.mark.asyncio
async def test_by_id_and_legacy_fid(api):
    r = await api.get(f"/api/trails/by-id/{USF}")
    assert r.status_code == 200 and r.json()["source"] == "usfs" and r.json()["trail_id"] == USF
    assert r.json()["lat"] == 38.0 and r.json()["lng"] == -106.0
    assert (await api.get(f"/api/trails/by-id/{OSM}")).json()["lat"] is None
    assert (await api.get("/api/trails/by-id/usfs:missing")).status_code == 404
    assert (await api.get("/api/trails/100")).json()["trail_id"] == COT


@pytest.mark.asyncio
async def test_legacy_trail_id_alias(api, db, monkeypatch):
    await db.trails.update_one({"trail_id": USF}, {"$set": {
        "trail_id": "usfs:1234", "legacy_trail_ids": [USF]}})
    await db.trail_locations.update_one({"trail_id": USF}, {"$set": {"trail_id": "usfs:1234"}})
    r = await api.get(f"/api/trails/by-id/{USF}")
    assert r.status_code == 200
    body = r.json()
    assert body["trail_id"] == "usfs:1234" and body["resolved_from"] == USF
    assert body["lat"] == 38.0  # location looked up under the new id
    new = (await api.get("/api/trails/by-id/usfs:1234")).json()
    assert new["trail_id"] == "usfs:1234" and new["resolved_from"] is None
    assert (await api.get("/api/trails/by-id/usfs:unknown")).status_code == 404
    # shared resolver and geometry ref resolution
    assert (await tl.resolve_trail(db, USF))["trail_id"] == "usfs:1234"
    assert await tl.resolve_trail(db, "usfs:unknown") is None
    from backend.app.routes import geometry
    monkeypatch.setattr(geometry, "get_db", lambda: db)
    got = await geometry._resolve_refs([USF, "usfs:1234", "usfs:unknown"])
    assert [t["trail_id"] for t in got] == ["usfs:1234"]  # alias and new id dedupe
    # reviews filter built from an old id targets the new id
    flt = await tl.trail_ref_filter(db, USF)
    assert {"trail_id": "usfs:1234"} in flt["$or"]


class _Resp:
    def __init__(self, data):
        self._d = data

    def raise_for_status(self):
        pass

    def json(self):
        return self._d


@pytest.fixture
def weather(monkeypatch):
    calls = []

    def fake_get(url, params=None, timeout=None):
        calls.append(params)
        return _Resp({"daily": {
            "time": ["2026-12-23", "2026-12-24"], "temperature_2m_max": [60, 50],
            "precipitation_sum": [0, 0], "snowfall_sum": [0, 0], "wind_speed_10m_max": [5, 5]}})

    monkeypatch.setattr(trails.requests, "get", fake_get)
    return calls


@pytest.mark.asyncio
async def test_best_day_and_crowd_id_and_legacy_name(api, weather):
    r = await api.get(f"/api/trails/best-day/{USF}")
    assert r.status_code == 200 and r.json()["trail_id"] == USF
    assert weather[-1]["latitude"] == 38.0
    r = await api.get("/api/trails/best-day/Columbine Trail")
    assert r.status_code == 200 and weather[-1]["latitude"] == 39.0  # not the 10.0 centroid
    r = await api.get(f"/api/trails/crowd/{USF}")
    assert r.status_code == 200 and r.json()["trail_id"] == USF and weather[-1]["latitude"] == 38.0
    assert (await api.get("/api/trails/crowd/Columbine Trail")).status_code == 200
    assert (await api.get("/api/trails/best-day/usfs:missing")).status_code == 404


@pytest.mark.asyncio
async def test_seasonal_id_and_name(api, db, monkeypatch):
    seen = []

    async def fake(db_, trail_name, lat, lng, trail_id=None):
        seen.append((trail_name, lat, trail_id))
        return {"best_months": [6], "worst_months": [1], "monthly_scores": {"6": 90}}

    monkeypatch.setattr(trails, "analyze_seasonal_scores", fake)
    assert (await api.get(f"/api/trails/seasonal/{USF}")).status_code == 200
    assert (await api.get("/api/trails/seasonal/Columbine Trail")).status_code == 200
    assert seen == [("Columbine Trail", 38.0, USF), ("Columbine Trail", 39.0, COT)]
    assert (await db.trails.find_one({"trail_id": USF}))["best_months"] == [6]
    assert "best_months" not in await db.trails.find_one({"trail_id": OSM})

_T3, _T2, _T1 = (datetime(2026, 12, d) for d in (3, 2, 1))


@pytest.mark.asyncio
async def test_reviews_by_id_include_legacy_and_post_stores_id(api, db):
    await db.reviews.insert_many([
        {"trail_name": "Columbine Trail", "trail_id": USF, "rating": 5, "reported_at": _T3, "uid": "other"},
        {"trail_name": "Columbine Trail", "trail_id": COT, "rating": 1, "reported_at": _T2, "uid": "other"},
        {"trail_name": "Columbine Trail", "rating": 4, "reported_at": _T1, "uid": "other"},  # legacy name-only
    ])
    r = (await api.get(f"/api/reviews/{USF}")).json()
    assert sorted(x["rating"] for x in r) == [4, 5]
    r = (await api.get("/api/reviews/Columbine Trail")).json()  # name -> cotrex
    assert sorted(x["rating"] for x in r) == [1, 4]
    s = (await api.get(f"/api/reviews/{USF}/summary")).json()
    assert s["total_reviews"] == 2

    p = await api.post("/api/reviews", json={"trail_name": "Columbine Trail", "trail_id": USF, "rating": 3})
    assert p.status_code == 201 and p.json()["trail_id"] == USF
    saved = await db.reviews.find_one({"rating": 3})
    assert saved["trail_id"] == USF and saved["trail_name"] == "Columbine Trail"
    p = await api.post("/api/reviews", json={"trail_name": "Unknown Trail", "rating": 2})
    assert p.status_code == 404 and p.json()["reason"] == "not_found"


@pytest.mark.asyncio
async def test_conditions_by_id(api, db):
    await db.conditions.insert_many([
        {"trail_name": "Columbine Trail", "trail_id": USF, "condition": "Muddy", "reported_at": 2},
        {"trail_name": "Columbine Trail", "trail_id": COT, "condition": "Snow", "reported_at": 1},
        {"trail_name": "Columbine Trail", "condition": "Clear", "reported_at": 0},
    ])
    r = (await api.get(f"/api/conditions/{USF}")).json()
    assert [x["condition"] for x in r] == ["Muddy", "Clear"]
    p = await api.post("/api/conditions/report", json={"trail_name": "Columbine Trail", "trail_id": COT, "condition": "Icy"})
    assert p.json()["trail_id"] == COT


@pytest.mark.asyncio
async def test_photos_by_id_and_legacy_name(api, db):
    ph = {"title": "t", "url": "u", "thumb_url": "th", "description": "d"}
    await db.trail_photos.insert_many([
        {"trail_name": "Columbine Trail", "trail_id": USF, "photos": [ph]},
        {"trail_name": "Old Trail", "photos": [ph, ph]},
    ])
    assert len((await api.get("/api/photos", params={"trail_id": USF})).json()["photos"]) == 1
    assert (await api.get("/api/photos", params={"trail_id": COT})).json()["photos"] == []
    assert len((await api.get("/api/photos", params={"name": "Old Trail"})).json()["photos"]) == 2
    assert (await api.get("/api/photos")).status_code == 422


@pytest.mark.asyncio
async def test_surprise_and_search_carry_trail_id(api):
    r = (await api.get("/api/trails/surprise")).json()
    assert r["trail"]["trail_id"] and r["trail"]["source"]
    r = (await api.get("/api/trails/search/Near")).json()
    assert r["trails"][0]["trail_id"] == "cotrex:7"


def test_models_and_chat_refs():
    from backend.app.models.chat import TrailReference
    from backend.app.models.itinerary import ItineraryTrail
    from backend.app.services.ai_service import extract_trail_references

    class D:
        metadata = {"name": "X", "trail_id": USF, "source": "usfs"}

    refs = extract_trail_references({"retrieved_docs": [D()]})
    ref = TrailReference(**refs[0])
    assert ref.trail_id == USF and ref.source == "usfs"
    assert ItineraryTrail(name="X").trail_id is None
    assert ItineraryTrail(name="X", trail_id=COT).trail_id == COT


def _is_utc_z(value: str) -> bool:
    from datetime import datetime, timezone
    return value.endswith("Z") and datetime.fromisoformat(value.replace("Z", "+00:00")).utcoffset() == timezone.utc.utcoffset(None)


@pytest.mark.asyncio
async def test_conditions_and_reviews_timestamps_are_utc_z(api, db):
    from datetime import datetime
    # Mongo hands back naive datetimes that are UTC; they must leave the API with a Z.
    when = datetime(2026, 12, 17, 5, 41, 39, 491000)
    await db.conditions.insert_one({"trail_name": "Columbine Trail", "trail_id": USF, "condition": "Muddy", "reported_at": when})
    await db.reviews.insert_one({"trail_name": "Columbine Trail", "trail_id": USF, "rating": 5, "reported_at": when, "uid": "other"})

    recent = (await api.get("/api/conditions/recent")).json()
    assert recent[0]["reported_at"] == "2026-12-17T05:41:39.491000Z"
    per_trail = (await api.get(f"/api/conditions/{USF}")).json()
    assert per_trail[0]["reported_at"] == "2026-12-17T05:41:39.491000Z"
    rev = (await api.get(f"/api/reviews/{USF}")).json()
    assert rev[0]["created_at"] == "2026-12-17T05:41:39.491000Z"

    posted_c = (await api.post("/api/conditions/report", json={"trail_name": "Columbine Trail", "trail_id": USF, "condition": "Icy"})).json()
    posted_r = (await api.post("/api/reviews", json={"trail_name": "Columbine Trail", "trail_id": USF, "rating": 4})).json()
    assert _is_utc_z(posted_c["reported_at"]) and _is_utc_z(posted_r["created_at"])


# --- event loop must not be blocked by slow external calls -------------------

SLOW = 1.5


def _slow_get(url, params=None, timeout=None, **kw):
    import time
    time.sleep(SLOW)  # runs in a worker thread when the handler is non-blocking
    return _Resp({"daily": {
        "time": ["2026-12-23", "2026-12-24"], "temperature_2m_max": [60, 50],
        "temperature_2m_mean": [30, 31], "precipitation_sum": [0, 0],
        "snowfall_sum": [0, 0], "wind_speed_10m_max": [5, 5]}, "current": {}})


async def _featured_while(api, monkeypatch, path):
    import asyncio
    import time
    monkeypatch.setattr(trails.requests, "get", _slow_get)
    t0 = time.perf_counter()
    done = {}

    async def hit(name, url):
        r = await api.get(url)
        done[name] = time.perf_counter() - t0
        return r

    slow, fast = await asyncio.gather(
        hit("slow", path), hit("fast", "/api/trails/featured?limit=5"))
    assert slow.status_code == 200 and fast.status_code == 200
    assert done["slow"] >= SLOW
    assert done["fast"] < SLOW * 0.6, done  # would be >= SLOW if the loop were blocked


@pytest.mark.asyncio
async def test_best_day_does_not_block_event_loop(api, monkeypatch):
    await _featured_while(api, monkeypatch, f"/api/trails/best-day/{USF}")


@pytest.mark.asyncio
async def test_crowd_does_not_block_event_loop(api, monkeypatch):
    await _featured_while(api, monkeypatch, f"/api/trails/crowd/{USF}")


@pytest.mark.asyncio
async def test_seasonal_does_not_block_event_loop(api, monkeypatch):
    await _featured_while(api, monkeypatch, f"/api/trails/seasonal/{USF}")


@pytest.mark.asyncio
async def test_weather_does_not_block_event_loop(api, monkeypatch):
    await _featured_while(api, monkeypatch, "/api/weather?lat=39&lng=-105")
