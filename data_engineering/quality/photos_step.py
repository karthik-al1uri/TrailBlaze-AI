"""Step `photos`: one-time cached photo batch into trail_photos_v2.

Sources (free, polite, cached on disk): Wikimedia Commons geosearch (no key), Mapillary Graph API
(read-only, MAPILLARY_TOKEN from the environment / repo .env, never logged), NPS API (NPS_API_KEY).
Only reusable licences are kept (CC0, CC BY, CC BY-SA, public domain). Each source is searched
at most once per trail (searched.<source> is stored), so reruns and --limit runs are resumable.
"""

import logging
import os
import re
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional

from dotenv import dotenv_values

from data_engineering.quality import geo, photo_rules as rules
from data_engineering.quality.polite_http import HttpError, PoliteClient, RateLimited
from data_engineering.quality.store import PHOTOS, ROUTES, METRICS, now

logger = logging.getLogger(__name__)

COMMONS = "https://commons.wikimedia.org/w/api.php"
MAPILLARY = "https://graph.mapillary.com/images"
NPS_API = "https://developer.nps.gov/api/v1"
MAX_QUERY_CENTRES = 5
CENTRE_SPACING_MI = 1.5


def _env(name: str) -> Optional[str]:
    """Value of an env var, else the repo .env (never printed or logged)."""
    v = os.environ.get(name)
    if v:
        return v
    env = Path(__file__).resolve().parents[2] / ".env"
    if env.exists():
        return dotenv_values(env).get(name) or None
    return None


def route_distance_m(paths: List[List[List[float]]], lat: float, lng: float) -> float:
    pt = [lng, lat]
    return min(geo.point_to_path_mi(pt, p) for p in paths) * geo.MI_TO_M


def query_centres(paths, spacing_mi: float = CENTRE_SPACING_MI, max_n: int = MAX_QUERY_CENTRES):
    """Points along the route (spaced about `spacing_mi`, at most max_n) to search around."""
    total = geo.paths_length_mi(paths)
    n = max(1, min(max_n, int(total / spacing_mi) + 1))
    if n == 1:  # short route: one search around its middle (resample needs at least 2 points)
        samples = geo.resample(paths, step_m=50.0, min_points=3, max_points=3)
        mid = samples[len(samples) // 2]
        return [(mid["lat"], mid["lng"])]
    samples = geo.resample(paths, step_m=max(total * geo.MI_TO_M / n, 50.0), min_points=n, max_points=n)
    return [(s["lat"], s["lng"]) for s in samples][:n]


# ---------------------------------------------------------------- Wikimedia

def commons_search(client: PoliteClient, paths) -> List[Dict]:
    """Photos from Commons within MAX_DISTANCE_M of the route, licence- and relevance-filtered."""
    hits: Dict[str, Dict] = {}
    radius = int(min(10000, rules.MAX_DISTANCE_M + (CENTRE_SPACING_MI * geo.MI_TO_M) / 2))
    for lat, lng in query_centres(paths):
        data = client.get_json(COMMONS, params={
            "action": "query", "list": "geosearch", "gscoord": f"{lat:.5f}|{lng:.5f}",
            "gsradius": radius, "gslimit": 50, "gsnamespace": 6, "format": "json", "formatversion": 2})
        for g in (data.get("query") or {}).get("geosearch", []):
            hits.setdefault(g["title"], g)
    near = {}
    for title, g in hits.items():
        d = route_distance_m(paths, g["lat"], g["lon"])
        if d <= rules.MAX_DISTANCE_M:
            near[title] = (g, d)
    out: List[Dict] = []
    titles = sorted(near, key=lambda t: near[t][1])[:50]
    if not titles:
        return out
    data = client.get_json(COMMONS, params={
        "action": "query", "titles": "|".join(titles), "prop": "imageinfo|categories",
        "iiprop": "url|size|mime|extmetadata", "iiurlwidth": 1280, "cllimit": "max", "clshow": "!hidden",
        "format": "json", "formatversion": 2})
    for page in (data.get("query") or {}).get("pages", []):
        info = parse_commons_page(page)
        if not info:
            continue
        g, d = near.get(page.get("title"), (None, None))
        if g is None:
            continue
        lic = rules.normalize_license(info["license_short"])
        if not lic or not rules.is_relevant_commons(info, d):
            continue
        out.append({
            "url": info["url"], "thumb_url": info["thumb_url"], "width": info["width"],
            "height": info["height"], "title": info["title"], "credit": info["credit"] or "Wikimedia Commons",
            **lic, "source": "wikimedia", "source_page_url": info["page_url"],
            "distance_m": round(d), "lat": g["lat"], "lng": g["lon"]})
    return out


def parse_commons_page(page: Dict) -> Optional[Dict]:
    ii = (page.get("imageinfo") or [None])[0]
    if not ii:
        return None
    meta = ii.get("extmetadata") or {}

    def val(k):
        return (meta.get(k) or {}).get("value")

    url = ii.get("thumburl") or ii.get("url")
    thumb = re.sub(r"/\d+px-", "/500px-", url) if "/thumb/" in (url or "") else url
    title = re.sub(r"^File:|\.[A-Za-z0-9]+$", "", page.get("title") or "")
    return {
        "title": rules.strip_html(val("ObjectName")) or title,
        "url": url, "thumb_url": thumb, "width": ii.get("width"), "height": ii.get("height"),
        "mime": ii.get("mime"), "page_url": ii.get("descriptionurl"),
        "license_short": val("LicenseShortName"), "restrictions": val("Restrictions"),
        "credit": rules.strip_html(val("Artist")) or None,
        "description": val("ImageDescription"),
        "categories": [re.sub(r"^Category:", "", c.get("title", "")) for c in page.get("categories", [])],
    }


# ---------------------------------------------------------------- Mapillary

def mapillary_search(client: PoliteClient, token: str, paths, trail_type: Optional[str] = None,
                     surface: Optional[str] = None) -> List[Dict]:
    """Street-level images on the trail line (within 50 m of the route), skipping road-type routes."""
    if (trail_type or "").lower() in ("road", "highway") or (surface or "").lower() in ("paved", "asphalt"):
        return []
    lats = [p[1] for path in paths for p in path]
    lngs = [p[0] for path in paths for p in path]
    pad = 0.0005
    box = (min(lngs) - pad, min(lats) - pad, max(lngs) + pad, max(lats) + pad)
    out: List[Dict] = []
    for b in _tiles(box):
        data = client.get_json(MAPILLARY, params={
            "access_token": token, "bbox": ",".join(f"{v:.5f}" for v in b), "limit": 200,
            "fields": "id,thumb_1024_url,thumb_256_url,computed_geometry,is_pano,width,height,creator"})
        for im in data.get("data", []):
            c = parse_mapillary(im, paths)
            if c:
                out.append(c)
    return out


def _tiles(box, max_side: float = 0.01):
    """Split a bbox into tiles no larger than max_side degrees (Mapillary limits bbox area)."""
    x0, y0, x1, y1 = box
    xs = int((x1 - x0) / max_side) + 1
    ys = int((y1 - y0) / max_side) + 1
    xs, ys = min(xs, 4), min(ys, 4)
    for i in range(xs):
        for j in range(ys):
            yield (x0 + (x1 - x0) * i / xs, y0 + (y1 - y0) * j / ys,
                   x0 + (x1 - x0) * (i + 1) / xs, y0 + (y1 - y0) * (j + 1) / ys)


def parse_mapillary(im: Dict, paths) -> Optional[Dict]:
    geom = (im.get("computed_geometry") or {}).get("coordinates")
    url = im.get("thumb_1024_url")
    if not geom or not url or im.get("is_pano"):
        return None
    d = route_distance_m(paths, geom[1], geom[0])
    if d > rules.MAPILLARY_MAX_DISTANCE_M:
        return None
    creator = (im.get("creator") or {}).get("username")
    expires = url_expiry(url, im.get("thumb_256_url"))
    return {
        "url": url, "thumb_url": im.get("thumb_256_url") or url, "width": im.get("width") or 1024,
        "height": im.get("height") or 768, "title": "Street-level photo",
        "credit": creator or "Mapillary contributor", "license": "CC BY-SA 4.0",
        "license_url": "https://creativecommons.org/licenses/by-sa/4.0/", "source": "mapillary",
        "source_page_url": f"https://www.mapillary.com/app/?pKey={im['id']}",
        "distance_m": round(d), "lat": geom[1], "lng": geom[0],
        **({"expires_at": expires} if expires else {})}


def url_expiry(*urls) -> Optional[int]:
    """Earliest unix time at which signed CDN urls stop working (`oe=<hex>` parameter), or None.

    Mapillary thumb urls are signed and expire about three weeks after they are fetched; the photos
    endpoint stops serving an image once this time has passed, so the UI never shows a broken image.
    """
    times = []
    for u in urls:
        m = re.search(r"[?&]oe=([0-9A-Fa-f]{6,10})(?:&|$)", u or "")
        if m:
            times.append(int(m.group(1), 16))
    return min(times) if times else None


# ---------------------------------------------------------------- NPS

def nps_catalog(client: PoliteClient, key: str, park: str = "romo") -> List[Dict]:
    """Places and things to do of one park with images (two cached calls)."""
    items = []
    for kind in ("places", "thingstodo"):
        data = client.get_json(f"{NPS_API}/{kind}", params={"parkCode": park, "limit": 500, "api_key": key})
        for it in data.get("data", []):
            if it.get("images"):
                items.append(it)
    return items


def nps_match(catalog: List[Dict], name: str, paths) -> List[Dict]:
    """Images of catalog items whose title matches the trail name or that sit within 300 m of the route."""
    def norm(s):
        return re.sub(r"[^a-z0-9 ]", "", (s or "").lower().replace("trail", "")).strip()
    want = norm(name)
    out = []
    for it in catalog:
        title = norm(it.get("title"))
        d = None
        try:
            if it.get("latitude") and it.get("longitude"):
                d = route_distance_m(paths, float(it["latitude"]), float(it["longitude"]))
        except (TypeError, ValueError):
            d = None
        by_name = bool(want) and (want == title or (len(want) > 6 and want in title))
        if not by_name and not (d is not None and d <= rules.MAX_DISTANCE_M):
            continue
        for im in it["images"][:3]:
            lic = rules.nps_license(im.get("credit"))
            if not lic or not im.get("url"):
                continue
            out.append({
                "url": im["url"], "thumb_url": im["url"], "width": im.get("width") or 0,
                "height": im.get("height") or 0, "title": im.get("title") or it.get("title"),
                "credit": im.get("credit"), **lic, "source": "nps",
                "source_page_url": it.get("url") or "", "distance_m": round(d) if d is not None else 0,
                "lat": float(it["latitude"]) if it.get("latitude") else None,
                "lng": float(it["longitude"]) if it.get("longitude") else None})
    return out


# ---------------------------------------------------------------- orchestration

def pick_trails(db, n: Optional[int]) -> List[str]:
    """Trail ids to process: all, or n of them (priority trails first, then an even spread by id)."""
    from data_engineering.quality.store import priority_ids
    have = {r["trail_id"] for r in db[ROUTES].find({}, {"trail_id": 1})}
    if n is None:
        return sorted(have)
    out = [t for t in priority_ids(db) if t in have]
    rest = sorted(have - set(out))
    room = max(0, n - len(out))
    step = max(1, len(rest) // max(1, room))
    return out + rest[::step][:room]


def run_photos(db, client: PoliteClient, n: Optional[int] = None, sources=("wikimedia", "mapillary", "nps")) -> Dict:
    token = _env("MAPILLARY_TOKEN")
    nps_key = _env("NPS_API_KEY")
    ids = pick_trails(db, n)
    trails = {t["trail_id"]: t for t in db.trails.find({"trail_id": {"$in": ids}},
                                                       {"_id": 0, "trail_id": 1, "name": 1, "source": 1,
                                                        "trail_type": 1, "surface": 1})}
    routes = {r["trail_id"]: r["paths"] for r in db[ROUTES].find({"trail_id": {"$in": ids}},
                                                                 {"_id": 0, "trail_id": 1, "paths": 1})}
    existing = {d["trail_id"]: d for d in db[PHOTOS].find({"trail_id": {"$in": ids}}, {"_id": 0})}
    stats: Dict = {"trails": len(ids), "searched": Counter(), "found": Counter(), "errors": Counter(),
                   "stopped": {}}
    lock = threading.Lock()
    catalog_cache: Dict = {}

    def one_source(src: str):
        c = PoliteClient(min_interval=client.min_interval)
        c.session.headers.update(client.session.headers)
        try:
            for tid in ids:
                paths, t = routes.get(tid), trails.get(tid)
                if not paths or not t:
                    continue
                if src in (existing.get(tid, {}).get("searched") or {}):
                    continue
                try:
                    if src == "wikimedia":
                        cands = commons_search(c, paths)
                    elif src == "mapillary":
                        if not token:
                            return
                        cands = mapillary_search(c, token, paths, t.get("trail_type"), t.get("surface"))
                    else:
                        if not nps_key or (t.get("source") or "").upper() != "NPS":
                            continue
                        if "romo" not in catalog_cache:
                            catalog_cache["romo"] = nps_catalog(c, nps_key)
                        cands = nps_match(catalog_cache["romo"], t["name"], paths)
                except RateLimited as exc:
                    stats["stopped"][src] = str(exc)
                    return
                except HttpError as exc:
                    stats["errors"][src] += 1
                    logger.warning("%s %s: %s", src, tid, exc)
                    continue
                except Exception as exc:  # one odd trail must not end a multi-hour batch
                    stats["errors"][src] += 1
                    logger.warning("%s %s: unexpected %s", src, tid, type(exc).__name__)
                    continue
                with lock:
                    stats["searched"][src] += 1
                    stats["found"][src] += bool(cands)
                db[PHOTOS].update_one({"trail_id": tid}, {
                    "$set": {f"by_source.{src}": cands, f"searched.{src}": now()},
                    "$setOnInsert": {"trail_id": tid}}, upsert=True)
        finally:
            with lock:
                for k, v in c.calls.items():
                    client.calls[k] += v
                for k, v in c.cache_hits.items():
                    client.cache_hits[k] += v
                for k, v in c.rate_limited.items():
                    client.rate_limited[k] += v

    with ThreadPoolExecutor(max_workers=3) as ex:
        list(ex.map(one_source, [s for s in ("wikimedia", "mapillary", "nps") if s in sources]))
    finalize_photos(db, ids)
    stats["searched"], stats["found"], stats["errors"] = dict(stats["searched"]), dict(stats["found"]), dict(stats["errors"])
    logger.info("photos: %s", stats)
    return stats


def finalize_photos(db, ids: Optional[List[str]] = None) -> None:
    """Merge each trail's per-source candidates into the ranked `photos` list."""
    q = {"trail_id": {"$in": ids}} if ids else {}
    for d in db[PHOTOS].find(q, {"_id": 0, "trail_id": 1, "by_source": 1}):
        cands = [c for v in (d.get("by_source") or {}).values() for c in v]
        db[PHOTOS].update_one({"trail_id": d["trail_id"]},
                              {"$set": {"photos": rules.select_photos(cands), "updated_at": now()}})
