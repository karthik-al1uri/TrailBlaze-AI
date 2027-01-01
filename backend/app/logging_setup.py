"""Structured JSON logs in Cloud Logging's format, request logging and the 500 handler.

`install_logging(app)` (called once from main.py):
  * configures the root logger to write one JSON object per line to stdout. Cloud Run
    parses `severity` and `message`, so INFO/WARNING/ERROR show up with the right level
    (plain text lines were all shown as ERROR);
  * adds a pure-ASGI middleware that logs exactly one line per HTTP request with
    request id, method, route template, status, latency_ms, build_id and uid_hash, and echoes
    the request id in the X-Request-Id response header;
  * adds a handler for unhandled exceptions: a Cloud Error Reporting event (full stack trace)
    and the app's usual JSON error body with status 500.

Privacy: a request line never contains query strings, paths with ids, headers, bodies, tokens,
emails, names or query text. The route is the template (`/api/trails/{trail_id}`). The uid is
only logged as a salted sha256 prefix.

Log-based metrics (see scripts/monitoring/setup_alerts.sh) match:
  * request lines: jsonPayload.event="request" and httpRequest.status
  * AI failures: request lines for /api/chat and /api/chat/stream with status 503 (chat.py
    needs no change)
  * jsonPayload.event="user_report_created" and "client_error_reported" (see `log_event`).
"""

import asyncio
import contextvars
import hashlib
import json
import logging
import os
import re
import sys
import time
import traceback
import uuid
from datetime import datetime, timezone

from starlette.requests import Request
from starlette.responses import JSONResponse

SERVICE_NAME = "trailblaze-api"
REQUEST_ID_HEADER = "X-Request-Id"
ERROR_EVENT_TYPE = (
    "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent")

_SEVERITY = {
    logging.DEBUG: "DEBUG", logging.INFO: "INFO", logging.WARNING: "WARNING",
    logging.ERROR: "ERROR", logging.CRITICAL: "CRITICAL",
}
_SAFE_REQUEST_ID = re.compile(r"^[A-Za-z0-9._\-]{1,64}$")

_request_id: contextvars.ContextVar = contextvars.ContextVar("request_id", default=None)

# Hourly error counters for the admin Health section (collection `health_hourly`, _id = the UTC
# hour). Written only when a request ends with status >= 500. Counts only; nothing personal.
HEALTH_HOURLY = "health_hourly"
HEALTH_HOURLY_TIMEOUT_S = 1.0
AI_CHAT_ROUTES = ("/api/chat", "/api/chat/stream")
_pending: set = set()


async def _bump_health_hourly(route: str, code: int) -> None:
    hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    inc = {"http_5xx": 1}
    if code == 503 and route in AI_CHAT_ROUTES:
        inc["ai_failures"] = 1
    try:
        from backend.app.database import get_db
        await asyncio.wait_for(
            get_db()[HEALTH_HOURLY].update_one(
                {"_id": hour}, {"$inc": inc, "$setOnInsert": {"hour": hour}}, upsert=True),
            HEALTH_HOURLY_TIMEOUT_S)
    except Exception as exc:  # never raise: the counter is best effort
        logging.getLogger("trailblaze.request").warning(
            "health_hourly counter not written (%s)", type(exc).__name__)


def record_server_error(route: str, code: int) -> None:
    """Fire and forget: one upsert in the background; never blocks or raises."""
    try:
        task = asyncio.get_running_loop().create_task(_bump_health_hourly(route, code))
        _pending.add(task)
        task.add_done_callback(_pending.discard)
    except Exception:
        pass


def build_id() -> str:
    """BUILD_ID (set at deploy), else the Cloud Run revision, else the app version."""
    env = os.environ.get("BUILD_ID", "").strip()
    if env:
        return env
    revision = os.environ.get("K_REVISION", "").strip()
    if revision:
        return revision
    from backend.app.config import settings
    return settings.APP_VERSION


def hash_uid(uid: str) -> str:
    """Salted sha256 prefix (16 hex chars). Set LOG_UID_SALT in production."""
    salt = os.environ.get("LOG_UID_SALT", "trailblaze-log-salt")
    return hashlib.sha256(f"{salt}:{uid}".encode()).hexdigest()[:16]


def _severity(levelno: int) -> str:
    for level in sorted(_SEVERITY, reverse=True):
        if levelno >= level:
            return _SEVERITY[level]
    return "DEFAULT"


class JsonFormatter(logging.Formatter):
    """One JSON object per record. `extra={"fields": {...}}` adds top-level keys."""

    def format(self, record: logging.LogRecord) -> str:
        message = record.getMessage()
        if record.exc_info:
            message = f"{message}\n{''.join(traceback.format_exception(*record.exc_info))}".rstrip()
        payload = {
            "severity": _severity(record.levelno),
            "message": message,
            "time": datetime.fromtimestamp(record.created, timezone.utc).isoformat(),
            "logger": record.name,
        }
        rid = _request_id.get()
        if rid:
            payload["request_id"] = rid
        fields = getattr(record, "fields", None)
        if isinstance(fields, dict):
            payload.update(fields)
        if record.exc_info and record.levelno >= logging.ERROR and "@type" not in payload:
            payload["@type"] = ERROR_EVENT_TYPE
            payload["serviceContext"] = {"service": SERVICE_NAME, "version": build_id()}
        return json.dumps(payload, default=str, ensure_ascii=False)


class _Handler(logging.StreamHandler):
    """Marker subclass so configure_logging stays idempotent."""


def configure_logging(stream=None) -> None:
    root = logging.getLogger()
    for h in root.handlers:
        if isinstance(h, _Handler):
            root.removeHandler(h)
    handler = _Handler(stream or sys.stdout)
    handler.setFormatter(JsonFormatter())
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    # We log our own request line; uvicorn's access line would be a plain-text duplicate.
    logging.getLogger("uvicorn.access").disabled = True
    for noisy in ("pymongo", "httpx", "httpcore", "faiss", "urllib3", "openai"):
        logging.getLogger(noisy).setLevel(logging.WARNING)


def log_event(event: str, **fields) -> None:
    """One INFO line with jsonPayload.event=<event> for log-based metrics. No personal content."""
    logging.getLogger("trailblaze.events").info(
        event, extra={"fields": {"event": event, **fields}})


def error_reporting_payload(exc: BaseException, request: Request | None = None) -> dict:
    """The JSON for a Cloud Error Reporting ReportedErrorEvent (message is the traceback)."""
    tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).rstrip()
    payload = {
        "severity": "ERROR",
        "@type": ERROR_EVENT_TYPE,
        "message": tb,
        "serviceContext": {"service": SERVICE_NAME, "version": build_id()},
        "event": "unhandled_exception",
        "build_id": build_id(),
    }
    if request is not None:
        payload["context"] = {"httpRequest": {
            "method": request.method, "url": _route_of(request.scope),
            "responseStatusCode": 500}}
    return payload


def _route_of(scope) -> str:
    route = scope.get("route")
    path = getattr(route, "path", None)
    return path if isinstance(path, str) else "unmatched"


async def unhandled_exception_handler(request: Request, exc: Exception):
    rid = request.scope.get("request_id")
    payload = error_reporting_payload(exc, request)
    message = payload.pop("message")
    payload.pop("severity")
    if rid:
        payload["request_id"] = rid
    logging.getLogger("trailblaze.error").error(message, extra={"fields": payload})
    headers = {REQUEST_ID_HEADER: rid} if rid else None
    return JSONResponse(
        status_code=500, headers=headers,
        content={"detail": "Something went wrong on our side. Please try again.",
                 "reason": "server_error"})


class RequestLogMiddleware:
    """Pure ASGI (no buffering, safe for streaming responses)."""

    def __init__(self, app):
        self.app = app
        self.logger = logging.getLogger("trailblaze.request")

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        incoming = ""
        for name, value in scope.get("headers", []):
            if name == b"x-request-id":
                incoming = value.decode("latin-1")
                break
        rid = incoming if _SAFE_REQUEST_ID.match(incoming) else uuid.uuid4().hex
        scope["request_id"] = rid
        token = _request_id.set(rid)
        started = time.perf_counter()
        status = {"code": 500}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                status["code"] = message["status"]
                headers = [(k, v) for k, v in message.get("headers", [])
                           if k.lower() != b"x-request-id"]
                headers.append((b"x-request-id", rid.encode()))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            try:
                self._log(scope, status["code"], started, rid)
            except Exception:  # logging must never break a request
                pass
            _request_id.reset(token)

    def _log(self, scope, code: int, started: float, rid: str) -> None:
        latency_ms = round((time.perf_counter() - started) * 1000, 1)
        route = _route_of(scope)
        method = scope.get("method", "")
        fields = {
            "event": "request", "request_id": rid, "method": method, "route": route,
            "status": code, "latency_ms": latency_ms, "build_id": build_id(),
            "httpRequest": {"requestMethod": method, "status": code,
                            "latency": f"{latency_ms / 1000:.3f}s"},
        }
        user = (scope.get("state") or {}).get("user")
        uid = user.get("uid") if isinstance(user, dict) else None
        if uid:
            fields["uid_hash"] = hash_uid(str(uid))
        level = logging.ERROR if code >= 500 else logging.INFO
        self.logger.log(level, f"{method} {route} {code} {latency_ms}ms",
                        extra={"fields": fields})
        if code >= 500:
            record_server_error(route, code)


def install_logging(app) -> None:
    """Call after the other add_middleware lines so the request log is the outermost."""
    configure_logging()
    app.add_middleware(RequestLogMiddleware)
    app.add_exception_handler(Exception, unhandled_exception_handler)
