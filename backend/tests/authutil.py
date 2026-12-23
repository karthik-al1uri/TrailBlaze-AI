"""Auth helpers for tests.

conftest.py replaces token verification with a fake that accepts the token
`tok-<uid>` (and rejects everything else). `login()` prepares a user row and
returns the matching Authorization headers.
"""

from datetime import datetime, timezone

from pymongo import MongoClient

DEFAULT_UID = "test-user"


def claims_for(uid: str) -> dict:
    return {"sub": uid, "name": f"Name {uid}", "email": f"{uid}@example.com",
            "picture": f"https://example.com/{uid}.png", "email_verified": True,
            "firebase": {"sign_in_provider": "google.com"}}


def bearer(uid: str = DEFAULT_UID) -> dict:
    return {"Authorization": f"Bearer tok-{uid}"}


def login(uid: str = DEFAULT_UID, ai: bool = True) -> dict:
    """Create/update the user doc (AI on/off) and return auth headers."""
    from backend.conftest import TEST_MONGO_DB_NAME, TEST_MONGO_URI

    client = MongoClient(TEST_MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        now = datetime.now(timezone.utc)
        client[TEST_MONGO_DB_NAME]["users"].update_one(
            {"_id": uid},
            {"$set": {"ai_enabled": ai},
             "$setOnInsert": {"created_at": now, "last_seen_at": now,
                              "name": f"Name {uid}", "email": f"{uid}@example.com",
                              "photo_url": None}},
            upsert=True)
    finally:
        client.close()
    return bearer(uid)
