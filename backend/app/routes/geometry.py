"""
Trail geometry endpoint — fetches polyline data from COTREX ArcGIS API on demand.
Returns GeoJSON-style coordinates for rendering on the frontend map.
"""

import logging
from typing import List, Optional

import requests
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/geometry", tags=["geometry"])

COTREX_URL = (
    "https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services"
    "/CPW_Trails_08222024/FeatureServer"
)
LAYER_TRAILS = 2
LAYER_TRAILHEADS = 0


class TrailGeometry(BaseModel):
    name: str
    feature_id: Optional[int] = None
    coordinates: List[List[float]]  # [[lng, lat], ...]


class TrailheadPoint(BaseModel):
    name: str
    latitude: float
    longitude: float


class GeometryResponse(BaseModel):
    trails: List[TrailGeometry]
    trailheads: List[TrailheadPoint]


def _fetch_trail_geometry(trail_name: str) -> Optional[TrailGeometry]:
    """Fetch polyline geometry for a trail from COTREX."""
    try:
        params = {
            "where": f"name = '{trail_name.replace(chr(39), chr(39)+chr(39))}'",
            "outFields": "FID,name,feature_id",
            "returnGeometry": "true",
            "outSR": "4326",
            "f": "json",
            "resultRecordCount": 1,
        }
        resp = requests.get(
            f"{COTREX_URL}/{LAYER_TRAILS}/query",
            params=params,
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()
        features = data.get("features", [])
        if not features:
            return None

        feat = features[0]
        attrs = feat.get("attributes", {})
        geom = feat.get("geometry", {})
        paths = geom.get("paths", [])

        # Flatten all paths into one coordinate list
        coords = []
        for path in paths:
            coords.extend(path)

        if not coords:
            return None

        return TrailGeometry(
            name=attrs.get("name", trail_name),
            feature_id=attrs.get("feature_id"),
            coordinates=coords,
        )
    except Exception as e:
        logger.warning(f"Failed to fetch geometry for '{trail_name}': {e}")
        return None


def _fetch_trailheads_near(trail_name: str) -> List[TrailheadPoint]:
    """Fetch trailhead points matching a trail name from COTREX."""
    try:
        # Search trailheads with matching name
        search = trail_name.replace("Trail", "").replace("Loop", "").strip()
        params = {
            "where": f"name LIKE '%{search.replace(chr(39), chr(39)+chr(39))}%'",
            "outFields": "name,FID",
            "returnGeometry": "true",
            "outSR": "4326",
            "f": "json",
            "resultRecordCount": 5,
        }
        resp = requests.get(
            f"{COTREX_URL}/{LAYER_TRAILHEADS}/query",
            params=params,
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()

        points = []
        for feat in data.get("features", []):
            geom = feat.get("geometry", {})
            if geom and "x" in geom and "y" in geom:
                points.append(TrailheadPoint(
                    name=feat["attributes"].get("name", "Trailhead"),
                    longitude=geom["x"],
                    latitude=geom["y"],
                ))
        return points
    except Exception as e:
        logger.warning(f"Failed to fetch trailheads for '{trail_name}': {e}")
        return []


@router.get("", response_model=GeometryResponse)
async def get_trail_geometries(
    names: str = Query(..., description="Comma-separated trail names"),
):
    """
    Fetch trail polyline geometries and nearby trailhead points from COTREX.
    Example: /api/geometry?names=Royal Arch Trail,Bear Lake Loop
    """
    trail_names = [n.strip() for n in names.split(",") if n.strip()]
    if not trail_names:
        raise HTTPException(status_code=400, detail="No trail names provided")

    trails = []
    trailheads = []
    seen_trailheads = set()

    for name in trail_names[:5]:  # Limit to 5 trails per request
        geom = _fetch_trail_geometry(name)
        if geom:
            trails.append(geom)

        for th in _fetch_trailheads_near(name):
            key = (th.latitude, th.longitude)
            if key not in seen_trailheads:
                seen_trailheads.add(key)
                trailheads.append(th)

    return GeometryResponse(trails=trails, trailheads=trailheads)
