"""JSON API errors with a machine-readable `reason` next to the user-facing `detail`."""

from typing import Optional

from fastapi import Request
from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(self, status_code: int, reason: str, detail: str,
                 headers: Optional[dict] = None):
        super().__init__(detail)
        self.status_code = status_code
        self.reason = reason
        self.detail = detail
        self.headers = headers or {}


async def api_error_handler(request: Request, exc: ApiError):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.detail, "reason": exc.reason},
        headers=exc.headers or None,
    )


def not_found(detail: str = "Not found.") -> ApiError:
    return ApiError(404, "not_found", detail)
