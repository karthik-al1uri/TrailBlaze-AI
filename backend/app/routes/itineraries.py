"""Itinerary persistence API routes."""

import uuid
from datetime import datetime, timezone
from fastapi import APIRouter, HTTPException

from backend.app.database import get_db
from backend.app.models.itinerary import (
    ItineraryCreate,
    ItineraryResponse,
    ItineraryListResponse,
)

router = APIRouter(prefix="/api/itineraries", tags=["itineraries"])


@router.post("", response_model=ItineraryResponse, status_code=201)
async def create_itinerary(body: ItineraryCreate):
    """Create a new itinerary."""
    db = get_db()
    now = datetime.now(timezone.utc)
    itinerary = {
        "itinerary_id": str(uuid.uuid4()),
        "title": body.title,
        "session_id": body.session_id,
        "trails": [t.model_dump() for t in body.trails],
        "created_at": now,
        "updated_at": now,
    }
    await db.itineraries.insert_one(itinerary)
    return ItineraryResponse(**itinerary)


@router.get("", response_model=ItineraryListResponse)
async def list_itineraries():
    """List all itineraries."""
    db = get_db()
    cursor = db.itineraries.find({}, {"_id": 0}).sort("created_at", -1)
    items = await cursor.to_list(length=100)
    return ItineraryListResponse(
        itineraries=[ItineraryResponse(**i) for i in items],
        total=len(items),
    )


@router.get("/{itinerary_id}", response_model=ItineraryResponse)
async def get_itinerary(itinerary_id: str):
    """Get a single itinerary."""
    db = get_db()
    item = await db.itineraries.find_one(
        {"itinerary_id": itinerary_id}, {"_id": 0}
    )
    if not item:
        raise HTTPException(status_code=404, detail="Itinerary not found")
    return ItineraryResponse(**item)


@router.delete("/{itinerary_id}", status_code=204)
async def delete_itinerary(itinerary_id: str):
    """Delete an itinerary."""
    db = get_db()
    result = await db.itineraries.delete_one({"itinerary_id": itinerary_id})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Itinerary not found")
