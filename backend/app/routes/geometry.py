"""
Trail geometry endpoints: route paths, trailheads, elevation profile, GPX.

Trails are addressed by stable `trail_id` (`ids=` / `id=`); the legacy `names=`
parameter still works and is resolved to a trail_id first. Geometry is stored
per trail_id in MongoDB and fetched on demand from the trail's own source
(see backend/app/services/geometry_cache.py).

Status codes: 404 when no route exists, 502 when the trail's source could not
be reached (nothing is cached then, so a retry can work).
"""

import heapq
import logging
import math
from typing import List, Optional
from xml.sax.saxutils import escape

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel

from backend.app.database import get_db
from backend.app.services.geometry_cache import (
    GeometryUnavailable,
    elevation_stats,
    get_many,
    total_length_mi,
)
from backend.app.services.trail_lookup import resolve_trail

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/geometry", tags=["geometry"])

MAX_NAMES = 5


class ElevationPoint(BaseModel):
    distance_mi: float
    elev_ft: float
    lat: Optional[float] = None  # present on batch profiles (the elevation scrub dot)
    lng: Optional[float] = None


class LatLng(BaseModel):
    lat: float
    lng: float


class TrailGeometry(BaseModel):
    trail_id: str
    name: str
    source: Optional[str] = None
    paths: List[List[List[float]]]  # one [[lng, lat], ...] per segment
    coordinates: List[List[float]]  # all paths flattened, for old clients
    elevation_profile: List[ElevationPoint] = []
    # Stage 4.5a (contract section 2); all optional, absent without batch data
    start: Optional[LatLng] = None
    end: Optional[LatLng] = None
    length_mi: Optional[float] = None
    fragments_dropped: int = 0
    low_confidence: bool = False
    low_confidence_reasons: List[str] = []
    hidden_fields: List[str] = []
    exclude_from_map: bool = False
    elevation_gain_ft: Optional[float] = None


class TrailheadPoint(BaseModel):
    name: str
    latitude: float
    longitude: float


class GeometryResponse(BaseModel):
    trails: List[TrailGeometry]
    trailheads: List[TrailheadPoint]
    # Which of the requested refs (as sent) this response answers: trails returned above, plus refs
    # with no route on file or that match no trail. A ref whose source was unreachable is in neither
    # list, so a client can retry it. `skipped` = refs beyond MAX_NAMES that were not looked at.
    processed: List[str] = []
    skipped: List[str] = []


def _raise_unexpected(results) -> None:
    """Re-raise anything other than an upstream failure (e.g. a database error)."""
    for r in results:
        if isinstance(r, BaseException) and not isinstance(r, GeometryUnavailable):
            raise r


async def _resolve_pairs(refs: List[str]) -> List[tuple]:
    """(ref, trail doc or None) for each ref; a ref that matches no trail gets None."""
    db = get_db()
    out = []
    for ref in refs:
        t = await resolve_trail(db, ref, {"_id": 0, "trail_id": 1, "name": 1,
                                          "source": 1, "manager": 1})
        out.append((ref, t if t and t.get("trail_id") else None))
    return out


async def _resolve_refs(refs: List[str]) -> List[dict]:
    """Trail docs for ids or legacy names; unresolvable refs are skipped."""
    trails, seen = [], set()
    for _, t in await _resolve_pairs(refs):
        if t and t["trail_id"] not in seen:
            seen.add(t["trail_id"])
            trails.append(t)
    return trails


async def _one(ref: Optional[str], names: Optional[str]) -> dict:
    """Geometry for one trail (id or legacy name), or raise 400 / 404 / 502."""
    value = (ref or names or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail="No trail id or name provided")
    trails = await _resolve_refs([value])
    if not trails:
        raise HTTPException(status_code=404, detail="Trail geometry not found")
    (result,) = await get_many(get_db(), trails)
    _raise_unexpected([result])
    if isinstance(result, GeometryUnavailable):
        logger.warning("Geometry unavailable for %r: %s", value, result)
        raise HTTPException(status_code=502, detail="Route service unavailable, try again")
    if not result or not result["paths"]:
        raise HTTPException(status_code=404, detail="Trail geometry not found")
    return result


def _gpx_xml(trail_name: str, paths: List[List[List[float]]]) -> str:
    segs = "\n".join(
        "    <trkseg>\n"
        + "\n".join(f'      <trkpt lat="{c[1]:.6f}" lon="{c[0]:.6f}"></trkpt>' for c in path)
        + "\n    </trkseg>"
        for path in paths
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="TrailBlaze AI"
     xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>{escape(trail_name)}</name>
{segs}
  </trk>
</gpx>"""


@router.get("/gpx")
async def get_gpx_export(
    id: Optional[str] = Query(None, description="Trail id for GPX export"),
    names: Optional[str] = Query(None, description="Legacy: trail name"),
):
    """Export trail geometry as a GPX file (one track segment per path)."""
    geom = await _one(id, names)
    safe_name = geom["name"].replace(" ", "_").replace("/", "-").replace('"', "")
    return Response(
        content=_gpx_xml(geom["name"], geom["paths"]),
        media_type="application/gpx+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.gpx"'},
    )


@router.get("/gpx-data")
async def get_gpx_data(
    id: Optional[str] = Query(None, description="Trail id for GPX data"),
    names: Optional[str] = Query(None, description="Legacy: trail name"),
):
    """GPX XML plus distance and elevation stats, for the View Route modal."""
    geom = await _one(id, names)
    paths = geom["paths"]
    profile = geom["elevation_profile"]
    hidden = geom.get("hidden_fields") or []  # low-confidence trails: no length or elevation numbers
    stats = {} if "length" in hidden else {"distance_mi": round(total_length_mi(paths), 2)}
    if "elevation" not in hidden:
        stats.update(elevation_stats(profile))
        if geom.get("elevation_gain_ft") is not None:
            stats["elevation_gain_ft"] = geom["elevation_gain_ft"]
    stats["waypoint_count"] = sum(len(p) for p in paths)
    return {
        "gpx": _gpx_xml(geom["name"], paths),
        "stats": stats,
        "elevation_profile": [] if "elevation" in hidden else profile,
    }


MAX_PREVIEW_IDS = 12
PREVIEW_POINTS = 80
PREVIEW_SEGMENTS = 6


class TrailPreview(BaseModel):
    trail_id: str
    paths: List[List[List[float]]]  # simplified [[lng, lat], ...] per segment, at most 80 points in all


class PreviewsResponse(BaseModel):
    previews: List[TrailPreview]


def _perp_dist(p, a, b) -> float:
    """Distance from p to the line a-b, in degrees (good enough to rank points by importance)."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    if dx == 0 and dy == 0:
        return math.hypot(p[0] - a[0], p[1] - a[1])
    t = max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    return math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))


def simplify_path(path: List[List[float]], max_points: int) -> List[List[float]]:
    """Keep the `max_points` most significant points of a polyline (Douglas-Peucker order), ends included."""
    n = len(path)
    if n <= max_points:
        return [[c[0], c[1]] for c in path]
    max_points = max(2, max_points)
    keep = {0, n - 1}
    heap: list = []

    def push(i: int, j: int) -> None:
        if j - i < 2:
            return
        far, far_d = -1, -1.0
        for k in range(i + 1, j):
            d = _perp_dist(path[k], path[i], path[j])
            if d > far_d:
                far, far_d = k, d
        heapq.heappush(heap, (-far_d, i, j, far))

    push(0, n - 1)
    while heap and len(keep) < max_points:
        _, i, j, k = heapq.heappop(heap)
        keep.add(k)
        push(i, k)
        push(k, j)
    return [[path[i][0], path[i][1]] for i in sorted(keep)]


def simplify_paths(paths: List[List[List[float]]], budget: int = PREVIEW_POINTS) -> List[List[List[float]]]:
    """Up to PREVIEW_SEGMENTS longest segments, thinned to `budget` points in all (shared by length)."""
    segs = [p for p in paths if len(p) >= 2]
    segs.sort(key=len, reverse=True)
    segs = segs[:PREVIEW_SEGMENTS]
    if not segs:
        return []
    total = sum(len(p) for p in segs)
    if total <= budget:
        return [simplify_path(p, len(p)) for p in segs]
    out = [simplify_path(p, max(2, int(budget * len(p) / total))) for p in segs]
    # Two points per segment can overshoot the budget; drop the smallest segments until it fits.
    while sum(len(p) for p in out) > budget and len(out) > 1:
        out.pop()
    return out


@router.get("/previews", response_model=PreviewsResponse)
async def get_previews(ids: Optional[str] = Query(None, description="Comma-separated trail ids (max 12)")):
    """
    Small route outlines for several trails in one request (Explore's Featured row and pin cards).

    Reads only the stored `trail_geometry` documents: nothing is fetched from a trail's
    source, so this is always fast. Trails with no stored route are left out.
    Example: /api/geometry/previews?ids=cotrex:28996873,usfs:n-greyrock
    """
    refs = list(dict.fromkeys(i.strip() for i in (ids or "").split(",") if i.strip()))
    if not refs:
        raise HTTPException(status_code=400, detail="No trail ids provided")
    if len(refs) > MAX_PREVIEW_IDS:
        raise HTTPException(status_code=400, detail=f"At most {MAX_PREVIEW_IDS} trail ids")
    docs = await get_db().trail_geometry.find(
        {"trail_id": {"$in": refs}, "found": {"$ne": False}},
        {"_id": 0, "trail_id": 1, "paths": 1},
    ).to_list(length=len(refs))
    by_id = {d["trail_id"]: d for d in docs}
    cleaned = await get_db().trail_routes.find(  # stitched routes from the quality batch, when present
        {"trail_id": {"$in": refs}}, {"_id": 0, "trail_id": 1, "paths": 1}).to_list(length=len(refs))
    for c in cleaned:
        if c["trail_id"] in by_id and c.get("paths"):
            by_id[c["trail_id"]]["paths"] = c["paths"]
    previews = []
    for ref in refs:  # keep the order asked for
        doc = by_id.get(ref)
        paths = simplify_paths(doc.get("paths") or []) if doc else []
        if paths:
            previews.append(TrailPreview(trail_id=ref, paths=paths))
    return PreviewsResponse(previews=previews)


@router.get("", response_model=GeometryResponse)
async def get_trail_geometries(
    ids: Optional[str] = Query(None, description="Comma-separated trail ids"),
    names: Optional[str] = Query(None, description="Legacy: comma-separated trail names"),
):
    """
    Trail paths and nearby trailheads for up to 5 trails (MAX_NAMES).
    Refs past the fifth are not looked at; they are listed in `skipped`, and `processed` lists the
    refs that were answered (found, no route, or no such trail) so a client can tell "no route"
    from "not asked" or "source down".
    Example: /api/geometry?ids=cotrex:28996873,usfs:n-greyrock
    (legacy: /api/geometry?names=Royal Arch Trail,Bear Lake Loop)

    Trails without a route are left out. Returns 502 only when no route could
    be returned because a source was unreachable.
    """
    raw = ids if ids is not None else names
    all_refs = list(dict.fromkeys(n.strip() for n in (raw or "").split(",") if n.strip()))
    if not all_refs:
        raise HTTPException(status_code=400, detail="No trail ids or names provided")
    refs, skipped = all_refs[:MAX_NAMES], all_refs[MAX_NAMES:]

    pairs = await _resolve_pairs(refs)
    trail_docs, seen_ids = [], set()
    for _, t in pairs:
        if t and t["trail_id"] not in seen_ids:
            seen_ids.add(t["trail_id"])
            trail_docs.append(t)
    results = await get_many(get_db(), trail_docs)
    _raise_unexpected(results)

    trails, trailheads, seen = [], [], set()
    failed = 0
    failed_ids = set()
    for t, r in zip(trail_docs, results):
        if isinstance(r, GeometryUnavailable):
            logger.warning("Geometry unavailable for %r: %s", t["trail_id"], r)
            failed += 1
            failed_ids.add(t["trail_id"])
            continue
        if not r or not r["paths"]:
            continue
        trails.append(TrailGeometry(**{k: v for k, v in r.items() if k != "trailheads"}))
        for th in r["trailheads"]:
            key = (th["latitude"], th["longitude"])
            if key not in seen:
                seen.add(key)
                trailheads.append(TrailheadPoint(**th))

    if failed and not trails:
        raise HTTPException(status_code=502, detail="Route service unavailable, try again")
    processed = [ref for ref, t in pairs if not (t and t["trail_id"] in failed_ids)]
    return GeometryResponse(trails=trails, trailheads=trailheads, processed=processed, skipped=skipped)
