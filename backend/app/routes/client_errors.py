"""Client error reports (POST /api/client-errors).

Stores only the fields below plus timestamps (UTC). No IP, raw user agent,
cookies or headers are stored. Reports are grouped by fingerprint
(sha256 of message + first stack frame): a repeat increments `count` and updates
`last_seen` (and `created_at`, which the 30-day TTL index uses, so a group lives
30 days after its last occurrence) instead of inserting a duplicate. `hours`
counts occurrences per UTC hour for the admin Health section.
"""

import hashlib
import re
from datetime import datetime, timezone
from enum import Enum
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlsplit

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, field_validator

from backend.app.database import get_db
from backend.app.logging_setup import log_event
from backend.app.services.rate_limit import client_errors_rate_limit

router = APIRouter(prefix="/api/client-errors", tags=["client-errors"])

_KEPT_PARAMS = ("trail", "tab")


class ClientErrorKind(str, Enum):
    js_error = "js_error"
    unhandled_rejection = "unhandled_rejection"
    render_error = "render_error"
    api_error = "api_error"


def sanitize_page(page: str) -> str:
    """Keep the path and only the `trail` and `tab` query params (no fragment)."""
    parts = urlsplit(page)
    query = urlencode([(k, v) for k, v in parse_qsl(parts.query) if k in _KEPT_PARAMS])
    path = parts.path or "/"
    return f"{path}?{query}" if query else path


_FRAME_POS = re.compile(r":\d+(:\d+)?")
_BROWSER = re.compile(r"^[A-Za-z][A-Za-z0-9 ._-]{0,29}$")
MAX_BREADCRUMBS = 10


def first_frame(stack: Optional[str]) -> str:
    """First stack frame line without line/column numbers ("" when there is no stack)."""
    for line in (stack or "").splitlines():
        line = line.strip()
        if line.startswith("at ") or "@" in line:
            return _FRAME_POS.sub("", line)[:200]
    return ""


def fingerprint(message: str, stack: Optional[str]) -> str:
    """Group key: hash(message + first stack frame)."""
    return hashlib.sha256(f"{message}\n{first_frame(stack)}".encode()).hexdigest()[:16]


class ClientErrorReport(BaseModel):
    kind: ClientErrorKind
    message: str = Field(max_length=500)
    stack: Optional[str] = Field(default=None, max_length=4000)
    page: str = Field(max_length=300)
    trail_id: Optional[str] = Field(default=None, max_length=100)
    viewport: str = Field(max_length=20)
    app_version: str = Field(max_length=40)
    api_path: Optional[str] = Field(default=None, max_length=200)
    status: Optional[int] = None
    build_id: Optional[str] = Field(default=None, max_length=40)
    tab: Optional[str] = Field(default=None, max_length=30)
    # UA family and major version only, e.g. "Chrome 131"
    browser: Optional[str] = Field(default=None, max_length=30)
    # last actions: "tab:map", "trail:<id>", "search", "api:/api/x 500"
    breadcrumbs: list[str] = Field(default_factory=list, max_length=MAX_BREADCRUMBS)

    @field_validator("browser")
    @classmethod
    def _browser_shape(cls, v):
        if v is not None and not _BROWSER.match(v):
            raise ValueError("browser must be a family and major version")
        return v

    @field_validator("breadcrumbs")
    @classmethod
    def _crumbs(cls, v: list[str]) -> list[str]:
        return [c.strip()[:100] for c in v if isinstance(c, str) and c.strip()]

    @field_validator("page")
    @classmethod
    def _strip_query(cls, v: str) -> str:
        return sanitize_page(v)

    @field_validator("api_path")
    @classmethod
    def _strip_api_query(cls, v):
        return v.split("?", 1)[0] if v else v


@router.post("", status_code=204, dependencies=[Depends(client_errors_rate_limit())])
async def report_client_error(body: ClientErrorReport) -> Response:
    now = datetime.now(timezone.utc)
    fp = fingerprint(body.message, body.stack)
    doc = body.model_dump(mode="json")
    for optional in ("build_id", "tab", "browser"):
        if doc[optional] is None:
            del doc[optional]
    # Fixed when the group is first seen; everything else is refreshed by each repeat.
    first = {k: doc.pop(k) for k in ("kind", "message", "stack", "api_path", "status")}
    await get_db().client_errors.update_one(
        {"fingerprint": fp},
        {"$inc": {"count": 1, f"hours.{now:%Y%m%d%H}": 1},
         "$set": {**doc, "last_seen": now, "created_at": now},
         "$setOnInsert": {**first, "first_seen": now}},
        upsert=True)
    log_event("client_error_reported", fingerprint=fp)
    return Response(status_code=204)
