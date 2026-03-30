"""
One-time pipeline: Fetch real trail photos from Unsplash and cache them
in MongoDB so the /api/photos endpoint serves instantly with zero API calls.

Usage:
    python -m backend.scripts.cache_trail_photos

Requires UNSPLASH_ACCESS_KEY in ai/.env
Rate limit: 50 requests/hour on free tier.
Strategy: batch trails into search queries to maximize coverage.
"""

import asyncio
import logging
import os
import sys
import time

import requests
from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient

# Load .env from ai/ directory (shared secrets)
_env_path = os.path.join(os.path.dirname(__file__), "..", "..", "ai", ".env")
load_dotenv(_env_path)
logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")
logger = logging.getLogger(__name__)

UNSPLASH_BASE = "https://api.unsplash.com"
PHOTOS_PER_TRAIL = 3
# We'll use broad Colorado hiking searches to build a pool of photos,
# then assign them to trails — this uses far fewer API calls.
SEARCH_QUERIES = [
    "colorado hiking trail",
    "colorado mountain trail landscape",
    "rocky mountain hiking",
    "colorado forest trail",
    "colorado alpine trail",
    "colorado trail scenic view",
    "colorado wilderness path",
    "colorado trail winter snow",
    "colorado trail summer",
    "colorado canyon trail",
    "colorado meadow hiking",
    "colorado aspen trail",
    "colorado lake trail",
    "colorado ridge trail",
    "colorado waterfall trail",
    "colorado trail sunrise sunset",
    "colorado trail autumn",
    "colorado trail spring flowers",
    "colorado trail rocks",
    "colorado trail panoramic",
]


def fetch_unsplash_photos(query: str, access_key: str, per_page: int = 30, page: int = 1) -> list:
    """Fetch photos from Unsplash search API."""
    resp = requests.get(
        f"{UNSPLASH_BASE}/search/photos",
        params={
            "query": query,
            "per_page": per_page,
            "page": page,
            "orientation": "landscape",
            "content_filter": "high",
        },
        headers={"Authorization": f"Client-ID {access_key}"},
        timeout=15,
    )
    if resp.status_code == 403:
        logger.warning(f"Rate limited! Status: {resp.status_code}. Waiting 60s...")
        time.sleep(60)
        return fetch_unsplash_photos(query, access_key, per_page, page)
    resp.raise_for_status()
    data = resp.json()

    photos = []
    for result in data.get("results", []):
        urls = result.get("urls", {})
        user = result.get("user", {})
        desc = result.get("description") or result.get("alt_description") or ""
        photos.append({
            "url": urls.get("regular", ""),       # 1080px wide
            "thumb_url": urls.get("small", ""),    # 400px wide
            "full_url": urls.get("full", ""),      # original
            "photographer": user.get("name", "Unknown"),
            "photographer_url": user.get("links", {}).get("html", ""),
            "unsplash_link": result.get("links", {}).get("html", ""),
            "description": desc[:200],
        })
    return photos


async def main():
    access_key = os.getenv("UNSPLASH_ACCESS_KEY", "")
    if not access_key:
        logger.error(
            "UNSPLASH_ACCESS_KEY not found in environment.\n"
            "Add it to ai/.env:\n"
            "  UNSPLASH_ACCESS_KEY=your_key_here\n\n"
            "Get your free key at https://unsplash.com/developers"
        )
        sys.exit(1)

    mongo_uri = os.getenv("MONGO_URI")
    if not mongo_uri:
        logger.error("MONGO_URI not set in environment.")
        sys.exit(1)

    client = AsyncIOMotorClient(mongo_uri)
    db_name = os.getenv("MONGO_DB_NAME", "trailblaze")
    db = client[db_name]

    # Step 1: Build a large pool of real Colorado hiking photos
    logger.info("Fetching Colorado hiking photos from Unsplash...")
    photo_pool = []
    seen_urls = set()

    for i, query in enumerate(SEARCH_QUERIES):
        logger.info(f"  [{i+1}/{len(SEARCH_QUERIES)}] Searching: '{query}'")
        try:
            results = fetch_unsplash_photos(query, access_key, per_page=30, page=1)
            for p in results:
                if p["url"] and p["url"] not in seen_urls:
                    seen_urls.add(p["url"])
                    photo_pool.append(p)
            logger.info(f"    Got {len(results)} results, pool size: {len(photo_pool)}")
        except Exception as e:
            logger.warning(f"    Failed: {e}")

        # Respect rate limit: ~2.5s between requests = ~24 req/min (under 50/hr)
        time.sleep(2.5)

    logger.info(f"Total unique photos in pool: {len(photo_pool)}")

    if len(photo_pool) < 10:
        logger.error("Too few photos fetched. Check your API key and try again.")
        sys.exit(1)

    # Step 2: Get all trail names from MongoDB
    trail_cursor = db.trails.find(
        {"difficulty": {"$in": ["easy", "moderate", "hard"]}},
        {"_id": 0, "name": 1, "manager": 1},
    )
    trails = await trail_cursor.to_list(length=5000)
    trail_names = [t["name"] for t in trails if t.get("name")]
    logger.info(f"Found {len(trail_names)} trails in database")

    # Step 3: Assign photos to trails (deterministic round-robin from pool)
    from pymongo import UpdateOne
    import hashlib

    ops = []
    pool_size = len(photo_pool)

    for trail_name in trail_names:
        # Use hash of trail name for deterministic but varied assignment
        seed = int(hashlib.md5(trail_name.encode()).hexdigest(), 16)
        assigned = []
        for j in range(PHOTOS_PER_TRAIL):
            idx = (seed + j * 37) % pool_size  # spread picks across pool
            photo = photo_pool[idx]
            assigned.append({
                "title": f"{trail_name} - View {j+1}",
                "url": photo["url"],
                "thumb_url": photo["thumb_url"],
                "description": photo["description"] or f"Colorado trail hiking photo",
                "photographer": photo["photographer"],
                "photographer_url": photo["photographer_url"],
                "unsplash_link": photo["unsplash_link"],
            })

        ops.append(UpdateOne(
            {"trail_name": trail_name},
            {"$set": {"trail_name": trail_name, "photos": assigned}},
            upsert=True,
        ))

    # Bulk write in chunks
    photo_coll = db["trail_photos"]
    for i in range(0, len(ops), 500):
        chunk = ops[i:i+500]
        result = await photo_coll.bulk_write(chunk)
        logger.info(f"  Chunk {i//500+1}: upserted {result.upserted_count}, modified {result.modified_count}")

    await photo_coll.create_index("trail_name", unique=True)
    total = await photo_coll.count_documents({})
    logger.info(f"Done! {total} trails now have cached Unsplash photos in '{db_name}.trail_photos'")

    client.close()


if __name__ == "__main__":
    asyncio.run(main())
