"""
Local-only guard for the trail loaders.

The loaders write to MongoDB, so by default they only accept a single-host
mongodb:// URI on localhost (the same rule as backend/conftest.py). Writing to
any other host (for example Atlas) needs an explicit --allow-remote flag.
"""

import logging
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def is_local_mongo_uri(uri: str) -> bool:
    """True for a single-host mongodb:// URI on localhost."""
    parsed = urlparse(uri or "")
    return (
        parsed.scheme == "mongodb"
        and "," not in parsed.netloc
        and parsed.hostname in LOCAL_HOSTS
    )


def check_mongo_uri(uri: str, allow_remote: bool = False) -> None:
    """Exit unless the URI is local or allow_remote is set. Never prints the URI."""
    if is_local_mongo_uri(uri):
        return
    host = urlparse(uri or "").hostname
    if allow_remote:
        logger.warning(f"--allow-remote set: writing to non-local MongoDB host {host!r}")
        return
    raise SystemExit(
        f"Refusing to write to non-local MongoDB host {host!r}. "
        "Set MONGO_URI to mongodb://127.0.0.1:27017 (docker compose up -d), "
        "or pass --allow-remote if you really mean to write there."
    )
