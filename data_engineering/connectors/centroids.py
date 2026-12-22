"""
Shared write for `trail_centroids`.

The collection has a unique index on `name`, and every reader (backend
routes, wildlife alerts, the OSM dedup) looks centroids up by name alone.
So a loader must never replace a centroid that already exists: the first
writer wins (COTREX, from backend/scripts/cache_trail_centroids.py), and a
USFS/OSM/NPS trail with the same name keeps that centroid.
"""

from pymongo import UpdateOne


def centroid_upsert(name: str, lat: float, lng: float, source: str) -> UpdateOne:
    """Insert a centroid for `name` only if none exists yet; never overwrite."""
    return UpdateOne(
        {"name": name},
        {"$setOnInsert": {"name": name, "lat": lat, "lng": lng, "source": source}},
        upsert=True,
    )
