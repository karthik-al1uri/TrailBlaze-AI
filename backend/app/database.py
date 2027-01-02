"""
MongoDB async connection using Motor.
Provides a shared database instance for all routes.
"""

from motor.motor_asyncio import AsyncIOMotorClient

from backend.app.config import settings

_client: AsyncIOMotorClient = None


async def connect_db():
    """Initialize the MongoDB connection."""
    global _client
    _client = AsyncIOMotorClient(settings.MONGO_URI)
    # Verify connection
    await _client.admin.command("ping")


async def close_db():
    """Close the MongoDB connection."""
    global _client
    if _client:
        _client.close()


def get_db():
    """Return the database instance."""
    return _client[settings.MONGO_DB_NAME]


CLIENT_ERRORS_TTL_SECONDS = 30 * 24 * 3600
USER_QUOTA_TTL_SECONDS = 3 * 24 * 3600
HEALTH_HOURLY_TTL_SECONDS = 30 * 24 * 3600


async def ensure_indexes():
    """Create indexes the app relies on (idempotent)."""
    await get_db().client_errors.create_index(
        "created_at", expireAfterSeconds=CLIENT_ERRORS_TTL_SECONDS,
        name="client_errors_ttl")
    # No TTL: the owner reads feedback and deletes it by hand.
    await get_db().feedback.create_index("created_at", name="feedback_created_at")

    db = get_db()
    await db.users.create_index("created_at", name="users_created_at")
    await db.user_quota.create_index(
        "created_at", expireAfterSeconds=USER_QUOTA_TTL_SECONDS,
        name="user_quota_ttl")
    await db.ai_usage.create_index("day", name="ai_usage_day")
    await db.ai_usage.create_index("uid", name="ai_usage_uid")
    await db.ai_feedback.create_index("created_at", name="ai_feedback_created_at")
    await db.reviews.create_index(
        [("trail_id", 1), ("reported_at", -1)], name="reviews_trail_reported")
    await db.reviews.create_index("uid", name="reviews_uid")
    await db.trail_views.create_index("day", name="trail_views_day")
    await db.sessions.create_index("uid", name="sessions_uid")
    await db.health_hourly.create_index(
        "hour", expireAfterSeconds=HEALTH_HOURLY_TTL_SECONDS, name="health_hourly_ttl")
    # Rate-limit counters (one small document per day/group/client plus one total per day)
    # are deleted when `expires_at` passes. Only this collection; idempotent.
    await db.rate_limits.create_index(
        "expires_at", expireAfterSeconds=0, name="rate_limits_expires_ttl")
