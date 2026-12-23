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


async def ensure_indexes():
    """Create indexes the app relies on (idempotent)."""
    await get_db().client_errors.create_index(
        "created_at", expireAfterSeconds=CLIENT_ERRORS_TTL_SECONDS,
        name="client_errors_ttl")
    # No TTL: the owner reads feedback and deletes it by hand.
    await get_db().feedback.create_index("created_at", name="feedback_created_at")
