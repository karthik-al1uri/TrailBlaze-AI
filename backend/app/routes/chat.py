"""
Chat endpoint — connects frontend requests to AI orchestration.
Routes user queries through the live LangGraph pipeline with FAISS retrieval
over real MongoDB trail data. Returns 503 when the assistant is unavailable.
"""

import asyncio
import json
import logging
import os
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse

from backend.app.models.chat import (
    ChatFeedback, ChatRequest, ChatResponse, TrailReference)
from backend.app.routes.sessions import new_session, save_message
from ai.llm_config import chat_model
from backend.app.database import get_db
from backend.app.services.auth import require_ai_user, require_user
from backend.app.services.errors import not_found
from backend.app.services.rate_limit import (
    feedback_rate_limit, llm_rate_limit, refund_quota, user_ai_quota)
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


async def _begin(body: ChatRequest, request: Request, user: dict):
    """Shared start of both chat routes: AI ready check, session, history.

    Returns (session_id, chat_history) or a JSON 503 response. The check comes before
    anything is saved so a 503 leaves no dangling user message.
    """
    if not await ai_service.ensure_ai_ready() or ai_service._compiled_graph is None:
        return await assistant_unavailable(request)
    return await _prepare(body, user)


async def _prepare(body: ChatRequest, user: dict):
    """Session, the saved user message and the history. Call only once the AI is ready."""
    db = get_db()
    session_id = await _ensure_session(body.session_id, db, user["uid"])

    # Save user message
    await save_message(session_id, "user", body.query)

    # Load conversation history from MongoDB for this session
    chat_history = []
    history_cursor = db.chat_history.find(
        {"session_id": session_id},
        {"_id": 0, "role": 1, "content": 1, "trails": 1},
    ).sort("timestamp", 1)
    async for msg in history_cursor:
        entry = {"role": msg["role"], "content": msg["content"]}
        if msg.get("trails"):  # the trails an earlier answer showed, in order ("the second one")
            entry["trails"] = msg["trails"]
        chat_history.append(entry)
    # Exclude the current user message (already saved above) — it's the last one
    if chat_history and chat_history[-1].get("role") == "user":
        chat_history = chat_history[:-1]
    return session_id, chat_history


def _answer_model(calls: list, fallback_model: str = None) -> tuple:
    """(model that answered, fallback reason or None) from the finished model calls.

    The answer is written by the last call; a fallback in any call is reported.
    """
    model = next((c["model"] for c in reversed(calls) if c.get("model")), None) \
        or fallback_model or chat_model()
    reason = next((c["fallback_reason"] for c in calls if c.get("fallback_reason")), None)
    return model, reason


async def _complete(result: dict, session_id: str, user: dict) -> ChatResponse:
    """Save the finished answer, log usage and timings, build the response."""
    trail_refs = ai_service.extract_trail_references(result)
    quality = ai_service.run_quality_checks(result)
    answer = result.get("answer", "")
    route = result.get("route", "trail")
    # Only the checked answer is ever saved, with the trails it names (id and name, in order).
    shown = [{"trail_id": r.get("trail_id") or "", "name": r["name"]} for r in trail_refs]
    calls = result.get("llm_usage") or []
    cached = bool(result.get("cached"))
    model, reason = _answer_model(calls)
    extra = {"model": model}
    if shown:
        extra["trails"] = shown
    if reason:
        extra["fallback_reason"] = reason
    message_id = await save_message(session_id, "assistant", answer, extra)
    await log_usage(
        user["uid"], "chat",
        model,
        sum(c["input_tokens"] for c in calls),
        sum(c["output_tokens"] for c in calls),
        estimated=any(c["estimated"] for c in calls) or (not calls and not cached),
        timings=result.get("timings"), outcome="ok", route_label=route, cached=cached,
        fallback_reason=reason, calls=calls)
    return ChatResponse(
        answer=answer,
        route=route,
        trails_referenced=[TrailReference(**ref) for ref in trail_refs],
        trail_ids=[r["trail_id"] for r in trail_refs if r.get("trail_id")],
        weather_context=result.get("weather_context", None),
        session_id=session_id,
        quality_check=quality,
        message_id=message_id,
    )


async def _settle_failure(request: Request, user: dict, exc: BaseException,
                          outcome: str) -> bool:
    """After a failed or broken answer: log what was spent, refund when nothing was.

    Spent means a paid model call was STARTED (finished, broken or still in flight: the
    provider bills it anyway), so spend stays bounded by the quota. Refund only when no paid
    call was started. Returns True when the quota was refunded. Nothing partial is ever
    saved as an answer.
    """
    usage = getattr(exc, "llm_usage", None) or []
    spent = (bool(usage) or bool(getattr(exc, "llm_output", False))
             or bool(getattr(exc, "llm_started", False)))
    if spent:
        llm_model = getattr(exc, "llm_model", None)  # (name, reason) of the answer model, if known
        calls = list(usage)
        if llm_model:  # the broken answer call is not in `usage`: name its model for the log
            calls.append({"model": llm_model[0], "fallback_reason": llm_model[1],
                          "input_tokens": 0, "output_tokens": 0})
        model, reason = _answer_model(calls)
        await log_usage(
            user["uid"], "chat", model,
            sum(c["input_tokens"] for c in usage), sum(c["output_tokens"] for c in usage),
            estimated=True, timings=getattr(exc, "timings", None) or {"total": 0.0},
            outcome=outcome, fallback_reason=reason, calls=calls)
    else:
        await refund_quota(request)
    return not spent


_background: set = set()


def _detach(coro) -> None:
    """Run cleanup that must finish even when the request task is being cancelled."""
    task = asyncio.get_running_loop().create_task(coro)
    _background.add(task)
    task.add_done_callback(_background.discard)


_GUARDS = [
    Depends(require_ai_user),
    Depends(llm_rate_limit("assistant")),
    Depends(user_ai_quota),
]


@router.post("", response_model=ChatResponse, dependencies=_GUARDS)
async def chat(body: ChatRequest, request: Request,
               user: dict = Depends(require_ai_user)):
    """
    Process a user chat query through the live LangGraph pipeline (whole answer at once).
    A caller that sends `Accept: text/event-stream` gets the streamed form (see /stream).
    Returns 503 (reason assistant_unavailable) if the AI service is not ready.
    """
    wants_stream = "text/event-stream" in request.headers.get("accept", "")
    if wants_stream and _cold(request):
        return _warming_response(body, request, user)
    started = await _begin(body, request, user)
    if isinstance(started, JSONResponse):
        return started
    session_id, chat_history = started
    if wants_stream:
        return _stream_response(body, request, user, session_id, chat_history)
    try:
        result = await ai_service.run_query(
            body.query, chat_history=chat_history, language=body.language or "en",
            app_context=body.app_context)
        return await _complete(result, session_id, user)
    except Exception as e:
        # Log the type only; no stack trace to the client.
        logger.error("LangGraph pipeline error: %s", type(e).__name__, exc_info=True)
        # Refund unless a model call had already finished before the failure.
        return await assistant_unavailable(request, llm_called=bool(getattr(e, "llm_usage", None)))


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n"


async def stream_events(body: ChatRequest, request: Request, user: dict,
                        session_id: str, chat_history: list):
    """The SSE body: meta, status, delta..., then done (or error). Saves only on completion."""
    done = False
    progress: dict = {}
    try:
        yield sse("meta", {"session_id": session_id})
        async for ev in ai_service.run_query_stream(
                body.query, chat_history=chat_history, language=body.language or "en",
                progress=progress, app_context=body.app_context):
            if ev["type"] == "status":
                yield sse("status", {"step": ev["step"]})
            elif ev["type"] == "delta":
                yield sse("delta", {"text": ev["text"]})
            elif ev["type"] == "replace":
                # The post-check corrected the text: the client swaps it in.
                yield sse("replace", {"text": ev["text"]})
            elif ev["type"] == "final":
                try:
                    response = await _complete(ev["result"], session_id, user)
                except Exception as save_exc:
                    # The model already produced the answer: that cost is spent, no refund.
                    save_exc.llm_output = True  # type: ignore[attr-defined]
                    raise
                done = True
                yield sse("done", response.model_dump())
    except Exception as exc:
        # A broken stream: the answer was never saved. Tell the client honestly.
        logger.error("Chat stream error: %s", type(exc).__name__, exc_info=True)
        if not done:
            request.state.stream_settled = True
            refunded = await _settle_failure(request, user, exc, "error")
            yield sse("error", {"reason": "assistant_unavailable", "refunded": refunded})
    finally:
        if not done and not _settled(request):
            # The client went away mid-stream (cancelled). Settle in a detached task:
            # this one is being cancelled and its awaits would be cancelled too.
            request.state.stream_settled = True
            _detach(_settle_failure(request, user, _Cancelled(progress), "cancelled"))


class _Cancelled(Exception):
    """The client left mid-stream: carries what the worker had spent by then."""

    def __init__(self, progress: dict) -> None:
        super().__init__("cancelled")
        # Finished model calls (token counts unknown, so zeros), whether text was written and
        # whether a paid call was started (it is billed even if it never finishes).
        self.llm_usage = [{"input_tokens": 0, "output_tokens": 0, "estimated": True}
                          for _ in range(int(progress.get("llm_calls", 0)))]
        self.llm_output = bool(progress.get("llm_output"))
        self.llm_started = bool(progress.get("llm_started"))


def _settled(request: Request) -> bool:
    """True once an error event already settled quota (it clears request.state.quota)."""
    return getattr(request.state, "stream_settled", False)


KEEPALIVE_SECONDS = 10.0  # well under every proxy and client idle limit
KEEPALIVE = ": keep-alive\n\n"  # an SSE comment: clients ignore it, but it counts as bytes


def _cold(request: Request) -> bool:
    """True while the AI is still warming up (so the stream must start before it is ready)."""
    return not ai_service.ai_ready_now() and not ai_service.ai_failed()


async def warming_events(body: ChatRequest, request: Request, user: dict):
    """The SSE body for a cold start: status "starting" at once, keep-alives while the AI
    warms up, then the normal stream. If the warm-up fails, an error event (no model call was
    started, so the question is refunded)."""
    inner = None
    try:
        yield sse("status", {"step": "starting"})
        wait = asyncio.ensure_future(ai_service.ensure_ai_ready())
        try:
            while not wait.done():
                await asyncio.wait({wait}, timeout=KEEPALIVE_SECONDS)
                if not wait.done():
                    yield KEEPALIVE
            ready = wait.result() and ai_service._compiled_graph is not None
        finally:
            if not wait.done():
                wait.cancel()  # the warm-up itself is shielded and keeps running
        if not ready:
            request.state.stream_settled = True
            await refund_quota(request)
            yield sse("error", {"reason": "assistant_unavailable", "refunded": True})
            return
        session_id, chat_history = await _prepare(body, user)
        inner = stream_events(body, request, user, session_id, chat_history)
        async for chunk in inner:
            yield chunk
    finally:
        if inner is not None:
            await inner.aclose()
        elif not _settled(request):
            # Left during the warm-up: no model call was started, so the question is refunded.
            request.state.stream_settled = True
            _detach(refund_quota(request))


def _warming_response(body, request, user) -> StreamingResponse:
    return StreamingResponse(
        warming_events(body, request, user), media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


def _stream_response(body, request, user, session_id, chat_history) -> StreamingResponse:
    return StreamingResponse(
        stream_events(body, request, user, session_id, chat_history),
        media_type="text/event-stream",
        # no-transform keeps proxies (Next's rewrite, gzip) from buffering the stream.
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


@router.post("/stream", dependencies=_GUARDS)
async def chat_stream(body: ChatRequest, request: Request,
                      user: dict = Depends(require_ai_user)):
    """
    Same as POST /api/chat, but the answer is streamed as server-sent events:
    meta, status, delta (text as it is written), an optional replace (the checked text,
    when the post-check changed it), then done (the full ChatResponse) or error. Errors before the stream starts are the usual JSON 429/403/503.
    """
    if _cold(request):
        return _warming_response(body, request, user)
    started = await _begin(body, request, user)
    if isinstance(started, JSONResponse):
        return started
    session_id, chat_history = started
    return _stream_response(body, request, user, session_id, chat_history)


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
            "model": message.get("model"),
            "answer_snippet": message.get("content", "")[:300],
            "updated_at": now},
         "$setOnInsert": {"created_at": now}},
        upsert=True)
    return {"rating": body.rating, "reason": reason}
