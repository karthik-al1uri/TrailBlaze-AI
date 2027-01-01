"""
AI Trail Narrator — generates a personalized 2-3 sentence hike preview
using GPT-4o-mini based on current weather, season, and trail characteristics.
"""

import os
import logging
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from dotenv import load_dotenv

from ai.llm_config import (acall_with_fallback, api_key as chat_api_key, chat_completions_url,
                           chat_model, completion_params)
from backend.app.database import get_db
from backend.app.services import ai_service
from backend.app.services.auth import optional_user
from backend.app.services.trail_lookup import resolve_trail
from backend.app.services.usage import log_usage, usage_from_openai
from backend.app.services.rate_limit import llm_rate_limit
from backend.app.services.unavailable import assistant_unavailable

# Load the repository-root .env. Never override variables that are already set
# (for example a local MONGO_URI used by tests and local runs).
load_dotenv(Path(__file__).resolve().parents[3] / ".env")

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/trails", tags=["narrate"])


class NarrateRequest(BaseModel):
    trail_name: str
    trail_id: Optional[str] = None
    weather_summary: str = ""
    season: str = ""


class NarrateResponse(BaseModel):
    narrative: str


async def _count_view(req: NarrateRequest) -> None:
    """Increment trail_views for today (best effort; one call per trail open)."""
    try:
        db = get_db()
        # Only real trails are counted, under the canonical trail_id (one indexed lookup).
        trail = await resolve_trail(
            db, req.trail_id or req.trail_name, {"_id": 0, "trail_id": 1})
        trail_id = (trail or {}).get("trail_id")
        if not trail_id:
            return
        day = f"{datetime.now(timezone.utc):%Y-%m-%d}"
        await db.trail_views.update_one(
            {"_id": f"{day}:{trail_id}"},
            {"$inc": {"count": 1}, "$setOnInsert": {"day": day, "trail_id": trail_id}},
            upsert=True)
    except Exception as exc:
        logger.warning("trail_views update failed: %s", type(exc).__name__)


@router.post("/narrate", response_model=NarrateResponse, dependencies=[Depends(llm_rate_limit("auto"))])
async def narrate_trail(req: NarrateRequest, request: Request,
                        user: Optional[dict] = Depends(optional_user)):
    """Generate an AI-powered 2-3 sentence hike preview.

    503 (reason assistant_unavailable) when the AI stack failed to start, no
    key is configured, or the LLM call fails. Never returns placeholder text.
    """
    await _count_view(req)
    uid = user["uid"] if user else None
    api_key = chat_api_key()
    if ai_service._ai_state == "failed" or not api_key:
        if not api_key:
            logger.warning("OPENAI_API_KEY not configured")
        return await assistant_unavailable(request)

    prompt = (
        f"Write a 2-3 sentence hiking preview for {req.trail_name}. "
        f"Current conditions: {req.weather_summary or 'unknown'}. "
        f"Season: {req.season or 'unknown'}. "
        "Be specific, practical, and safety-aware. "
        "Mention what makes today a good or bad day for this trail. "
        "Do not use generic phrases."
    )
    model = chat_model()

    # Try openai SDK first (more reliable), fall back to httpx
    try:
        import openai  # noqa: F401  (ImportError falls through to httpx)
        completion, used_model, reason = await acall_with_fallback(
            lambda t: t.client().chat.completions.create(
                messages=[{"role": "user", "content": prompt}],
                **t.params(max_tokens=120, temperature=0.4)))
        narrative = completion.choices[0].message.content.strip()
        u = getattr(completion, "usage", None)
        tin, tout, est = usage_from_openai(
            {"prompt_tokens": getattr(u, "prompt_tokens", None),
             "completion_tokens": getattr(u, "completion_tokens", None)}
            if u is not None else None, prompt, narrative)
        await log_usage(uid, "narrate", used_model, tin, tout, est, fallback_reason=reason)
        return NarrateResponse(narrative=narrative)
    except ImportError:
        pass  # openai SDK not installed, try httpx
    except Exception as e:
        logger.warning(f"Narrate (openai SDK) error: {e}")

    try:
        import httpx
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.post(
                chat_completions_url(),
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "messages": [{"role": "user", "content": prompt}],
                    **completion_params(max_tokens=120, temperature=0.4),
                },
            )
            resp.raise_for_status()
            data = resp.json()
            narrative = data["choices"][0]["message"]["content"].strip()
            tin, tout, est = usage_from_openai(data.get("usage"), prompt, narrative)
            await log_usage(uid, "narrate", model, tin, tout, est)
            return NarrateResponse(narrative=narrative)
    except Exception as e:
        logger.warning(f"Narrate (httpx) error: {e}")

    return await assistant_unavailable(request, llm_called=True)
