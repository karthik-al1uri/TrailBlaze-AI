"""
Rebuild the FAISS vector index from all trails in MongoDB.

Loads every trail document, builds embedding text, calls OpenAI
text-embedding-3-small in batches, and saves a LangChain-compatible
FAISS index to ai/index/.

Usage:
    python ai/rag/rebuild_index.py            # full rebuild
    python ai/rag/rebuild_index.py --source NPS  # only NPS trails (merge)
    python -m ai.rag.rebuild_index --dry-run     # summary only, no OpenAI, no writes

Every trail must have a trail_id (the migration guarantees one); it is stored in
document metadata. Coordinates come from the trail_locations collection, joined
by trail_id. A trail's own lat/lng wins over trail_locations.

Stage 4.5a overlay: the corrections live in the trail_metrics collection (manager_fix,
length_mi, elevation_gain_ft, region, location_fix, exclude_from_map). They are applied with
backend.app.services.trail_metrics.apply_quality (the same function the API uses; that module
only imports math/typing), so the document text and metadata carry the corrected values.
Trails with exclude_from_map are left out of the index.
"""

import argparse
import logging
import os
import sys
import time
from typing import Any, Dict, List, Optional, Tuple

from dotenv import load_dotenv

_env_path = os.path.join(os.path.dirname(__file__), "..", "..", ".env")

from langchain_core.documents import Document
from langchain_openai import OpenAIEmbeddings
from langchain_community.vectorstores import FAISS
from pymongo import MongoClient

from backend.app.services.trail_metrics import apply_quality

logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

INDEX_DIR = os.path.join(os.path.dirname(__file__), "..", "index")


def _get_embeddings() -> OpenAIEmbeddings:
    model = os.getenv("OPENAI_EMBEDDING_MODEL", "text-embedding-3-small")
    return OpenAIEmbeddings(model=model)


def _trail_to_text(trail: Dict[str, Any]) -> str:
    """Build embedding input string from trail fields."""
    parts = []
    name = trail.get("name", "")
    if name:
        parts.append(name)
    difficulty = trail.get("difficulty")
    if difficulty:
        parts.append(difficulty)
    region = trail.get("region")
    if region:
        parts.append(region)
    manager = trail.get("manager")
    if manager:
        parts.append(manager)
    surface = trail.get("surface")
    if surface:
        parts.append(surface)
    length = trail.get("length_miles")
    if length:
        parts.append(f"{length}mi")
    elevation = trail.get("elevation_gain_ft")
    if elevation:
        parts.append(f"{elevation}ft elevation")
    # Add activity flags
    if trail.get("hiking"):
        parts.append("hiking")
    if trail.get("bike"):
        parts.append("biking")
    dogs = trail.get("dogs")
    if dogs and dogs != "unknown":
        parts.append(f"dogs {dogs}")
    # Add reviews if present
    reviews = trail.get("reviews", [])
    for r in reviews[:2]:
        if isinstance(r, dict) and r.get("text"):
            parts.append(r["text"][:200])
        elif isinstance(r, str):
            parts.append(r[:200])
    return " ".join(parts)


OUTCOME_OWN = "own"
OUTCOME_LOCATION = "location"
OUTCOME_NONE = "no_location"

# trail_id -> (lat, lng, method)
Locations = Dict[str, Tuple[Any, Any, Optional[str]]]


def build_location_lookup(location_docs) -> Locations:
    """Map trail_id -> (lat, lng, method) from trail_locations rows."""
    lookup: Locations = {}
    for loc in location_docs:
        tid = loc.get("trail_id")
        if tid:
            lookup[tid] = (loc.get("lat"), loc.get("lng"), loc.get("method"))
    return lookup


def require_trail_id(trail: Dict[str, Any]) -> str:
    tid = trail.get("trail_id")
    if not tid:
        raise ValueError(
            f"Trail without trail_id: {trail.get('name')!r} ({trail.get('source')}). "
            "Run the trail_id migration first.")
    return tid


def build_metrics_lookup(metric_docs) -> Dict[str, Dict[str, Any]]:
    """Map trail_id -> trail_metrics doc."""
    return {d["trail_id"]: d for d in metric_docs if d.get("trail_id")}


def apply_overlay(trails, metrics: Dict[str, Dict[str, Any]]):
    """Apply the trail_metrics corrections; drop trails excluded from the map.

    Returns (kept_trails, excluded_count). The trail dicts are corrected in place (manager,
    length_miles, elevation_gain_ft, region), exactly as the API does.
    """
    kept, excluded = [], 0
    for t in trails:
        m = metrics.get(t.get("trail_id"))
        if m and m.get("exclude_from_map"):
            excluded += 1
            continue
        apply_quality(t, m)
        kept.append(t)
    return kept, excluded


def resolve_coordinates(trail: Dict[str, Any], locations: Locations,
                        metrics: Optional[Dict[str, Dict[str, Any]]] = None):
    """Return (lat, lng, outcome, method). The metrics location_fix wins, then a trail's own lat/lng."""
    tid = require_trail_id(trail)
    fix = ((metrics or {}).get(tid) or {}).get("location_fix")
    if fix:
        return fix["lat"], fix["lng"], OUTCOME_LOCATION, "location_fix"
    if trail.get("lat") and trail.get("lng"):
        return trail["lat"], trail["lng"], OUTCOME_OWN, OUTCOME_OWN
    entry = locations.get(tid)
    if entry is None or entry[0] is None or entry[1] is None:
        return None, None, OUTCOME_NONE, None
    return entry[0], entry[1], OUTCOME_LOCATION, entry[2] or "unknown"


def summarize(trails, resolved) -> Dict[str, Dict[str, Any]]:
    """Per-source counts: trails, with_coords, without_coords, methods{}.

    `resolved` is the list of resolve_coordinates() results, parallel to trails.
    """
    out: Dict[str, Dict[str, Any]] = {}
    for t, r in zip(trails, resolved):
        row = out.setdefault(str(t.get("source")), {
            "trails": 0, "with_coords": 0, "without_coords": 0, "methods": {}})
        row["trails"] += 1
        if r[2] == OUTCOME_NONE:
            row["without_coords"] += 1
        else:
            row["with_coords"] += 1
            row["methods"][r[3]] = row["methods"].get(r[3], 0) + 1
    return out


def _print_summary(summary: Dict[str, Dict[str, Any]]) -> None:
    print(f"{'source':<10}{'trails':>8}{'with coords':>13}{'without coords':>16}")
    methods: Dict[str, int] = {}
    for src in sorted(summary):
        r = summary[src]
        print(f"{src:<10}{r['trails']:>8}{r['with_coords']:>13}{r['without_coords']:>16}")
        for m, n in r["methods"].items():
            methods[m] = methods.get(m, 0) + n
    print("By location method:")
    for m in sorted(methods):
        print(f"  {m}: {methods[m]}")


def load_index_metadata(index_dir: str = INDEX_DIR) -> Dict[str, Dict[str, Any]]:
    """trail_id -> metadata of the documents in the current saved index ({} when there is none)."""
    import pickle
    path = os.path.join(index_dir, "index.pkl")
    if not os.path.exists(path):
        return {}
    with open(path, "rb") as f:   # our own file, written by save_local
        docstore = pickle.load(f)[0]
    return {d.metadata["trail_id"]: d.metadata for d in docstore._dict.values()
            if d.metadata.get("trail_id")}


CHANGE_FIELDS = (("manager", "manager"), ("length", "distance_miles"),
                 ("gain", "elevation_gain_ft"), ("region", "region"))


def _norm(field: str, v: Any):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return round(float(v), 2)
    return v or None


def count_changes(documents, current: Dict[str, Dict[str, Any]]) -> Dict[str, int]:
    """How many new documents differ from the current index metadata, per field.

    Only trails present in both are compared; `new` / `dropped` count the rest.
    """
    out = {label: 0 for label, _ in CHANGE_FIELDS}
    new_ids = set()
    for d in documents:
        tid = d.metadata["trail_id"]
        new_ids.add(tid)
        old = current.get(tid)
        if old is None:
            continue
        for label, key in CHANGE_FIELDS:
            if _norm(key, old.get(key)) != _norm(key, d.metadata.get(key)):
                out[label] += 1
    out["new"] = len(new_ids - set(current))
    out["dropped"] = len(set(current) - new_ids)
    return out


def _trail_to_document(trail: Dict[str, Any], locations: Optional[Locations] = None,
                       metrics: Optional[Dict[str, Dict[str, Any]]] = None) -> Document:
    """Convert a (corrected) MongoDB trail to a LangChain Document with full metadata."""
    lat, lng, _, _ = resolve_coordinates(trail, locations or {}, metrics)
    text = _trail_to_text(trail)
    manager = trail.get("manager", "")
    region = trail.get("region", "")
    metadata = {
        "trail_id": trail["trail_id"],
        "name": trail.get("name", "Unknown"),
        "location": region or manager or "Colorado",
        "nearby_city": "",
        "lat": lat,
        "lng": lng,
        "difficulty": trail.get("difficulty", "unknown"),
        "distance_miles": trail.get("length_miles"),
        "elevation_gain_ft": trail.get("elevation_gain_ft"),
        "cotrex_fid": trail.get("cotrex_fid"),
        "hiking": trail.get("hiking"),
        "bike": trail.get("bike"),
        "dogs": trail.get("dogs"),
        "manager": manager,
        "source": trail.get("source"),
        "region": region,
    }
    return Document(page_content=text, metadata=metadata)


def main():
    load_dotenv(_env_path)
    parser = argparse.ArgumentParser(description="Rebuild FAISS index from MongoDB trails")
    parser.add_argument("--source", type=str, default=None,
                        help="Only embed trails from this source (e.g. NPS). Merges into existing index.")
    parser.add_argument("--dry-run", action="store_true",
                        help="Build documents and print summary; no OpenAI calls, no writes.")
    args = parser.parse_args()

    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        print("ERROR: MONGO_URI not set. Add it to .env")
        sys.exit(1)
    if not args.dry_run and not os.getenv("OPENAI_API_KEY"):
        print("ERROR: OPENAI_API_KEY not set. Add it to .env")
        sys.exit(1)

    # Connect to MongoDB (sync client)
    client = MongoClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # Load trails
    print("Loading trails from MongoDB...")
    query = {}
    if args.source:
        query["source"] = args.source
        print(f"Filtering by source: {args.source}")

    trails = list(db.trails.find(query, {"_id": 0}))

    # Filter out null/empty names
    valid_trails = [t for t in trails if t.get("name", "").strip()]
    skipped = len(trails) - len(valid_trails)
    print(f"Loaded {len(trails)} trails total. Skipping {skipped} with null names.")

    if not valid_trails:
        print("No valid trails to embed. Exiting.")
        client.close()
        return

    # Build documents
    print(f"Building embedding strings for {len(valid_trails)} trails...")
    for t in valid_trails:
        require_trail_id(t)
    locations = build_location_lookup(
        db.trail_locations.find({}, {"_id": 0, "trail_id": 1, "lat": 1, "lng": 1, "method": 1}))
    metrics = build_metrics_lookup(db.trail_metrics.find({}, {"_id": 0}))
    valid_trails, excluded = apply_overlay(valid_trails, metrics)
    print(f"Quality overlay: {len(metrics)} trail_metrics rows; "
          f"{excluded} trails excluded (exclude_from_map); {len(valid_trails)} kept.")
    resolved = [resolve_coordinates(t, locations, metrics) for t in valid_trails]
    documents = [_trail_to_document(t, locations, metrics) for t in valid_trails]
    _print_summary(summarize(valid_trails, resolved))

    current = load_index_metadata()
    if current:
        ch = count_changes(documents, current)
        label = f"source {args.source}" if args.source else "full index"
        print(f"Changes vs current index metadata ({len(current)} docs, {label}):")
        print(f"  manager changed: {ch['manager']}")
        print(f"  length changed:  {ch['length']}")
        print(f"  gain changed:    {ch['gain']}")
        print(f"  region changed:  {ch['region']}")
        print(f"  new trails: {ch['new']}, trails no longer indexed: "
              f"{ch['dropped'] if not args.source else 'n/a (--source merge)'}")

    if args.dry_run:
        print(f"Dry run: {len(documents)} documents built. No embeddings, nothing written.")
        client.close()
        return

    # Generate embeddings in batches
    print("Generating embeddings in batches of 100...")
    embeddings = _get_embeddings()
    batch_size = 100
    total_batches = (len(documents) + batch_size - 1) // batch_size

    faiss_index = None
    for batch_num in range(total_batches):
        start = batch_num * batch_size
        end = min(start + batch_size, len(documents))
        batch_docs = documents[start:end]
        print(f"Embedding batch {batch_num + 1} of {total_batches} (trails {start + 1} to {end})...")

        t0 = time.time()
        for attempt in range(2):
            try:
                batch_index = FAISS.from_documents(batch_docs, embeddings)
                elapsed = time.time() - t0
                if elapsed > 30:
                    print(f"WARNING: OpenAI API slow on batch {batch_num + 1}. Check rate limits.")
                if faiss_index is None:
                    faiss_index = batch_index
                else:
                    faiss_index.merge_from(batch_index)
                break
            except Exception as e:
                elapsed = time.time() - t0
                if attempt == 0:
                    print(f"WARNING: Batch {batch_num + 1} failed ({e}). Retrying in 5s...")
                    time.sleep(5)
                else:
                    print(f"ERROR: Batch {batch_num + 1} failed after retry. Skipping.")

    if faiss_index is None:
        print("ERROR: No embeddings generated. Exiting.")
        client.close()
        return

    # If --source flag, merge into existing index
    if args.source and os.path.exists(os.path.join(INDEX_DIR, "index.faiss")):
        print(f"Merging {args.source} embeddings into existing index...")
        existing = FAISS.load_local(INDEX_DIR, embeddings, allow_dangerous_deserialization=True)
        existing.merge_from(faiss_index)
        faiss_index = existing

    # Save index
    print("All embeddings done. Building FAISS index...")
    os.makedirs(INDEX_DIR, exist_ok=True)
    print("Saving index to ai/index/...")
    faiss_index.save_local(INDEX_DIR)
    print(f"Index saved. Contains {faiss_index.index.ntotal} vectors.")

    # Source breakdown
    source_counts: Dict[str, int] = {}
    for doc in documents:
        src = doc.metadata.get("source", "unknown")
        source_counts[src] = source_counts.get(src, 0) + 1

    # If merged, recount from full index docstore
    if args.source:
        source_counts = {}
        for doc_id in faiss_index.docstore._dict.values():
            src = doc_id.metadata.get("source", "unknown") if hasattr(doc_id, "metadata") else "unknown"
            source_counts[src] = source_counts.get(src, 0) + 1

    print("Source breakdown in index:")
    for src in sorted(source_counts.keys()):
        print(f"  {src}: {source_counts[src]}")

    total = sum(source_counts.values())
    print(f"FAISS rebuild complete. AI chat now covers all {total} trails.")

    client.close()


if __name__ == "__main__":
    main()
