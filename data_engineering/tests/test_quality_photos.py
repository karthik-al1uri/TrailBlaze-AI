"""Stage 4.5a photos: licence filter, relevance filter, distance rule, selection (fixtures, offline)."""

import pytest

from data_engineering.quality import photo_rules as rules
from data_engineering.quality import photos_step as ps

# A straight 1 km route going north from (39.0, -105.0).
ROUTE = [[[-105.0, 39.0 + i * 0.0009] for i in range(13)]]


def at(metres_east: float, lat: float = 39.0045):
    """(lat, lng) `metres_east` east of the route."""
    return lat, -105.0 + metres_east / 86_400.0


# ---- licences ---------------------------------------------------------------------------------

@pytest.mark.parametrize("name,expected", [
    ("CC0", "CC0"), ("CC0 1.0", "CC0"),
    ("CC BY 4.0", "CC BY 4.0"), ("CC BY 2.0", "CC BY 2.0"),
    ("CC BY-SA 4.0", "CC BY-SA 4.0"), ("CC BY-SA 3.0", "CC BY-SA 3.0"),
    ("Public domain", "Public domain"), ("PD-USGov-NPS", "Public domain"),
    ("PD-US", "Public domain"), ("CC-PDM", "Public domain"),
])
def test_reusable_licences_are_kept(name, expected):
    got = rules.normalize_license(name)
    assert got and got["license"] == expected and got["license_url"].startswith("https://")


@pytest.mark.parametrize("name", [
    None, "", "All rights reserved", "CC BY-NC 4.0", "CC BY-ND 2.0", "CC BY-NC-SA 3.0",
    "GFDL", "Fair use", "Copyrighted free use", "Attribution", "Non-commercial use only",
])
def test_other_licences_are_rejected(name):
    assert rules.normalize_license(name) is None


def test_nps_public_domain_only_when_credited_to_the_service():
    assert rules.nps_license("NPS Photo / Jane Doe")["license"] == "Public domain"
    assert rules.nps_license("National Park Service")
    assert rules.nps_license("Jane Doe Photography") is None
    assert rules.nps_license(None) is None


# ---- relevance --------------------------------------------------------------------------------

def info(title, cats=(), desc="", mime="image/jpeg", w=1600, restrictions=""):
    return {"title": title, "categories": list(cats), "description": desc, "mime": mime,
            "width": w, "height": 1000, "restrictions": restrictions}


def test_landscape_photo_near_route_is_accepted():
    assert rules.is_relevant_commons(
        info("File:Bear Lake view.jpg", ["Lakes of Colorado", "Rocky Mountain National Park"]), 120)


@pytest.mark.parametrize("title,cats", [
    ("File:Old church in town.jpg", ["Churches in Colorado"]),
    ("File:Highway 7 traffic.jpg", ["Roads in Colorado"]),
    ("File:Main Street building.jpg", ["Buildings in Boulder"]),
    ("File:Hikers group portrait.jpg", ["Portrait photographs"]),
    ("File:Cabin interior.jpg", ["Cabins"]),
    ("File:Scanned postcard.jpg", ["Postcards"]),
])
def test_buildings_roads_people_and_non_landscape_are_rejected(title, cats):
    assert not rules.is_relevant_commons(info(title, cats), 100)


def test_caption_only_landscape_word_does_not_rescue_a_building():
    assert not rules.is_relevant_commons(
        info("File:Church near the lake.jpg", ["Churches in Colorado"], desc="A church by the lake"), 90)


def test_trail_sign_title_stays_out():
    assert not rules.is_relevant_commons(
        info("File:Trail sign at parking lot.jpg", ["Signs in Colorado"], desc="trail sign"), 90)


def test_distance_limit_and_no_signal_rule():
    good = info("File:Bear Lake view.jpg", ["Lakes of Colorado"])
    assert rules.is_relevant_commons(good, 299)
    assert not rules.is_relevant_commons(good, 301)          # farther than ~300 m
    plain = info("File:DSC1234.jpg")                          # no signal either way
    assert rules.is_relevant_commons(plain, 100)
    assert not rules.is_relevant_commons(plain, 200)         # unknown content must be close


@pytest.mark.parametrize("bad", [
    {"mime": "image/svg+xml"}, {"mime": "image/tiff"}, {"w": 600}, {"restrictions": "personality"},
])
def test_file_type_size_and_personality_rights(bad):
    assert not rules.is_relevant_commons(
        info("File:Bear Lake view.jpg", ["Lakes of Colorado"], **bad), 50)


# ---- Commons page parsing ---------------------------------------------------------------------

def commons_page(title, lic, cats, artist="<a href='x'>Jane Doe</a>", **extra):
    return {"title": title, "categories": [{"title": f"Category:{c}"} for c in cats],
            "imageinfo": [{"url": "https://upload.wikimedia.org/x.jpg",
                           "thumburl": "https://upload.wikimedia.org/thumb/a/ab/x.jpg/1280px-x.jpg",
                           "descriptionurl": "https://commons.wikimedia.org/wiki/" + title,
                           "width": 2000, "height": 1300, "mime": "image/jpeg",
                           "extmetadata": {"LicenseShortName": {"value": lic},
                                           "Artist": {"value": artist},
                                           "ImageDescription": {"value": "<b>Lake</b> view"},
                                           **extra}}]}


def test_parse_commons_page_extracts_credit_licence_and_thumb():
    p = ps.parse_commons_page(commons_page("File:Lake.jpg", "CC BY-SA 4.0", ["Lakes of Colorado"]))
    assert p["credit"] == "Jane Doe" and p["license_short"] == "CC BY-SA 4.0"
    assert p["thumb_url"].endswith("/500px-x.jpg") and p["page_url"].endswith("File:Lake.jpg")
    assert p["categories"] == ["Lakes of Colorado"]


class FakeClient:
    """Answers the two Commons calls (geosearch, then imageinfo) from fixtures."""

    def __init__(self, geo, pages):
        self.geo, self.pages = geo, pages

    def get_json(self, url, params=None, **kw):
        if params.get("list") == "geosearch":
            return {"query": {"geosearch": self.geo}}
        return {"query": {"pages": self.pages}}


def test_commons_search_applies_distance_licence_and_relevance():
    near, far = at(100), at(900)
    geo = [
        {"title": "File:Lake.jpg", "lat": near[0], "lon": near[1]},             # accepted
        {"title": "File:Church.jpg", "lat": near[0], "lon": near[1]},           # building
        {"title": "File:NC.jpg", "lat": near[0], "lon": near[1]},               # non-commercial
        {"title": "File:Farlake.jpg", "lat": far[0], "lon": far[1]},            # 900 m away
    ]
    pages = [
        commons_page("File:Lake.jpg", "CC BY 4.0", ["Lakes of Colorado"]),
        commons_page("File:Church.jpg", "CC BY 4.0", ["Churches in Colorado"]),
        commons_page("File:NC.jpg", "CC BY-NC 4.0", ["Lakes of Colorado"]),
        commons_page("File:Farlake.jpg", "CC BY 4.0", ["Lakes of Colorado"]),
    ]
    out = ps.commons_search(FakeClient(geo, pages), ROUTE)
    assert [o["title"] for o in out] == ["Lake"]
    o = out[0]
    assert o["source"] == "wikimedia" and o["license"] == "CC BY 4.0" and o["credit"] == "Jane Doe"
    assert 50 < o["distance_m"] < 150 and o["source_page_url"]


# ---- Mapillary --------------------------------------------------------------------------------

def mapillary_image(lat, lng, **kw):
    return {"id": "123", "thumb_1024_url": "https://scontent.fbcdn.net/a.jpg?oe=6A000000&sig=1",
            "thumb_256_url": "https://scontent.fbcdn.net/b.jpg?oe=69F00000&sig=2",
            "computed_geometry": {"type": "Point", "coordinates": [lng, lat]},
            "is_pano": False, "width": 1920, "height": 1080, "creator": {"username": "marker_geo"}, **kw}


def test_mapillary_image_on_the_trail_is_kept_with_licence_and_credit():
    lat, lng = at(20)
    c = ps.parse_mapillary(mapillary_image(lat, lng), ROUTE)
    assert c["source"] == "mapillary" and c["license"] == "CC BY-SA 4.0" and c["credit"] == "marker_geo"
    assert c["distance_m"] <= 50 and c["source_page_url"].endswith("123")
    assert c["expires_at"] == 0x69F00000                     # earliest signed-url expiry


def test_mapillary_rejects_far_pano_and_incomplete_images():
    lat, lng = at(120)
    assert ps.parse_mapillary(mapillary_image(lat, lng), ROUTE) is None          # > 50 m from the route
    lat, lng = at(10)
    assert ps.parse_mapillary(mapillary_image(lat, lng, is_pano=True), ROUTE) is None
    assert ps.parse_mapillary(mapillary_image(lat, lng, thumb_1024_url=None), ROUTE) is None
    assert ps.parse_mapillary(mapillary_image(lat, lng, computed_geometry=None), ROUTE) is None


def test_mapillary_skips_road_and_paved_routes_without_a_request():
    class Boom:
        def get_json(self, *a, **k):
            raise AssertionError("no request expected")
    assert ps.mapillary_search(Boom(), "t", ROUTE, trail_type="road") == []
    assert ps.mapillary_search(Boom(), "t", ROUTE, surface="asphalt") == []


def test_mapillary_bbox_is_lng_lat_order_and_covers_the_route():
    boxes, seen = [], {}

    class Rec:
        def get_json(self, url, params=None, **kw):
            seen.update(params)
            boxes.append([float(v) for v in params["bbox"].split(",")])
            return {"data": []}
    ps.mapillary_search(Rec(), "t", ROUTE)
    x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)      # west, south
    x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)      # east, north
    assert x0 < -105.0 <= x1 and y0 < 39.0 and y1 > 39.0108
    assert all(b[0] < b[2] and b[1] < b[3] for b in boxes)
    assert seen["access_token"] == "t" and "thumb_1024_url" in seen["fields"]


def test_query_centres_short_and_long_routes():
    assert len(ps.query_centres(ROUTE)) == 1                          # 0.75 mi: one search, no crash
    lat, lng = ps.query_centres(ROUTE)[0]
    assert 39.004 < lat < 39.007 and abs(lng + 105.0) < 1e-6
    long_route = [[[-105.0, 39.0 + i * 0.0009] for i in range(60)]]   # about 3.7 mi
    assert 2 <= len(ps.query_centres(long_route)) <= ps.MAX_QUERY_CENTRES


def test_url_expiry():
    assert ps.url_expiry("https://x/a.jpg?oe=6A000000&sig=1") == 0x6A000000
    assert ps.url_expiry("https://x/a.jpg", None) is None


# ---- NPS and selection ------------------------------------------------------------------------

def test_nps_match_by_name_or_position_and_licence():
    lat, lng = at(50)
    catalog = [
        {"title": "Bear Lake Trail", "url": "https://nps.gov/x", "latitude": "39.5", "longitude": "-105.5",
         "images": [{"url": "https://nps.gov/a.jpg", "credit": "NPS / Jane Doe", "title": "Lake"}]},
        {"title": "Overlook", "url": "https://nps.gov/y", "latitude": str(lat), "longitude": str(lng),
         "images": [{"url": "https://nps.gov/b.jpg", "credit": "Someone Else", "title": "Not PD"},
                    {"url": "https://nps.gov/c.jpg", "credit": "NPS Photo", "title": "View"}]},
        {"title": "Far away", "latitude": "39.9", "longitude": "-105.9",
         "images": [{"url": "https://nps.gov/d.jpg", "credit": "NPS", "title": "x"}]},
    ]
    out = ps.nps_match(catalog, "Bear Lake Trail", ROUTE)
    assert sorted(o["url"] for o in out) == ["https://nps.gov/a.jpg", "https://nps.gov/c.jpg"]
    assert all(o["license"] == "Public domain" and o["source"] == "nps" for o in out)


def _c(url, src, d, lat=39.0, lng=-105.0):
    return {"url": url, "source": src, "distance_m": d, "lat": lat, "lng": lng}


def test_select_photos_order_dedupe_and_mapillary_thinning():
    cands = [_c("m1", "mapillary", 5), _c("w2", "wikimedia", 200), _c("w1", "wikimedia", 50),
             _c("w1", "wikimedia", 50), _c("n1", "nps", 100),
             _c("m2", "mapillary", 6, lat=39.00001),          # within 100 m of m1: thinned out
             _c("m3", "mapillary", 7, lat=39.01)]
    out = [c["url"] for c in rules.select_photos(cands)]
    assert out == ["w1", "n1", "w2", "m1", "m3"]
    assert len(rules.select_photos([_c(f"w{i}", "wikimedia", i) for i in range(20)])) == rules.MAX_PHOTOS



def _throwaway_db():
    import os
    import uuid
    from urllib.parse import urlparse
    pymongo = pytest.importorskip("pymongo")
    uri = os.environ.get("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
    if urlparse(uri).hostname not in ("127.0.0.1", "localhost"):
        pytest.skip("TEST_MONGO_URI is not local")
    client = pymongo.MongoClient(uri, serverSelectionTimeoutMS=1500)
    try:
        client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    return client, f"test_photos_{uuid.uuid4().hex[:8]}"


def test_batch_survives_an_unexpected_error_and_is_resumable(monkeypatch):
    from data_engineering.quality.polite_http import PoliteClient
    client, name = _throwaway_db()
    db = client[name]
    try:
        for tid in ("osm:a", "osm:b"):
            db.trails.insert_one({"trail_id": tid, "name": tid, "source": "OSM"})
            db.trail_routes.insert_one({"trail_id": tid, "paths": ROUTE})
        calls = []

        def fake_commons(c, paths):
            calls.append(1)
            if len(calls) == 1:
                raise ValueError("odd record")                   # first trail blows up
            return [_c("w1", "wikimedia", 40)]
        monkeypatch.setattr(ps, "commons_search", fake_commons)
        monkeypatch.setattr(ps, "_env", lambda n: None)          # no Mapillary / NPS keys
        http = PoliteClient(cache_dir="/nonexistent-cache")
        stats = ps.run_photos(db, http, None, sources=("wikimedia",))
        assert stats["errors"] == {"wikimedia": 1} and stats["searched"] == {"wikimedia": 1}
        assert db.trail_photos_v2.count_documents({"photos.0": {"$exists": True}}) == 1
        ps.run_photos(db, http, None, sources=("wikimedia",))    # rerun: finished trail is skipped
        assert len(calls) == 3                                   # only the failed trail was retried
    finally:
        client.drop_database(name)
        client.close()
