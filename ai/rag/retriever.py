"""
RAG retriever module.
Wraps FAISS similarity search and formats retrieved context for LLM consumption.
Supports location-aware filtering when user mentions specific Colorado areas.
"""

import re
from typing import Dict, List, Optional

from langchain_core.documents import Document
from langchain_community.vectorstores import FAISS


FALLBACK_NOTE = "[Note: No trails found matching filters — showing general results]"
FALLBACK_FLAG = "filter_fallback"


def _copy(d: Document, **extra) -> Document:
    """Shallow copy with its own metadata dict (FAISS returns the stored objects)."""
    return Document(page_content=d.page_content, metadata={**d.metadata, **extra})


def _key(d: Document):
    """De-duplication key: trail_id when present, else name."""
    md = d.metadata
    return md.get("trail_id") or ("name", md.get("name"))


def _dedupe(docs: List[Document]) -> List[Document]:
    seen = set()
    out = []
    for d in docs:
        k = _key(d)
        if k not in seen:
            seen.add(k)
            out.append(d)
    return out


def retrieve_context(
    faiss_index: FAISS,
    query: str,
    top_k: int = 3,
    location_managers: Optional[List[str]] = None,
    source_filter: Optional[List[str]] = None,
    region_filter: Optional[str] = None,
) -> List[Document]:
    """
    Retrieve top-k trail documents relevant to the user query.
    If location_managers is provided, fetch extra candidates and filter
    to prioritize trails from those managers.
    If source_filter/region_filter provided, pre-filter FAISS candidates
    to only matching docs before ranking.
    Returned documents are copies; the shared index is never modified.
    """
    return [_copy(d) for d in _retrieve_context(
        faiss_index, query, top_k, location_managers, source_filter, region_filter)]


def _retrieve_context(faiss_index, query, top_k, location_managers, source_filter, region_filter):
    # --- source/region pre-filtering path ---
    if source_filter or region_filter:
        pool_size = min(top_k * 40, 300)
        candidates = faiss_index.similarity_search(query, k=pool_size)
        filtered = []
        for d in candidates:
            if source_filter and d.metadata.get("source") not in source_filter:
                continue
            if region_filter and d.metadata.get("region") != region_filter:
                continue
            filtered.append(d)
        if len(filtered) >= top_k:
            return filtered[:top_k]
        # Fallback: if filters reduce to 0, return unfiltered + note
        if not filtered:
            fallback = faiss_index.similarity_search(query, k=top_k)
            if fallback:
                # Copy: the docs belong to the shared docstore and must never be mutated.
                # The note travels as metadata and is rendered by the context formatters.
                fallback = [_copy(d) for d in fallback]
                fallback[0].metadata[FALLBACK_FLAG] = True
            return fallback
        # Partial match — return what we have
        return filtered[:top_k]

    # --- location_managers path (existing behavior, unchanged) ---
    if location_managers:
        from ai.services.geography import MANAGER_REGIONS, LOCATION_ALIASES
        import re

        # Step 1: Strip the location keyword from the query to avoid
        # FAISS matching trail names like "Rocky Gulch" for "Rocky Mountains"
        activity_query = query
        for keyword in sorted(LOCATION_ALIASES.keys(), key=len, reverse=True):
            activity_query = re.sub(
                re.escape(keyword), "", activity_query, flags=re.IGNORECASE
            ).strip()
        if len(activity_query) < 10:
            activity_query = "good hiking trail moderate"

        # Step 2: Build region-focused search queries
        region_descs = []
        for m in location_managers:
            r = MANAGER_REGIONS.get(m)
            if r:
                region_descs.append(f"near {r[1]}")
        region_suffix = " ".join(region_descs[:3])
        region_query = f"{activity_query} {region_suffix}"

        # Step 3: Search with region-enriched query, large pool, filter by manager
        candidates = faiss_index.similarity_search(region_query, k=min(top_k * 30, 200))
        matched = _dedupe([d for d in candidates if d.metadata.get("manager") in location_managers])
        if len(matched) >= top_k:
            return matched[:top_k]

        # Step 4: Also try activity-only query with filtering
        candidates2 = faiss_index.similarity_search(activity_query, k=min(top_k * 30, 200))
        for d in candidates2:
            if d.metadata.get("manager") in location_managers:
                if _key(d) not in {_key(m) for m in matched}:
                    matched.append(d)
        if len(matched) >= top_k:
            return matched[:top_k]

        # Step 5: If still not enough, fill with best activity matches
        if matched:
            remaining = top_k - len(matched)
            seen = {_key(m) for m in matched}
            others = _dedupe([d for d in candidates2 if _key(d) not in seen])
            matched.extend(others[:remaining])
            return matched[:top_k]

        return candidates2[:top_k]

    return faiss_index.similarity_search(query, k=top_k)


_GEO_CACHE: dict = {}


def _trail_points(index: FAISS) -> list:
    """(trail_id, lat, lng) for every doc with coordinates; cached per index object."""
    key = id(index)
    cached = _GEO_CACHE.get(key)
    if cached is not None and cached[0] is index:
        return cached[1]
    points = []
    for d in index.docstore._dict.values():
        md = d.metadata
        lat, lng = md.get("lat"), md.get("lng")
        if lat is None or lng is None:
            continue
        points.append((md.get("trail_id") or ("name", md.get("name")), lat, lng))
    _GEO_CACHE[key] = (index, points)
    return points


def retrieve_near(
    index: FAISS,
    query: str,
    center,
    radius_mi: float = 25,
    pool: int = 50,
    top_k: int = 3,
    filters: Optional[dict] = None,
    place_name: Optional[str] = None,
) -> List[Document]:
    """
    Retrieve trails within radius_mi of center=(lat, lng), ranked by
    0.7 * relevance + 0.3 * proximity. Widens to 2x radius once if nothing is
    found. Returns [] when nothing is nearby. Docs get metadata
    distance_from_place_mi and place_radius_mi.
    """
    from ai.services.geocode import haversine_mi

    filters = filters or {}
    source_filter = filters.get("source_filter")
    region_filter = filters.get("region_filter")
    points = _trail_points(index)

    def near(r):
        out = {}
        for tid, lat, lng in points:
            dist = haversine_mi(center[0], center[1], lat, lng)
            if dist <= r:
                out[tid] = dist
        return out

    radius = radius_mi
    near_ids = near(radius)
    if not near_ids:
        radius = radius_mi * 2
        near_ids = near(radius)
    if not near_ids:
        return []

    def md_ok(md):
        tid = md.get("trail_id") or ("name", md.get("name"))
        if tid not in near_ids:
            return False
        if source_filter and md.get("source") not in source_filter:
            return False
        if region_filter and md.get("region") != region_filter:
            return False
        return True

    results = index.similarity_search_with_score(
        query, k=pool, filter=md_ok, fetch_k=index.index.ntotal
    )
    seen = set()
    cands = []
    for doc, _score in results:
        k = _key(doc)
        if k in seen:
            continue
        seen.add(k)
        cands.append(doc)
    if not cands:
        return []

    n = len(cands)
    scored = []
    for rank, doc in enumerate(cands):
        dist = near_ids[_key(doc)]
        relevance = 1 - rank / n
        proximity = max(0.0, 1 - dist / radius)
        scored.append((0.7 * relevance + 0.3 * proximity, doc, dist))
    scored.sort(key=lambda t: t[0], reverse=True)

    out = []
    for _s, doc, dist in scored[:top_k]:
        out.append(_copy(
            doc,
            distance_from_place_mi=round(dist, 1),
            place_radius_mi=radius,
            place_name=place_name,
        ))
    return out


_LENGTH_TOKEN = re.compile(r"(?<![\w.])\d+(?:\.\d+)?\s?mi\b\s*", re.I)
_GAIN_TOKEN = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?\s?ft elevation\b\s*", re.I)


def strip_hidden_numbers(text: str, hidden) -> str:
    """Remove the index text tokens the indexer writes ("0.1mi", "450ft elevation") for hidden fields."""
    hidden = hidden or []
    if "length" in hidden:
        text = _LENGTH_TOKEN.sub("", text)
    if "elevation" in hidden:
        text = _GAIN_TOKEN.sub("", text)
    return text.strip()


def mask_hidden_docs(documents: List[Document], hidden_by_id: Dict[str, List[str]]) -> List[Document]:
    """Copies of the documents whose trail has hidden length/elevation: those metadata numbers are
    None, the "0.1mi" / "450ft elevation" tokens are cut from page_content, and metadata.hidden_fields
    carries the list. Other documents are returned as they are (the index is never changed)."""
    out = []
    for d in documents:
        hid = [f for f in (hidden_by_id.get(d.metadata.get("trail_id")) or [])]
        if not hid:
            out.append(d)
            continue
        md = {**d.metadata, "hidden_fields": hid}
        if "length" in hid:
            md["distance_miles"] = None
        if "elevation" in hid:
            md["elevation_gain_ft"] = None
        out.append(Document(page_content=strip_hidden_numbers(d.page_content or "", hid), metadata=md))
    return out


def format_context(documents: List[Document]) -> str:
    """
    Format retrieved documents into a single context string
    suitable for injection into an LLM prompt.
    """
    if not documents:
        return "No relevant trail information found."

    sections = []
    if any(d.metadata.get(FALLBACK_FLAG) for d in documents):
        sections.append(FALLBACK_NOTE)
    for i, doc in enumerate(documents, 1):
        meta = doc.metadata
        header = f"Trail {i}: {meta.get('name', 'Unknown')}"
        # Source / Manager / Region — only include if non-null
        source_line = ""
        src = meta.get("source")
        mgr = meta.get("manager")
        rgn = meta.get("region")
        parts = []
        if src:
            parts.append(f"Source: {src}")
        if mgr:
            parts.append(f"Manager: {mgr}")
        if rgn:
            parts.append(f"Region: {rgn}")
        if parts:
            source_line = "  " + " | ".join(parts)
        location = f"  Location: {meta.get('location', 'N/A')}"
        dist_mi = meta.get("distance_from_place_mi")
        if dist_mi is not None and meta.get("place_name"):
            location = f"  Location: {dist_mi:g} mi from {meta['place_name']} ({meta.get('location', 'N/A')})"
        nearby = meta.get("nearby_city")
        if nearby:
            location += f" (near {nearby})"
        difficulty = f"  Difficulty: {meta.get('difficulty', 'N/A')}"
        hid = meta.get("hidden_fields") or []
        distance = ("  Distance: not reliable for this trail" if "length" in hid
                    else f"  Distance: {meta.get('distance_miles', 'N/A')} miles")
        elevation = ("  Elevation Gain: not reliable for this trail" if "elevation" in hid
                     else f"  Elevation Gain: {meta.get('elevation_gain_ft', 'N/A')} ft")
        detail = f"  Details: {strip_hidden_numbers(doc.page_content.split('User reviews:', 1)[0].strip(), hid)}"
        lines = [header]
        if source_line:
            lines.append(source_line)
        lines.extend([location, difficulty, distance, elevation, detail])
        sections.append("\n".join(lines))

    return "\n\n".join(sections)


_ID_CACHE: dict = {}


def docs_for_ids(index: FAISS, trail_ids: List[str]) -> List[Document]:
    """The indexed documents for these trail ids, in the order given (no embedding call).

    Unknown ids are skipped. The id map is cached per index object.
    """
    key = id(index)
    cached = _ID_CACHE.get(key)
    if cached is None or cached[0] is not index:
        by_id = {}
        docstore = getattr(getattr(index, "docstore", None), "_dict", None) or {}
        for d in docstore.values():
            tid = d.metadata.get("trail_id")
            if tid:
                by_id[tid] = d
        cached = (index, by_id)
        _ID_CACHE[key] = cached
    return [_copy(cached[1][t]) for t in trail_ids if t in cached[1]]
