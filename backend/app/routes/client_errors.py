"""Client error reports (POST /api/client-errors).

Stores only the fields below plus created_at (UTC). No IP, user agent,
cookies or headers are stored. Documents expire after 30 days (TTL index).
"""

from datetime import datetime, timezone
from enum import Enum
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlsplit

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field, field_validator

from backend.app.database import get_db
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
    doc = body.model_dump(mode="json")
    doc["created_at"] = datetime.now(timezone.utc)
    await get_db().client_errors.insert_one(doc)
    return Response(status_code=204)
