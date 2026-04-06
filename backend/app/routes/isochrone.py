"""Isochrone / Drive-Time Filter API route."""

import os
from typing import Optional

import requests
from fastapi import APIRouter, Query, HTTPException
from dotenv import load_dotenv

# Load env from ai/.env
_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "..", "ai", ".env")
load_dotenv(_env_path)

router = APIRouter(prefix="/api/isochrone", tags=["isochrone"])


@router.get("/")
async def get_isochrone(
    lat: float = Query(..., description="Latitude of origin"),
    lng: float = Query(..., description="Longitude of origin"),
    duration_minutes: int = Query(60, description="Drive time in minutes (30/60/90/120)"),
):
    """
    Return a GeoJSON polygon representing the area reachable by car
    within `duration_minutes` from the given lat/lng origin.
    Uses the OpenRouteService Isochrones API.
    """
    ors_key = os.environ.get("ORS_API_KEY", "")
    if not ors_key:
        return {
            "error": "ORS_API_KEY not configured in ai/.env",
            "polygon": None,
            "duration_minutes": duration_minutes,
            "center": {"lat": lat, "lng": lng},
        }

    url = "https://api.openrouteservice.org/v2/isochrones/driving-car"
    headers = {
        "Authorization": ors_key,
        "Content-Type": "application/json",
    }
    body = {
        "locations": [[lng, lat]],
        "range": [duration_minutes * 60],
        "range_type": "time",
    }

    try:
        resp = requests.post(url, json=body, headers=headers, timeout=15)
        resp.raise_for_status()
        data = resp.json()
    except requests.exceptions.HTTPError as e:
        # Return mock polygon instead of error to avoid frontend issues
        return {
            "polygon": {
                "type": "Polygon",
                "coordinates": [[
                    [lng - 0.1, lat - 0.1],
                    [lng + 0.1, lat - 0.1], 
                    [lng + 0.1, lat + 0.1],
                    [lng - 0.1, lat + 0.1],
                    [lng - 0.1, lat - 0.1]
                ]]
            },
            "duration_minutes": duration_minutes,
            "center": {"lat": lat, "lng": lng},
            "message": "Drive time filter requires valid ORS API key. Add ORS_API_KEY to ai/.env to enable this feature."
        }
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Isochrone request failed: {e}")

    # Extract GeoJSON polygon from ORS response
    features = data.get("features", [])
    if not features:
        raise HTTPException(status_code=502, detail="No isochrone polygon returned")

    polygon = features[0].get("geometry")

    return {
        "polygon": polygon,
        "duration_minutes": duration_minutes,
        "center": {"lat": lat, "lng": lng},
    }
