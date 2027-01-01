"""Session and Chat History API routes."""

import uuid
from typing import Optional
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException

from backend.app.database import get_db
from backend.app.services.auth import require_user
from backend.app.models.session import (
    SessionCreate,
    SessionResponse,
    ChatHistoryResponse,
    ChatMessage,
)

router = APIRouter(prefix="/api/sessions", tags=["sessions"])


@router.post("", response_model=SessionResponse, status_code=201)
async def create_session(body: SessionCreate = SessionCreate(),
                         user: dict = Depends(require_user)):
    """Create a new chat session owned by the caller."""
    return await new_session(user["uid"])


async def new_session(uid: str) -> SessionResponse:
    db = get_db()
    now = datetime.now(timezone.utc)
    session = {
        "session_id": str(uuid.uuid4()),
        "uid": uid,
        "user_id": uid,
        "created_at": now,
        "updated_at": now,
        "message_count": 0,
    }
    await db.sessions.insert_one(session)
    return SessionResponse(**session)


@router.get("/{session_id}", response_model=SessionResponse)
async def get_session(session_id: str, user: dict = Depends(require_user)):
    """Get session details (owner only)."""
    db = get_db()
    session = await db.sessions.find_one(
        {"session_id": session_id, "uid": user["uid"]}, {"_id": 0}
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")
    return SessionResponse(**session)


@router.get("/{session_id}/history", response_model=ChatHistoryResponse)
async def get_chat_history(session_id: str, user: dict = Depends(require_user)):
    """Get all chat messages for a session."""
    db = get_db()

    # Verify session exists
    session = await db.sessions.find_one(
        {"session_id": session_id, "uid": user["uid"]})
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    cursor = db.chat_history.find(
        {"session_id": session_id}, {"session_id": 0}
    ).sort("timestamp", 1)
    messages = await cursor.to_list(length=1000)
    for m in messages:
        m["message_id"] = str(m.pop("_id"))

    return ChatHistoryResponse(
        session_id=session_id,
        messages=[ChatMessage(**m) for m in messages],
        total=len(messages),
    )


async def save_message(session_id: str, role: str, content: str,
                       extra: Optional[dict] = None) -> str:
    """Helper: persist a chat message and update session; returns its id.

    `extra` adds fields to the message document (an answer's `trails`: id and name, in order).
    """
    db = get_db()
    now = datetime.now(timezone.utc)

    inserted = await db.chat_history.insert_one({
        "session_id": session_id,
        "role": role,
        "content": content,
        "timestamp": now,
        **(extra or {}),
    })

    await db.sessions.update_one(
        {"session_id": session_id},
        {"$set": {"updated_at": now}, "$inc": {"message_count": 1}},
    )
    return str(inserted.inserted_id)
