"""Timestamp serialization for API responses."""

from datetime import datetime, timezone
from typing import Any


def iso_utc(value: Any) -> Any:
    """ISO 8601 UTC string with a `Z` suffix for datetimes; other values pass through.

    MongoDB returns naive datetimes that are really UTC, so a naive value is
    treated as UTC. Without the suffix browsers read it as local time and show
    negative ages.
    """
    if not isinstance(value, datetime):
        return value
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
