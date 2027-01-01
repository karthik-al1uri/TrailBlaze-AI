"""Health check endpoint."""

import asyncio
import os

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
@router.get("/api/health", include_in_schema=False)  # same handler; reachable through the Vercel /api rewrite
async def health_check():
    """Report mongo, FAISS index and graph state; 503 when degraded."""
    mongo = await _mongo_status()
    state = ai_service._ai_state
    index = ai_service._faiss_index
    index_loaded = index is not None
    vectors = int(index.index.ntotal) if index_loaded else None
    mongo_ok = mongo == "ok"
    if mongo_ok and index_loaded:
        status, code = "healthy", 200
    elif mongo_ok and state == "loading":
        status, code = "starting", 200
    else:
        status, code = "degraded", 503
    index_body = {"loaded": index_loaded, "vectors": vectors, "state": state}
    if ai_service._ai_error:
        index_body["error"] = ai_service._ai_error
    body = {
        "status": status,
        "app": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "mongo": mongo,
        "index": index_body,
        "graph": ai_service._compiled_graph is not None,
    }
    return JSONResponse(body, status_code=code)


def _model_config() -> dict:
    """Which model settings are present. Names and booleans only, never values."""
    # The chat model has a code default (ai/llm_config.py), so it is not a required setting here.
    return {
        "OPENAI_API_KEY": bool(settings.OPENAI_API_KEY),
        "OPENAI_EMBEDDING_MODEL": bool(settings.OPENAI_EMBEDDING_MODEL),
    }


def _index_and_search_check(index) -> tuple[dict, dict]:
    """(index check, search check). Sample search uses a vector stored in the index
    itself (reconstruct), so no embedding call is made and nothing is paid."""
    ntotal = int(index.index.ntotal)
    docs = len(index.index_to_docstore_id)
    expected_env = os.environ.get("EXPECTED_INDEX_VECTORS", "").strip()
    expected = int(expected_env) if expected_env.isdigit() else docs
    idx = {"ok": ntotal > 0 and ntotal == expected and ntotal == docs,
           "vectors": ntotal, "expected": expected,
           "expected_from": "EXPECTED_INDEX_VECTORS" if expected_env.isdigit() else "index_metadata"}
    try:
        hits = index.similarity_search_by_vector(index.index.reconstruct(0).tolist(), k=3)
        search = {"ok": len(hits) > 0 and all(h.metadata.get("name") for h in hits),
                  "results": len(hits), "embedding_call": False}
    except Exception as exc:
        search = {"ok": False, "error": type(exc).__name__, "embedding_call": False}
    return idx, search


@router.get("/api/health/deep")
async def deep_health_check():
    """Deeper checks for uptime checks and the smoke test: 200 when all pass, else 503.

    No paid calls: the sample search reuses a stored index vector. No secrets in the body.
    """
    checks: dict = {}
    mongo = await _mongo_status()
    db_ok = mongo == "ok"
    if db_ok:
        try:
            trail = await asyncio.wait_for(get_db().trails.find_one({}, {"_id": 1}),
                                           timeout=MONGO_PING_TIMEOUT_S)
            db_ok = trail is not None
            checks["database"] = {"ok": db_ok, "query": "trails.find_one"}
        except Exception as exc:
            db_ok = False
            checks["database"] = {"ok": False, "error": type(exc).__name__}
    else:
        checks["database"] = {"ok": False, "error": mongo}

    index = ai_service._faiss_index
    starting = index is None and ai_service._ai_state == "loading"
    if index is not None:
        try:
            checks["index"], checks["search"] = _index_and_search_check(index)
        except Exception as exc:
            checks["index"] = {"ok": False, "error": type(exc).__name__}
            checks["search"] = {"ok": False, "skipped": "index unreadable"}
    elif starting:
        checks["index"] = {"ok": True, "state": "loading"}
        checks["search"] = {"ok": True, "skipped": "index still loading"}
    else:
        checks["index"] = {"ok": False, "state": ai_service._ai_state}
        checks["search"] = {"ok": False, "skipped": "no index loaded"}

    config = _model_config()
    checks["model_config"] = {"ok": all(config.values()), "present": config}

    ok = all(c["ok"] for c in checks.values())
    body = {"status": ("starting" if starting and ok else "healthy") if ok else "degraded",
            "version": settings.APP_VERSION, "checks": checks}
    return JSONResponse(body, status_code=200 if ok else 503)
