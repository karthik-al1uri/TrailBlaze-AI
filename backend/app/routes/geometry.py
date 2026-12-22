"""
Trail geometry endpoints: route paths, trailheads, elevation profile, GPX.

Trails are addressed by stable `trail_id` (`ids=` / `id=`); the legacy `names=`
parameter still works and is resolved to a trail_id first. Geometry is stored
per trail_id in MongoDB and fetched on demand from the trail's own source
(see backend/app/services/geometry_cache.py).

Status codes: 404 when no route exists, 502 when the trail's source could not
be reached (nothing is cached then, so a retry can work).
"""

import logging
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


class TrailGeometry(BaseModel):
    trail_id: str
    name: str
    source: Optional[str] = None
    paths: List[List[List[float]]]  # one [[lng, lat], ...] per segment
    coordinates: List[List[float]]  # all paths flattened, for old clients
    elevation_profile: List[ElevationPoint] = []


class TrailheadPoint(BaseModel):
    name: str
    latitude: float
    longitude: float


class GeometryResponse(BaseModel):
    trails: List[TrailGeometry]
    trailheads: List[TrailheadPoint]


def _raise_unexpected(results) -> None:
    """Re-raise anything other than an upstream failure (e.g. a database error)."""
    for r in results:
        if isinstance(r, BaseException) and not isinstance(r, GeometryUnavailable):
            raise r


async def _resolve_refs(refs: List[str]) -> List[dict]:
    """Trail docs for ids or legacy names; unresolvable refs are skipped."""
    db = get_db()
    trails, seen = [], set()
    for ref in refs:
        t = await resolve_trail(db, ref, {"_id": 0, "trail_id": 1, "name": 1,
                                          "source": 1, "manager": 1})
        if t and t.get("trail_id") and t["trail_id"] not in seen:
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
    return {
        "gpx": _gpx_xml(geom["name"], paths),
        "stats": {
            "distance_mi": round(total_length_mi(paths), 2),
            **elevation_stats(profile),
            "waypoint_count": sum(len(p) for p in paths),
        },
        "elevation_profile": profile,
    }


@router.get("", response_model=GeometryResponse)
async def get_trail_geometries(
    ids: Optional[str] = Query(None, description="Comma-separated trail ids"),
    names: Optional[str] = Query(None, description="Legacy: comma-separated trail names"),
):
    """
    Trail paths and nearby trailheads for up to 5 trails.
    Example: /api/geometry?ids=cotrex:28996873,usfs:n-greyrock
    (legacy: /api/geometry?names=Royal Arch Trail,Bear Lake Loop)

    Trails without a route are left out. Returns 502 only when no route could
    be returned because a source was unreachable.
    """
    raw = ids if ids is not None else names
    refs = [n.strip() for n in (raw or "").split(",") if n.strip()][:MAX_NAMES]
    if not refs:
        raise HTTPException(status_code=400, detail="No trail ids or names provided")

    trail_docs = await _resolve_refs(refs)
    results = await get_many(get_db(), trail_docs)
    _raise_unexpected(results)

    trails, trailheads, seen = [], [], set()
    failed = 0
    for t, r in zip(trail_docs, results):
        if isinstance(r, GeometryUnavailable):
            logger.warning("Geometry unavailable for %r: %s", t["trail_id"], r)
            failed += 1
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
    return GeometryResponse(trails=trails, trailheads=trailheads)
