"""Itinerary persistence API routes."""

import os
import uuid
import logging
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from typing import Optional
from dotenv import load_dotenv

load_dotenv(os.path.join(os.path.dirname(__file__), "..", "..", "..", ".env"))

logger = logging.getLogger(__name__)

from ai.llm_config import acall_with_fallback, api_key as chat_api_key
from backend.app.database import get_db
from backend.app.services import ai_service
from backend.app.services.auth import require_ai_user, require_user
from backend.app.services.rate_limit import llm_rate_limit, user_ai_quota
from backend.app.services.usage import log_usage, usage_from_openai
from backend.app.services.unavailable import assistant_unavailable
from backend.app.models.itinerary import (
    ItineraryCreate,
    ItineraryResponse,
    ItineraryListResponse,
)

router = APIRouter(prefix="/api/itineraries", tags=["itineraries"])


async def hide_unreliable_lengths(db, itineraries: list) -> list:
    """Stored trail entries of low-confidence trails carry no length (unknown, not the raw number), so
    itinerary totals never add it. One batched metrics query for all the entries; in place."""
    from backend.app.services import trail_metrics as tm
    ids = {t.get("trail_id") for i in itineraries for t in i.get("trails") or [] if t.get("trail_id")}
    if not ids:
        return itineraries
    ms = await tm.metrics_by_id(db, ids)
    for i in itineraries:
        for t in i.get("trails") or []:
            if t.get("trail_id") and "length" in tm.effective_hidden(ms.get(t["trail_id"])):
                t["length_miles"] = None
    return itineraries


@router.post("", response_model=ItineraryResponse, status_code=201)
async def create_itinerary(body: ItineraryCreate, user: dict = Depends(require_user)):
    """Create a new itinerary."""
    db = get_db()
    now = datetime.now(timezone.utc)
    itinerary = {
        "itinerary_id": str(uuid.uuid4()),
        "uid": user["uid"],
        "title": body.title,
        "session_id": body.session_id,
        "trails": [t.model_dump() for t in body.trails],
        "created_at": now,
        "updated_at": now,
    }
    await hide_unreliable_lengths(db, [itinerary])
    await db.itineraries.insert_one(itinerary)
    return ItineraryResponse(**itinerary)


@router.get("", response_model=ItineraryListResponse)
async def list_itineraries(user: dict = Depends(require_user)):
    """List all itineraries."""
    db = get_db()
    cursor = db.itineraries.find({"uid": user["uid"]}, {"_id": 0}).sort("created_at", -1)
    items = await hide_unreliable_lengths(db, await cursor.to_list(length=100))
    return ItineraryListResponse(
        itineraries=[ItineraryResponse(**i) for i in items],
        total=len(items),
    )


@router.get("/{itinerary_id}", response_model=ItineraryResponse)
async def get_itinerary(itinerary_id: str, user: dict = Depends(require_user)):
    """Get a single itinerary."""
    db = get_db()
    item = await db.itineraries.find_one(
        {"itinerary_id": itinerary_id, "uid": user["uid"]}, {"_id": 0}
    )
    if not item:
        raise HTTPException(status_code=404, detail="Itinerary not found")
    await hide_unreliable_lengths(db, [item])
    return ItineraryResponse(**item)


@router.delete("/{itinerary_id}", status_code=204)
async def delete_itinerary(itinerary_id: str, user: dict = Depends(require_user)):
    """Delete an itinerary."""
    db = get_db()
    result = await db.itineraries.delete_one(
        {"itinerary_id": itinerary_id, "uid": user["uid"]})
    if result.deleted_count == 0:
        raise HTTPException(status_code=404, detail="Itinerary not found")


async def itinerary_trail_list(db, trails: list) -> str:
    """The trail lines of the generation prompt. Lengths of low-confidence trails are unknown, never
    the raw listed number (one batched metrics query for the whole sample)."""
    from backend.app.services import trail_metrics as tm
    ms = await tm.metrics_by_id(db, [t.get("trail_id") for t in trails])
    lines = []
    for t in trails:
        hidden = tm.effective_hidden(ms.get(t.get("trail_id")))
        length = "length not reliable" if "length" in hidden else f"{t.get('length_miles', '?')} mi"
        lines.append(f"- {t['name']} ({t.get('difficulty', '?')}, {length}, "
                     f"near {t.get('nearby_city', '?')})")
    return "\n".join(lines)


class GenerateItineraryRequest(BaseModel):
    days: int = 3
    difficulty: Optional[str] = None
    region: Optional[str] = None
    interests: Optional[str] = None


@router.post("/generate", dependencies=[
    Depends(require_ai_user),
    Depends(llm_rate_limit("assistant")),
    Depends(user_ai_quota),
])
async def generate_itinerary(req: GenerateItineraryRequest, request: Request,
                             user: dict = Depends(require_ai_user)):
    """AI-powered itinerary generation using GPT-4o-mini.

    503 (reason assistant_unavailable) when the AI stack failed to start, no
    key is configured, or the LLM call fails. Never returns placeholder text.
    """
    api_key = chat_api_key()
    if ai_service._ai_state == "failed" or not api_key:
        return await assistant_unavailable(request)

    # Fetch a sample of trails from DB to ground the AI
    db = get_db()
    query: dict = {}
    if req.difficulty:
        query["difficulty"] = req.difficulty.lower()
    pipeline = [{"$match": query}, {"$sample": {"size": 15}}, {"$project": {"_id": 0, "trail_id": 1, "name": 1, "difficulty": 1, "length_miles": 1, "elevation_gain_ft": 1, "nearby_city": 1, "surface": 1}}]
    sample_trails = await db.trails.aggregate(pipeline).to_list(length=15)

    trail_list = await itinerary_trail_list(db, sample_trails)

    try:
        import httpx

        prompt = (
            f"Create a {req.days}-day Colorado hiking itinerary.\n"
            f"Difficulty preference: {req.difficulty or 'any'}\n"
            f"Region: {req.region or 'anywhere in Colorado'}\n"
            f"Interests: {req.interests or 'general hiking'}\n\n"
            f"Use ONLY trails from this list:\n{trail_list}\n\n"
            "For each day, include: trail name, estimated time, what to pack, and a tip. "
            "Give no length or time for a trail marked 'length not reliable'.\n"
            "Format with markdown. Be concise and practical."
        )

        async def call(t):
            async with httpx.AsyncClient(timeout=20.0) as client:
                resp = await client.post(
                    t.url,
                    headers={
                        "Authorization": f"Bearer {t.api_key}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "messages": [{"role": "user", "content": prompt}],
                        **t.params(max_tokens=600, temperature=0.5),
                    },
                )
                resp.raise_for_status()
                return resp.json()

        data, used_model, reason = await acall_with_fallback(call)
        itinerary_text = data["choices"][0]["message"]["content"].strip()
        tin, tout, est = usage_from_openai(data.get("usage"), prompt, itinerary_text)
        await log_usage(user["uid"], "itinerary",
                        used_model, tin, tout, est, fallback_reason=reason)
        return {"itinerary": itinerary_text, "days": req.days}

    except Exception as e:
        logger.warning(f"Itinerary generation error: {e}")
        return await assistant_unavailable(request, llm_called=True)
