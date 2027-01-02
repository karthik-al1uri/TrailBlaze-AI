"""
AI Trail Narrator: a 2-3 sentence "Trail summary" from the configured chat model.

The prompt gets the trail's difficulty, length (the mapped length when the data-quality batch has one),
elevation gain and the live weather, and must not contradict them (an Easy 0.2 mi trail is never
"challenging"). The prompt is built only from server-side facts: the trail record and weather fetched
on the server for the trail's coordinates. `weather_summary` and `season` in the request body are
accepted for old clients but never used, so client text can not reach the model or the shared cache.
Each summary is cached per trail_id for 3 hours (the weather window) in the
`narrate_cache` collection (TTL index on `created_at`, created on first use), shared by all users.
"""

import asyncio
import logging
from pathlib import Path
import re
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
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
    trail_name: str = Field(max_length=200)
    trail_id: Optional[str] = Field(default=None, max_length=200)
    weather_summary: str = Field(default="", max_length=300)
    season: str = Field(default="", max_length=40)


class NarrateResponse(BaseModel):
    narrative: str
    summary: Optional[str] = None  # same text as `narrative`
    cached: bool = False
    cached_at: Optional[str] = None  # ISO UTC time the text was generated


CACHE_COLLECTION = "narrate_cache"
CACHE_TTL_SECONDS = 3 * 3600
_indexed_dbs: set = set()

# Words that contradict an easy or short trail; checked against the generated text.
_HARSH = re.compile(r"\b(challenging|strenuous|grueling|gruelling|demanding|arduous|punishing|"
                    r"difficult|brutal|rigorous|taxing)\b", re.I)
_EASY_MAX_MILES = 1.0


async def _ensure_cache_index(db) -> None:
    """TTL index so entries disappear 3 hours after `created_at` (idempotent, once per database)."""
    if db.name in _indexed_dbs:
        return
    await db[CACHE_COLLECTION].create_index(
        "created_at", expireAfterSeconds=CACHE_TTL_SECONDS, name="narrate_cache_ttl")
    _indexed_dbs.add(db.name)


def _clean_name(value: str) -> str:
    """Client trail name for an unknown trail: letters, digits and simple punctuation, at most 80."""
    return re.sub(r"[^\w .,'&()/-]", "", value or "")[:80].strip() or "this trail"


def _season(now: datetime) -> str:
    return {12: "winter", 1: "winter", 2: "winter", 3: "spring", 4: "spring", 5: "spring",
            6: "summer", 7: "summer", 8: "summer"}.get(now.month, "fall")


async def server_weather(db, trail_id: Optional[str]) -> str:
    """Short conditions line from a server-side fetch at the trail's coordinates ('' when unknown).

    Built from numeric and enumerated fields only, never from free text, so it is safe to cache.
    """
    if not trail_id:
        return ""
    try:
        from backend.app.services.trail_lookup import location_for
        loc = await location_for(db, trail_id)
        if not loc or loc.get("lat") is None or loc.get("lng") is None:
            return ""
        from ai.services.weather import WMO_CODES, fetch_weather_by_coords
        w = await asyncio.to_thread(fetch_weather_by_coords, loc["lat"], loc["lng"], "the trail")
        if w.get("error") or w.get("temperature_f") is None:
            return ""
        sky = w.get("sky_condition") if w.get("sky_condition") in WMO_CODES.values() else "unknown sky"
        parts = [f"{sky}", f"{float(w['temperature_f']):.0f} F"]
        if isinstance(w.get("wind_gusts_mph"), (int, float)):
            parts.append(f"gusts to {w['wind_gusts_mph']:.0f} mph")
        if isinstance(w.get("afternoon_precip_max_pct"), (int, float)):
            parts.append(f"afternoon rain chance up to {w['afternoon_precip_max_pct']:.0f}%")
        if w.get("thunderstorm_risk"):
            parts.append("thunderstorms possible this afternoon")
        return ", ".join(parts)
    except Exception as exc:
        logger.warning("narrate weather failed: %s", type(exc).__name__)
        return ""


def _iso(dt: datetime) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


async def trail_facts(db, req: NarrateRequest) -> dict:
    """{trail_id, name, difficulty, length_mi, gain_ft} from the DB (None where unknown or hidden)."""
    trail = await resolve_trail(db, req.trail_id or req.trail_name, {
        "_id": 0, "trail_id": 1, "name": 1, "difficulty": 1, "length_miles": 1,
        "elevation_gain_ft": 1})
    if not trail or not trail.get("trail_id"):
        return {"trail_id": None, "name": _clean_name(req.trail_name), "difficulty": None, "length_mi": None,
                "gain_ft": None}
    from backend.app.services import trail_metrics as tm
    m = (await tm.metrics_by_id(db, [trail["trail_id"]])).get(trail["trail_id"])
    shown = tm.apply_quality(dict(trail), m)
    diff = (trail.get("difficulty") or "").lower()
    return {"trail_id": trail["trail_id"], "name": trail.get("name") or req.trail_name,
            "difficulty": diff if diff in ("easy", "moderate", "hard") else None,
            "length_mi": shown.get("length_miles"), "gain_ft": shown.get("elevation_gain_ft"),
            "hidden": list(shown.get("hidden_fields") or [])}


def build_prompt(req: NarrateRequest, facts: dict, strict: bool = False) -> str:
    """Prompt with the trail's known facts; unknown ones are said to be unknown.

    Only `facts` (server-side) is used; the request's own weather/season text is ignored.
    """
    diff = {"easy": "Easy", "moderate": "Moderate", "hard": "Hard"}.get(facts.get("difficulty") or "")
    hidden = facts.get("hidden") or []
    length, gain = facts.get("length_mi"), facts.get("gain_ft")
    if "length" in hidden:
        length_line = "Length: not reliable for this trail"
    else:
        length_line = f"Length: {length:g} miles" if length else "Length: unknown"
    if "elevation" in hidden:
        gain_line = "Elevation gain: not reliable for this trail"
    else:
        gain_line = f"Elevation gain: {gain:,.0f} ft" if gain else "Elevation gain: unknown"
    lines = [
        f"Difficulty: {diff or 'unknown'}",
        length_line,
        gain_line,
        *(["Time: not reliable for this trail"] if "time" in hidden else []),
        f"Current conditions: {facts.get('weather') or 'unknown'}",
        f"Season: {facts.get('season') or 'unknown'}",
    ]
    rules = (
        "Use only these facts about the trail and never contradict them: do not call an Easy or "
        "short trail (under 1 mile) challenging, strenuous, difficult or demanding, do not call a Hard "
        "trail easy, and do not invent distances, gain or times. Say nothing about a number that is "
        "unknown or marked not reliable (give no length, gain or time for it). "
    )
    if strict:
        rules += "Do not use the words challenging, strenuous, difficult, demanding or grueling. "
    return (
        f"Write a 2-3 sentence hiking preview for {facts.get('name') or _clean_name(req.trail_name)}.\n"
        + "\n".join(lines) + "\n"
        + rules
        + "Be specific, practical, and safety-aware. "
        "Mention what makes today a good or bad day for this trail. "
        "Do not use generic phrases."
    )


def contradicts(text: str, facts: dict) -> bool:
    """True when the text calls an easy or short trail harsh (the only claim we can check offline)."""
    easy = facts.get("difficulty") == "easy" or (
        facts.get("length_mi") is not None and facts["length_mi"] < _EASY_MAX_MILES)
    return bool(easy and _HARSH.search(text or ""))


def drop_contradictions(text: str, facts: dict) -> str:
    """Remove the sentences that contradict the facts (used when a retry still contradicts)."""
    parts = re.split(r"(?<=[.!?])\s+", text.strip())
    return " ".join(p for p in parts if not contradicts(p, facts))


async def _cached(db, trail_id: Optional[str]) -> Optional[dict]:
    if not trail_id:
        return None
    doc = await db[CACHE_COLLECTION].find_one({"_id": trail_id})
    if not doc:
        return None
    created = doc["created_at"]
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    if datetime.now(timezone.utc) - created > timedelta(seconds=CACHE_TTL_SECONDS):
        return None  # the TTL monitor runs about once a minute; do not serve a stale entry meanwhile
    return doc


async def _store(db, trail_id: Optional[str], text: str) -> datetime:
    now = datetime.now(timezone.utc)
    if trail_id:
        try:
            await _ensure_cache_index(db)
            await db[CACHE_COLLECTION].replace_one(
                {"_id": trail_id}, {"_id": trail_id, "narrative": text, "created_at": now}, upsert=True)
        except Exception as exc:
            logger.warning("narrate cache write failed: %s", type(exc).__name__)
    return now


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


async def _complete(prompt: str, api_key: str, uid: Optional[str]) -> Optional[str]:
    """One LLM call through ai.llm_config (openai SDK with fallback, then httpx); None when both fail.
    Logs usage with the model that answered and the fallback reason."""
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
        return narrative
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
            await log_usage(uid, "narrate", chat_model(), tin, tout, est)
            return narrative
    except Exception as e:
        logger.warning(f"Narrate (httpx) error: {e}")
    return None


@router.post("/narrate", response_model=NarrateResponse, dependencies=[Depends(llm_rate_limit("auto"))])
async def narrate_trail(req: NarrateRequest, request: Request,
                        user: Optional[dict] = Depends(optional_user)):
    """Trail summary: 2-3 sentences from the trail's facts and the live weather.

    Served from the per-trail 3 hour cache when there is one (`cached: true`). 503 (reason
    assistant_unavailable) when the AI stack failed to start, no key is configured, or the LLM call
    fails. Never returns placeholder text.
    """
    await _count_view(req)
    uid = user["uid"] if user else None
    db = get_db()
    facts = await trail_facts(db, req)
    hit = await _cached(db, facts["trail_id"])
    if hit:
        return NarrateResponse(narrative=hit["narrative"], summary=hit["narrative"], cached=True,
                               cached_at=_iso(hit["created_at"]))
    api_key = chat_api_key()
    if ai_service._ai_state == "failed" or not api_key:
        if not api_key:
            logger.warning("OPENAI_API_KEY not configured")
        return await assistant_unavailable(request)

    facts["weather"] = await server_weather(db, facts["trail_id"])
    facts["season"] = _season(datetime.now(timezone.utc))
    narrative = await _complete(build_prompt(req, facts), api_key, uid)
    if narrative is not None and contradicts(narrative, facts):
        retry = await _complete(build_prompt(req, facts, strict=True), api_key, uid)
        narrative = retry if retry is not None else narrative
        if contradicts(narrative, facts):
            narrative = drop_contradictions(narrative, facts)
    if not narrative:
        return await assistant_unavailable(request, llm_called=True)
    created = await _store(db, facts["trail_id"], narrative)
    return NarrateResponse(narrative=narrative, summary=narrative, cached=False, cached_at=_iso(created))
