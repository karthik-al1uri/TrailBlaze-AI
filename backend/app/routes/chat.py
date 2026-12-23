"""
Chat endpoint — connects frontend requests to AI orchestration.
Routes user queries through the live LangGraph pipeline with FAISS retrieval
over real MongoDB trail data. Returns 503 when the assistant is unavailable.
"""

import logging
import os
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, Request

from backend.app.models.chat import (
    ChatFeedback, ChatRequest, ChatResponse, TrailReference)
from backend.app.routes.sessions import new_session, save_message
from backend.app.database import get_db
from backend.app.services.auth import require_ai_user, require_user
from backend.app.services.errors import not_found
from backend.app.services.rate_limit import (
    feedback_rate_limit, llm_rate_limit, user_ai_quota)
from backend.app.services.usage import log_usage
from backend.app.services import ai_service
from backend.app.services.unavailable import assistant_unavailable

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/chat", tags=["chat"])

async def _ensure_session(session_id, db, uid):
    """Reuse the caller's own session, else create a new one for them."""
    if session_id:
        session = await db.sessions.find_one(
            {"session_id": session_id, "uid": uid})
        if session:
            return session_id
    return (await new_session(uid)).session_id


@router.post("", response_model=ChatResponse, dependencies=[
    Depends(require_ai_user),
    Depends(llm_rate_limit("assistant")),
    Depends(user_ai_quota),
])
async def chat(body: ChatRequest, request: Request,
               user: dict = Depends(require_ai_user)):
    """
    Process a user chat query through the live LangGraph pipeline.
    Returns 503 (reason assistant_unavailable) if the AI service is not ready.
    """
    # Wait for the background warm-up (first chat after a cold start). Check
    # before saving anything so a 503 leaves no dangling user message.
    if not await ai_service.ensure_ai_ready() or ai_service._compiled_graph is None:
        return await assistant_unavailable(request)

    db = get_db()
    session_id = await _ensure_session(body.session_id, db, user["uid"])

    # Save user message
    await save_message(session_id, "user", body.query)

    # Load conversation history from MongoDB for this session
    chat_history = []
    history_cursor = db.chat_history.find(
        {"session_id": session_id},
        {"_id": 0, "role": 1, "content": 1},
    ).sort("timestamp", 1)
    async for msg in history_cursor:
        chat_history.append({"role": msg["role"], "content": msg["content"]})
    # Exclude the current user message (already saved above) — it's the last one
    if chat_history and chat_history[-1].get("role") == "user":
        chat_history = chat_history[:-1]

    try:
        result = await ai_service.run_query(body.query, chat_history=chat_history, language=body.language or "en")
        trail_refs = ai_service.extract_trail_references(result)
        quality = ai_service.run_quality_checks(result)

        answer = result.get("answer", "")
        route = result.get("route", "trail")

        message_id = await save_message(session_id, "assistant", answer)

        calls = result.get("llm_usage") or []
        await log_usage(
            user["uid"], "chat",
            os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini"),
            sum(c["input_tokens"] for c in calls),
            sum(c["output_tokens"] for c in calls),
            estimated=any(c["estimated"] for c in calls) or not calls)

        return ChatResponse(
            answer=answer,
            route=route,
            trails_referenced=[
                TrailReference(**ref) for ref in trail_refs
            ],
            weather_context=result.get("weather_context", None),
            session_id=session_id,
            quality_check=quality,
            message_id=message_id,
        )
    except Exception as e:
        # Log the type only; no stack trace to the client.
        logger.error("LangGraph pipeline error: %s", type(e).__name__, exc_info=True)
        return await assistant_unavailable(request, llm_called=True)


@router.post("/feedback", dependencies=[Depends(feedback_rate_limit())])
async def chat_feedback(body: ChatFeedback, user: dict = Depends(require_user)):
    """Thumbs up/down on an assistant message; one rating per user per message."""
    db = get_db()
    try:
        oid = ObjectId(body.message_id)
    except (InvalidId, TypeError):
        raise not_found("Message not found.")
    session = await db.sessions.find_one(
        {"session_id": body.session_id, "uid": user["uid"]})
    message = await db.chat_history.find_one(
        {"_id": oid, "session_id": body.session_id, "role": "assistant"})
    if not session or not message:
        raise not_found("Message not found.")
    previous = await db.chat_history.find_one(
        {"session_id": body.session_id, "role": "user",
         "timestamp": {"$lte": message["timestamp"]}},
        sort=[("timestamp", -1)])
    now = datetime.now(timezone.utc)
    reason = body.reason if body.rating == "down" else None
    await db.ai_feedback.update_one(
        {"_id": f"{user['uid']}:{body.message_id}"},
        {"$set": {
            "uid": user["uid"], "session_id": body.session_id,
            "message_id": body.message_id, "rating": body.rating,
            "reason": reason, "comment": body.comment or None,
            "question": (previous or {}).get("content", "")[:500],
            "answer_snippet": message.get("content", "")[:300],
            "updated_at": now},
         "$setOnInsert": {"created_at": now}},
        upsert=True)
    return {"rating": body.rating, "reason": reason}
