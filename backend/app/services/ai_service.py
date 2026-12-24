"""
AI Service — connects the backend to the LangGraph pipeline.
Loads a pre-built FAISS index from disk and runs queries
through the full LangGraph orchestration (router → retriever → weather → synthesizer).
"""

import asyncio
import contextvars
import os
import logging
import time
from pathlib import Path
from typing import Dict, Any, Optional, List

# NOTE: the heavy AI stack (langchain*, langgraph, openai, faiss, numpy and the
# ai.langgraph / ai.quality_checks packages) is imported lazily inside the
# functions that need it, so importing this module (and backend.app.main) stays
# cheap and uvicorn can start serving immediately.

logger = logging.getLogger(__name__)

# Module-level singletons (initialized at startup)
# Repository root (backend/app/services/ai_service.py -> repo root), independent of CWD
_REPO_ROOT = Path(__file__).resolve().parents[3]
_INDEX_DIR = _REPO_ROOT / "ai" / "index"

_faiss_index: Optional[Any] = None
_compiled_graph = None

# Warm-up state: "idle" | "loading" | "ready" | "failed"
_ai_state: str = "idle"
_ai_error: Optional[str] = None  # exception type name only
_ai_task: Optional["asyncio.Task"] = None


def _get_embeddings():
    """Return OpenAI embeddings instance."""
    from langchain_openai import OpenAIEmbeddings

    model = os.getenv("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
    return OpenAIEmbeddings(model=model)


def _trail_to_text(trail: Dict[str, Any]) -> str:
    """Convert a MongoDB trail document into embedding text with geographic region."""
    from ai.services.geography import get_region_text

    parts = []
    name = trail.get("name", "Unknown Trail")
    manager = trail.get("manager", "")
    region_text = get_region_text(manager)
    parts.append(f"{name} is a Colorado trail. {region_text}")

    if trail.get("trail_type"):
        parts.append(f"Trail type: {trail['trail_type']}.")
    if trail.get("surface"):
        parts.append(f"Surface: {trail['surface']}.")

    difficulty = trail.get("difficulty", "unknown")
    parts.append(f"Difficulty: {difficulty}.")

    if trail.get("length_miles"):
        parts.append(f"Length: {trail['length_miles']} miles.")
    if trail.get("elevation_gain_ft"):
        parts.append(f"Elevation gain: {trail['elevation_gain_ft']} ft.")
    if trail.get("min_elevation_ft") and trail.get("max_elevation_ft"):
        parts.append(f"Elevation range: {trail['min_elevation_ft']} ft to {trail['max_elevation_ft']} ft.")

    if trail.get("hiking") is not None:
        parts.append(f"Hiking: {'yes' if trail['hiking'] else 'no'}.")
    if trail.get("bike") is not None:
        parts.append(f"Biking: {'yes' if trail['bike'] else 'no'}.")
    if trail.get("dogs"):
        parts.append(f"Dogs: {trail['dogs']}.")
    if manager:
        parts.append(f"Managed by: {manager}.")

    reviews = trail.get("reviews", [])
    if reviews:
        parts.append("User reviews:")
        for r in reviews[:3]:
            if isinstance(r, dict):
                parts.append(f"  - {r.get('text', '')}")
            else:
                parts.append(f"  - {r}")

    return " ".join(parts)


def _trail_to_document(trail: Dict[str, Any]):
    """Convert a MongoDB trail dict to a LangChain Document."""
    from langchain_core.documents import Document
    from ai.services.geography import get_region_for_manager

    text = _trail_to_text(trail)
    manager = trail.get("manager", "")
    region = get_region_for_manager(manager)
    metadata = {
        "name": trail.get("name", "Unknown"),
        "location": region[0] if region else trail.get("region") or trail.get("manager", "Colorado"),
        "nearby_city": region[1] if region else "",
        "lat": region[2] if region else None,
        "lng": region[3] if region else None,
        "difficulty": trail.get("difficulty", "unknown"),
        "distance_miles": trail.get("length_miles"),
        "elevation_gain_ft": trail.get("elevation_gain_ft"),
        "cotrex_fid": trail.get("cotrex_fid"),
        "hiking": trail.get("hiking"),
        "bike": trail.get("bike"),
        "dogs": trail.get("dogs"),
        "manager": manager,
        "source": trail.get("source"),
        "region": trail.get("region"),
    }
    return Document(page_content=text, metadata=metadata)


def _initialize_ai_sync() -> None:
    """Load the pre-built FAISS index from disk and compile LangGraph (blocking)."""
    global _faiss_index, _compiled_graph, _ai_state, _ai_error

    _ai_state = "loading"
    _ai_error = None
    t0 = time.perf_counter()
    try:
        from langchain_community.vectorstores import FAISS
        from ai.langgraph.graph import build_graph
        t_imports = time.perf_counter()
        t_embed = t_imports

        # Load pre-built FAISS index from disk — never rebuild automatically
        faiss_dir = str(_INDEX_DIR)
        if os.path.exists(os.path.join(faiss_dir, "index.faiss")):
            embeddings = _get_embeddings()
            t_embed = time.perf_counter()
            _faiss_index = FAISS.load_local(
                faiss_dir, embeddings, allow_dangerous_deserialization=True
            )
            logger.info(f"FAISS index loaded from {faiss_dir}")
        else:
            logger.warning("FAISS index files not found. Run: python -m ai.rag.rebuild_index")

        t_faiss = time.perf_counter()
        logger.info("Compiling LangGraph...")
        _compiled_graph = build_graph(_faiss_index)
        t_graph = time.perf_counter()
        # WARNING level so it shows on Cloud Run without any logging config.
        logger.warning(
            "ai_warmup_timing imports=%.2fs embeddings=%.2fs faiss=%.2fs graph=%.2fs total=%.2fs",
            t_imports - t0, t_embed - t_imports, t_faiss - t_embed,
            t_graph - t_faiss, t_graph - t0,
        )
        logger.info("LangGraph compiled. AI service ready.")
    except BaseException as exc:
        _ai_state = "failed"
        _ai_error = type(exc).__name__
        raise
    _ai_state = "ready"


async def initialize_ai():
    """Initialize the AI stack in a worker thread (awaitable; raises on failure)."""
    await asyncio.to_thread(_initialize_ai_sync)


async def _warmup() -> None:
    try:
        await initialize_ai()
        logger.info("AI service initialized successfully.")
    except asyncio.CancelledError:
        raise
    except Exception as e:
        logger.warning(
            f"AI service init failed ({type(e).__name__}); AI routes will return 503."
        )


def start_ai_warmup() -> "asyncio.Task":
    """Start the background AI init once (idempotent) and return its task."""
    global _ai_task, _ai_state
    loop = asyncio.get_running_loop()
    if _ai_task is not None and _ai_task.get_loop() is loop and not _ai_task.cancelled():
        return _ai_task
    _ai_state = "loading"
    _ai_task = loop.create_task(_warmup())
    return _ai_task


async def ensure_ai_ready(timeout: float = 45) -> bool:
    """Wait (up to timeout seconds) for the AI init; True if the graph is ready."""
    if _ai_state == "ready" and _compiled_graph is not None:
        return True
    if _ai_state == "failed":
        return False
    task = start_ai_warmup()
    try:
        await asyncio.wait_for(asyncio.shield(task), timeout=timeout)
    except asyncio.TimeoutError:
        logger.warning("Timed out waiting for AI warm-up.")
    return _ai_state == "ready" and _compiled_graph is not None


async def stop_ai_warmup() -> None:
    """Cancel an in-flight warm-up task (shutdown)."""
    global _ai_task
    task, _ai_task = _ai_task, None
    if task is not None and not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


def reset_ai_state() -> None:
    """Forget all AI state (used by tests)."""
    global _faiss_index, _compiled_graph, _ai_state, _ai_error, _ai_task
    _faiss_index = None
    _compiled_graph = None
    _ai_state = "idle"
    _ai_error = None
    _ai_task = None


async def run_query(
    user_query: str,
    chat_history: Optional[List[Dict[str, str]]] = None,
    language: str = "en",
) -> Dict[str, Any]:
    """
    Run a user query through the full LangGraph pipeline.
    Returns the result state dict with answer, route, retrieved_docs, etc.
    Runs the synchronous LangGraph invoke in a thread to avoid blocking the event loop.
    """
    if _compiled_graph is None:
        raise RuntimeError("AI service not initialized. Call initialize_ai() first.")

    initial_state = {
        "user_query": user_query,
        "chat_history": chat_history or [],
        "route": None,
        "retrieved_docs": [],
        "trail_context": "",
        "weather_context": "",
        "source_filter": None,
        "region_filter": None,
        "place_name": None,
        "place_coords": None,
        "place_radius_mi": None,
        "place_no_nearby": False,
        "answer": "",
        "language": language,
    }

    from ai.langgraph.agents import usage_sink

    # run_in_executor does not carry contextvars; run the graph in a copied
    # context that holds the usage sink, then attach what it collected.
    sink: List[Dict[str, Any]] = []
    ctx = contextvars.copy_context()
    ctx.run(usage_sink.set, sink)
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(
        None, ctx.run, _compiled_graph.invoke, initial_state)
    result["llm_usage"] = sink
    return result


def extract_trail_references(result: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Extract trail references from LangGraph result for the API response."""
    refs = []
    for doc in result.get("retrieved_docs", []):
        meta = doc.metadata
        refs.append({
            "trail_id": meta.get("trail_id"),
            "source": meta.get("source"),
            "name": meta.get("name", "Unknown"),
            "difficulty": meta.get("difficulty"),
            "length_miles": meta.get("distance_miles"),
            "location": meta.get("location", ""),
            "nearby_city": meta.get("nearby_city", ""),
            "distance_from_place_mi": meta.get("distance_from_place_mi"),
        })
    return refs


def run_quality_checks(result: Dict[str, Any]) -> Dict[str, Any]:
    """Run RAG quality checks on the pipeline output."""
    try:
        from ai.quality_checks.rag_quality import run_all_checks

        return run_all_checks(
            query=result.get("user_query", ""),
            documents=result.get("retrieved_docs", []),
            trail_context=result.get("trail_context", ""),
            answer=result.get("answer", ""),
        )
    except Exception as e:
        logger.warning(f"Quality check failed: {e}")
        return {"overall_passed": False, "error": str(e)}
