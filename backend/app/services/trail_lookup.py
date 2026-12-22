"""Resolve trail references (stable trail_id or legacy name) and look up locations.

Trail names are not unique across sources, so new links use a `trail_id`
(`cotrex:<id>`, `usfs:...`, `osm:...`, `nps:...`). Old links carry a name; those
still work through `resolve_trail`.
"""

import re
from typing import Dict, Iterable, List, Optional

_TRAIL_ID_RE = re.compile(r"^(cotrex|usfs|osm|nps):")

# Legacy behaviour for a name shared by several sources: COTREX wins, then NPS,
# USFS and OSM. The DB stores NPS/OSM/USFS uppercase, so compare lowercased. Documents without a source count as COTREX.
SOURCE_PRIORITY = ["cotrex", "nps", "usfs", "osm"]


def is_trail_id(ref: Optional[str]) -> bool:
    return bool(ref) and _TRAIL_ID_RE.match(ref) is not None


def _rank(doc: dict) -> tuple:
    src = (doc.get("source") or "cotrex").lower()
    idx = SOURCE_PRIORITY.index(src) if src in SOURCE_PRIORITY else len(SOURCE_PRIORITY)
    return (idx, str(doc.get("trail_id") or ""))


def _pick(docs: List[dict]) -> Optional[dict]:
    return min(docs, key=_rank) if docs else None


async def find_by_trail_id(db, trail_id: str, projection: Optional[dict] = None) -> Optional[dict]:
    """Exact trail_id match, else a trail that used `trail_id` earlier (legacy_trail_ids).

    When an alias was used the returned doc also carries `resolved_from` (the
    old id); it is added after the query, so any projection works.
    """
    proj = projection if projection is not None else {"_id": 0}
    doc = await db.trails.find_one({"trail_id": trail_id}, proj)
    if doc is not None:
        return doc
    doc = await db.trails.find_one({"legacy_trail_ids": trail_id}, proj)
    if doc is not None:
        doc["resolved_from"] = trail_id
    return doc


async def resolve_trail(db, ref: str, projection: Optional[dict] = None) -> Optional[dict]:
    """Return the trail doc for a trail_id or a name, or None."""
    proj = projection if projection is not None else {"_id": 0}
    if is_trail_id(ref):
        return await find_by_trail_id(db, ref, proj)
    docs = await db.trails.find({"name": ref}, proj).to_list(length=50)
    if not docs:
        docs = await db.trails.find(
            {"name": {"$regex": f"^{re.escape(ref)}$", "$options": "i"}}, proj
        ).to_list(length=50)
    return _pick(docs)


async def location_for(db, trail_id: Optional[str]) -> Optional[dict]:
    if not trail_id:
        return None
    return await db.trail_locations.find_one({"trail_id": trail_id}, {"_id": 0})


async def locations_for(db, ids: Iterable[str]) -> Dict[str, dict]:
    ids = [i for i in ids if i]
    if not ids:
        return {}
    docs = await db.trail_locations.find(
        {"trail_id": {"$in": ids}}, {"_id": 0}
    ).to_list(length=len(ids))
    return {d["trail_id"]: d for d in docs}


async def trail_ref_filter(db, ref: str, name_field: str = "trail_name") -> dict:
    """Mongo filter for reviews/conditions/photos of a trail_id or name.

    Matches docs tagged with the trail_id plus legacy docs that only have the name.
    """
    trail = await resolve_trail(db, ref, {"_id": 0, "trail_id": 1, "name": 1})
    if trail is None:
        return {name_field: ref, "trail_id": {"$exists": False}} if is_trail_id(ref) else {name_field: ref}
    tid = trail.get("trail_id")
    name = trail.get("name") or ref
    if not tid:
        return {name_field: name}
    return {"$or": [
        {"trail_id": tid},
        {name_field: name, "trail_id": {"$exists": False}},
    ]}
