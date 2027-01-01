"""Stage 4.5a data-quality fields merged into the API (trail_metrics, trail_routes, trail_profiles).

A throwaway set of trails is written to the test database; nothing is fetched from outside.
"""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app

BIG, SHORT, PLAIN = "osm:q45-big", "osm:q45-short", "osm:q45-plain"
IDS = [BIG, SHORT, PLAIN]
COLLS = ("trails", "trail_metrics", "trail_routes", "trail_profiles", "trail_geometry", "trail_locations")

RAW = [[[-105.0, 39.9], [-105.0, 39.91]], [[-105.0, 39.95], [-105.0, 39.96]]]   # stored, unordered
CLEAN = [[[-105.0, 39.9], [-105.0, 39.91], [-105.0, 39.92]]]                     # stitched route
PROFILE = [{"distance_mi": i * 0.1, "elev_ft": 7000 + i * 10, "lat": 39.9 + i * 0.001, "lng": -105.0}
           for i in range(40)]


@pytest_asyncio.fixture
async def client():
    await connect_db()
    db = get_db()
    for c in COLLS:
        await db[c].delete_many({"trail_id": {"$in": IDS}})
    await db.reviews.delete_many({"trail_id": {"$in": IDS}})
    await db.trails.insert_many([
        {"trail_id": BIG, "name": "Q45 Big Loop", "source": "OSM", "difficulty": "moderate",
         "length_miles": 5.0, "elevation_gain_ft": 100, "manager": "Rio Grande NF", "region": "San Juans",
         "reviews": [{"rating": 5, "text": "synthetic"}]},
        {"trail_id": SHORT, "name": "Q45 Short Trail", "source": "OSM", "difficulty": "easy",
         "length_miles": 0.18, "elevation_gain_ft": 40},
        {"trail_id": PLAIN, "name": "Q45 Plain Trail", "source": "OSM", "difficulty": "easy",
         "length_miles": 2.0},   # no metrics row: behaves as before
    ])
    await db.trail_locations.insert_many([
        {"trail_id": BIG, "source": "osm", "name": "Q45 Big Loop", "lat": 39.9, "lng": -105.0},
        {"trail_id": PLAIN, "source": "osm", "name": "Q45 Plain Trail", "lat": 39.5, "lng": -105.5},
    ])
    await db.trail_metrics.insert_many([
        {"trail_id": BIG, "listed_length_mi": 5.0, "mapped_length_mi": 12.38, "length_primary": "mapped",
         "length_mi": 12.38, "elevation_gain_ft": 1800, "elevation_gain_source": "computed",
         "est_time_min": 300, "hidden_fields": [], "low_confidence": False, "low_confidence_reasons": [],
         "exclude_from_map": False, "manager_fix": "Arapaho & Roosevelt NF"},
        {"trail_id": SHORT, "listed_length_mi": 0.18, "mapped_length_mi": 0.18, "length_primary": "listed",
         "length_mi": 0.18, "est_time_min": None, "hidden_fields": ["length", "elevation", "time"],
         "low_confidence": True, "low_confidence_reasons": ["short_geometry"], "exclude_from_map": False},
    ])
    await db.trail_geometry.insert_many([
        {"trail_id": BIG, "source": "OSM", "name": "Q45 Big Loop", "paths": RAW, "length_mi": 99.0,
         "found": True, "elevation_profile": [{"distance_mi": 0, "elev_ft": 1}], "elevation_complete": True},
        {"trail_id": SHORT, "source": "OSM", "name": "Q45 Short Trail", "paths": RAW, "length_mi": 0.18,
         "found": True, "elevation_profile": [{"distance_mi": 0, "elev_ft": 1}], "elevation_complete": True},
    ])
    await db.trail_routes.insert_one({
        "trail_id": BIG, "paths": CLEAN, "start": {"lat": 39.9, "lng": -105.0},
        "end": {"lat": 39.92, "lng": -105.0}, "length_mi": 12.38, "fragments_dropped": 1, "changed": True})
    await db.trail_profiles.insert_one({"trail_id": BIG, "points": PROFILE})
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    for c in COLLS:
        await db[c].delete_many({"trail_id": {"$in": IDS}})
    await db.reviews.delete_many({"trail_id": {"$in": IDS}})
    await close_db()


@pytest.mark.asyncio
async def test_by_id_uses_mapped_length_computed_gain_time_and_fixed_manager(client):
    t = (await client.get(f"/api/trails/by-id/{BIG}")).json()
    assert t["length_miles"] == 12.38 and t["length_source"] == "mapped"
    assert t["listed_length_miles"] == 5.0 and t["mapped_length_miles"] == 12.38
    assert t["elevation_gain_ft"] == 1800 and t["elevation_gain_source"] == "computed"
    assert t["est_time_min"] == 300
    assert t["manager"] == "Arapaho & Roosevelt NF"
    assert t["low_confidence"] is False and t["hidden_fields"] == []
    assert t["reviews"] == [] and t["avg_rating"] is None and t["review_count"] == 0  # synthetic dropped
    assert isinstance(t["trailblaze_score"], float)


@pytest.mark.asyncio
async def test_featured_omits_values_equal_to_length_and_default_sources(client):
    by = {t["trail_id"]: t for t in (await client.get("/api/trails/featured")).json()["trails"]}
    big, plain = by[BIG], by[PLAIN]
    # mapped == length_miles and computed (default) gain source are omitted; the differing listed length stays
    assert big["length_miles"] == 12.38 and "mapped_length_miles" not in big
    assert big["listed_length_miles"] == 5.0 and big["length_source"] == "mapped"
    assert big["elevation_gain_ft"] == 1800 and "elevation_gain_source" not in big
    assert big["est_time_min"] == 300
    # no metrics row: listed == length_miles and the default "listed" source are omitted
    assert plain["length_miles"] == 2.0
    assert not {"listed_length_miles", "mapped_length_miles", "length_source", "elevation_gain_source"} & set(plain)


@pytest.mark.asyncio
async def test_featured_keeps_non_default_elevation_source(client):
    await get_db().trail_metrics.update_one({"trail_id": BIG}, {"$set": {"elevation_gain_source": "listed"}})
    big = {t["trail_id"]: t for t in (await client.get("/api/trails/featured")).json()["trails"]}[BIG]
    assert big["elevation_gain_source"] == "listed"


@pytest.mark.asyncio
async def test_short_geometry_hides_numbers(client):
    t = (await client.get(f"/api/trails/by-id/{SHORT}")).json()
    assert t["low_confidence"] is True and t["low_confidence_reasons"] == ["short_geometry"]
    assert t["length_miles"] is None and t["elevation_gain_ft"] is None and t["est_time_min"] is None
    assert set(t["hidden_fields"]) == {"length", "elevation", "time"}


@pytest.mark.asyncio
async def test_trail_without_metrics_is_unchanged(client):
    t = (await client.get(f"/api/trails/by-id/{PLAIN}")).json()
    assert t["length_miles"] == 2.0 and t["length_source"] == "listed"
    assert t["est_time_min"] is None and t["low_confidence"] is False and t["hidden_fields"] == []


@pytest.mark.asyncio
async def test_search_carries_the_same_fields(client):
    r = (await client.get("/api/trails/search/Q45 Big")).json()
    (t,) = r["trails"]
    assert t["length_miles"] == 12.38 and t["est_time_min"] == 300 and "manager" in t


@pytest.mark.asyncio
async def test_only_counted_reviews_give_a_rating(client):
    db = get_db()
    await db.reviews.insert_many([
        {"trail_id": BIG, "uid": "u1", "rating": 4, "text": "good", "hidden": False},
        {"trail_id": BIG, "uid": "u2", "rating": 5, "text": "great", "hidden": False},
        {"trail_id": BIG, "uid": "u3", "rating": 1, "text": "hidden one", "hidden": True},
    ])
    t = (await client.get(f"/api/trails/by-id/{BIG}")).json()
    assert t["review_count"] == 2 and t["avg_rating"] == 4.5


@pytest.mark.asyncio
async def test_geometry_returns_the_cleaned_route_profile_and_ends(client):
    r = await client.get("/api/geometry", params={"ids": BIG})
    assert r.status_code == 200
    (g,) = r.json()["trails"]
    assert g["paths"] == CLEAN and g["coordinates"] == CLEAN[0]
    assert g["start"] == {"lat": 39.9, "lng": -105.0} and g["end"] == {"lat": 39.92, "lng": -105.0}
    assert g["length_mi"] == 12.38 and g["fragments_dropped"] == 1
    assert len(g["elevation_profile"]) == 40 and g["elevation_profile"][3]["lat"] == pytest.approx(39.903)
    assert g["elevation_gain_ft"] == 1800 and g["low_confidence"] is False


@pytest.mark.asyncio
async def test_geometry_of_a_short_trail_has_no_profile_or_length(client):
    (g,) = (await client.get("/api/geometry", params={"ids": SHORT})).json()["trails"]
    assert g["low_confidence"] is True and g["hidden_fields"] == ["length", "elevation", "time"]
    assert g["elevation_profile"] == [] and g["elevation_gain_ft"] is None and g["length_mi"] is None


@pytest.mark.asyncio
async def test_previews_use_the_cleaned_route(client):
    p = (await client.get("/api/geometry/previews", params={"ids": BIG})).json()["previews"]
    assert p[0]["paths"] == CLEAN
