"""Warm-up endpoint: lets the frontend wake the AI stack on page load.

No LLM/OpenAI call, no DB access, and deliberately not rate limited.
"""

import time

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from backend.app.services import ai_service

router = APIRouter(tags=["warmup"])

# Hold the request open while the stack loads: Cloud Run gives CPU only during requests, so a
# background load between requests is throttled (measured 180 s for imports on revision 00013).
# Stays under the 60 s Cloud Run request timeout; the frontend waits a little longer (api.ts).
WARMUP_TIMEOUT_S = 50


@router.get("/api/warmup")
async def warmup():
    """Wait (up to WARMUP_TIMEOUT_S) for the AI warm-up and report its state."""
    start = time.perf_counter()
    ready = await ai_service.ensure_ai_ready(timeout=WARMUP_TIMEOUT_S)
    body = {
        "state": ai_service._ai_state,
        "ready": ready,
        "waited_ms": int((time.perf_counter() - start) * 1000),
    }
    if ai_service._ai_state == "failed" and ai_service._ai_error:
        body["error"] = ai_service._ai_error
    return JSONResponse(body, headers={"Cache-Control": "no-store"})
