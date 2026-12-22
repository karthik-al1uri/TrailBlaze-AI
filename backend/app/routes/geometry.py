"""
Trail geometry endpoints: route polyline, trailheads, elevation profile, GPX.

Geometry comes from COTREX and elevation from Open-Meteo, cached per trail
name in MongoDB (see backend/app/services/geometry_cache.py).

Status codes: 404 when no route exists for the name, 502 when the route
service could not be reached (nothing is cached then, so a retry can work).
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
    haversine_mi,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/geometry", tags=["geometry"])

MAX_NAMES = 5


class ElevationPoint(BaseModel):
    distance_mi: float
    elev_ft: float


class TrailGeometry(BaseModel):
    name: str
    feature_id: Optional[int] = None
    coordinates: List[List[float]]  # [[lng, lat], ...]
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


async def _one(name: str) -> dict:
    """Geometry for one name, or raise 404 / 502."""
    trail_name = name.strip()
    if not trail_name:
        raise HTTPException(status_code=400, detail="No trail name provided")
    (result,) = await get_many(get_db(), [trail_name])
    _raise_unexpected([result])
    if isinstance(result, GeometryUnavailable):
        logger.warning("Geometry unavailable for %r: %s", trail_name, result)
        raise HTTPException(status_code=502, detail="Route service unavailable, try again")
    if not result or not result["coordinates"]:
        raise HTTPException(status_code=404, detail="Trail geometry not found")
    return result


def _gpx_xml(trail_name: str, coordinates: List[List[float]]) -> str:
    trkpts = "\n".join(
        f'      <trkpt lat="{c[1]:.6f}" lon="{c[0]:.6f}"></trkpt>' for c in coordinates
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="TrailBlaze AI"
     xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>{escape(trail_name)}</name>
    <trkseg>
{trkpts}
    </trkseg>
  </trk>
</gpx>"""


@router.get("/gpx")
async def get_gpx_export(
    names: str = Query(..., description="Trail name for GPX export"),
):
    """Export trail geometry as a GPX file for download."""
    geom = await _one(names)
    trail_name = names.strip()
    safe_name = trail_name.replace(" ", "_").replace("/", "-").replace('"', "")
    return Response(
        content=_gpx_xml(trail_name, geom["coordinates"]),
        media_type="application/gpx+xml",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.gpx"'},
    )


@router.get("/gpx-data")
async def get_gpx_data(
    names: str = Query(..., description="Trail name for GPX data"),
):
    """GPX XML plus distance and elevation stats, for the View Route modal."""
    geom = await _one(names)
    coords = geom["coordinates"]
    profile = geom["elevation_profile"]

    total_distance = sum(
        haversine_mi(a[1], a[0], b[1], b[0]) for a, b in zip(coords, coords[1:])
    )
    return {
        "gpx": _gpx_xml(names.strip(), coords),
        "stats": {
            "distance_mi": round(total_distance, 2),
            **elevation_stats(profile),
            "waypoint_count": len(coords),
        },
        "elevation_profile": profile,
    }


@router.get("", response_model=GeometryResponse)
async def get_trail_geometries(
    names: str = Query(..., description="Comma-separated trail names"),
):
    """
    Trail polylines and nearby trailheads for up to 5 trail names.
    Example: /api/geometry?names=Royal Arch Trail,Bear Lake Loop

    Names without a route are left out. Returns 502 only when no route could
    be returned because the route service was unreachable.
    """
    trail_names = [n.strip() for n in names.split(",") if n.strip()][:MAX_NAMES]
    if not trail_names:
        raise HTTPException(status_code=400, detail="No trail names provided")

    results = await get_many(get_db(), trail_names)
    _raise_unexpected(results)

    trails, trailheads, seen = [], [], set()
    failed = 0
    for name, r in zip(trail_names, results):
        if isinstance(r, GeometryUnavailable):
            logger.warning("Geometry unavailable for %r: %s", name, r)
            failed += 1
            continue
        if not r:
            continue
        trails.append(TrailGeometry(**r))
        for th in r["trailheads"]:
            key = (th["latitude"], th["longitude"])
            if key not in seen:
                seen.add(key)
                trailheads.append(TrailheadPoint(**th))

    if failed and not trails:
        raise HTTPException(status_code=502, detail="Route service unavailable, try again")
    return GeometryResponse(trails=trails, trailheads=trailheads)
