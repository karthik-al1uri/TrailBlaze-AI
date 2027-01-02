"""
Trail similarity — returns trails similar to a given trail using FAISS vector search.
"""

import logging
from fastapi import APIRouter, Depends, Request
from backend.app.database import get_db
from backend.app.services.rate_limit import llm_rate_limit
from backend.app.services.unavailable import assistant_unavailable
from backend.app.services.trail_lookup import resolve_trail

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/trails", tags=["similar"])


@router.get("/similar/{trail_ref:path}", dependencies=[Depends(llm_rate_limit("auto"))])
async def get_similar_trails(trail_ref: str, request: Request, limit: int = 5):
    """Return trails similar to the given trail using FAISS vector similarity."""
    from backend.app.services import ai_service

    await ai_service.ensure_ai_ready()
    _faiss_index = ai_service._faiss_index
    if _faiss_index is None:
        return await assistant_unavailable(request)

    # Resolve first so the query text uses the trail's name, not an id.
    db = get_db()
    self_trail = await resolve_trail(db, trail_ref, {"_id": 0, "trail_id": 1, "name": 1})
    self_id = self_trail.get("trail_id") if self_trail else None
    trail_name = self_trail["name"] if self_trail else trail_ref
    try:
        docs = _faiss_index.similarity_search(
            f"trail similar to {trail_name} Colorado hiking",
            k=limit + 2,
        )
    except Exception as e:
        logger.warning("FAISS similarity search failed: %s", type(e).__name__)
        return await assistant_unavailable(request, llm_called=True)

    results = []
    seen = set()
    for doc in docs:
        meta_id = doc.metadata.get("trail_id")
        name = doc.metadata.get("name", "")
        if not name and not meta_id:
            continue
        if meta_id:
            if meta_id == self_id or meta_id in seen:
                continue
            if not self_id and name.lower() == trail_name.lower():
                continue
            seen.add(meta_id)
            trail = await db.trails.find_one({"trail_id": meta_id}, {"_id": 0})
        else:
            # FAISS metadata has no trail_id yet (task 1d): resolve by name + source.
            if name.lower() == trail_name.lower() or name in seen:
                continue
            seen.add(name)
            flt = {"name": name}
            if doc.metadata.get("source"):
                flt["source"] = doc.metadata["source"]
            trail = await db.trails.find_one(flt, {"_id": 0})
        if trail:
            results.append({
                "trail_id": trail.get("trail_id"),
                "source": trail.get("source"),
                "name": trail.get("name"),
                "difficulty": trail.get("difficulty"),
                "length_miles": trail.get("length_miles"),
                "elevation_gain_ft": trail.get("elevation_gain_ft"),
                "nearby_city": trail.get("nearby_city"),
                "location": trail.get("location"),
                "trailblaze_score": trail.get("trailblaze_score"),
                "surface": trail.get("surface"),
            })
        if len(results) >= limit:
            break

    # Low-confidence trails lose their length / elevation numbers here too (same rules as /api/trails).
    from backend.app.services import trail_metrics as tm
    ms = await tm.metrics_by_id(db, [r["trail_id"] for r in results])
    for r in results:
        tm.apply_quality(r, ms.get(r["trail_id"]))
    return {"trail_id": self_id, "trail_name": trail_name, "similar_trails": results}
