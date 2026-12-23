"""
Chat endpoint — connects frontend requests to AI orchestration.
Routes user queries through the live LangGraph pipeline with FAISS retrieval
over real MongoDB trail data. Returns 503 when the assistant is unavailable.
"""

import logging

from fastapi import APIRouter, Depends, Request

from backend.app.models.chat import ChatRequest, ChatResponse, TrailReference
from backend.app.routes.sessions import save_message
from backend.app.database import get_db
from backend.app.services.rate_limit import llm_rate_limit
from backend.app.services import ai_service
from backend.app.services.unavailable import assistant_unavailable

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/chat", tags=["chat"])

async def _ensure_session(session_id, db):
    """Validate or create a session."""
    if session_id:
        session = await db.sessions.find_one({"session_id": session_id})
        if session:
            return session_id
    from backend.app.routes.sessions import create_session
    from backend.app.models.session import SessionCreate
    new_session = await create_session(SessionCreate())
    return new_session.session_id


@router.post("", response_model=ChatResponse, dependencies=[Depends(llm_rate_limit("assistant"))])
async def chat(body: ChatRequest, request: Request):
    """
    Process a user chat query through the live LangGraph pipeline.
    Returns 503 (reason assistant_unavailable) if the AI service is not ready.
    """
    # Wait for the background warm-up (first chat after a cold start). Check
    # before saving anything so a 503 leaves no dangling user message.
    if not await ai_service.ensure_ai_ready() or ai_service._compiled_graph is None:
        return await assistant_unavailable(request)

    db = get_db()
    session_id = await _ensure_session(body.session_id, db)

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

        await save_message(session_id, "assistant", answer)

        return ChatResponse(
            answer=answer,
            route=route,
            trails_referenced=[
                TrailReference(**ref) for ref in trail_refs
            ],
            weather_context=result.get("weather_context", None),
            session_id=session_id,
            quality_check=quality,
        )
    except Exception as e:
        # Log the type only; no stack trace to the client.
        logger.error("LangGraph pipeline error: %s", type(e).__name__, exc_info=True)
        return await assistant_unavailable(request, llm_called=True)
