"""Uniform 503 for AI routes when the assistant cannot answer."""

from fastapi import Request
from fastapi.responses import JSONResponse

from backend.app.services.rate_limit import refund_quota

DETAIL = "The assistant is unavailable right now. Please try again in a minute."


async def assistant_unavailable(request: Request, llm_called: bool = False) -> JSONResponse:
    """Return the 503 body; refund the quota unless the LLM was already called."""
    if not llm_called:
        await refund_quota(request)
    return JSONResponse(
        status_code=503,
        content={"detail": DETAIL, "reason": "assistant_unavailable"},
    )
