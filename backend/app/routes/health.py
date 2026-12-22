"""Health check endpoint."""

import asyncio

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services import ai_service

router = APIRouter(tags=["health"])

MONGO_PING_TIMEOUT_S = 2.0


async def _mongo_status() -> str:
    try:
        await asyncio.wait_for(get_db().command("ping"), timeout=MONGO_PING_TIMEOUT_S)
        return "ok"
    except Exception as exc:  # report the error class only
        return type(exc).__name__


@router.get("/health")
async def health_check():
    """Report mongo, FAISS index and graph state; 503 when degraded."""
    mongo = await _mongo_status()
    index = ai_service._faiss_index
    index_loaded = index is not None
    vectors = int(index.index.ntotal) if index_loaded else None
    healthy = mongo == "ok" and index_loaded
    body = {
        "status": "healthy" if healthy else "degraded",
        "app": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "mongo": mongo,
        "index": {"loaded": index_loaded, "vectors": vectors},
        "graph": ai_service._compiled_graph is not None,
    }
    return JSONResponse(body, status_code=200 if healthy else 503)
