"""Firebase ID token verification and the auth dependencies.

Tokens are RS256 JWTs signed with Google's securetoken certificates. The certs
are fetched in a worker thread (never on the event loop) and cached in-process
for the max-age of the response's Cache-Control header.

Dependencies:
  optional_user    None without a header; 401 auth_invalid if a header is bad
  require_user     401 auth_required / auth_invalid; loads or creates the user
  require_ai_user  require_user + 403 ai_not_enabled
  require_admin    require_user + 403 admin_only
"""

import logging
import re
import threading
import time
from datetime import datetime, timezone
from typing import Optional

import requests
from fastapi import Depends, Request
from starlette.concurrency import run_in_threadpool

from backend.app.config import settings
from backend.app.database import get_db
from backend.app.services.errors import ApiError

logger = logging.getLogger(__name__)

CERTS_URL = ("https://www.googleapis.com/robot/v1/metadata/x509/"
             "securetoken@system.gserviceaccount.com")
_DEFAULT_MAX_AGE = 3600

_certs: dict = {}
_certs_expiry: float = 0.0
_certs_lock = threading.Lock()


def _fetch_certs_sync() -> tuple[dict, int]:
    """Blocking network call; always run through run_in_threadpool."""
    resp = requests.get(CERTS_URL, timeout=10)
    resp.raise_for_status()
    match = re.search(r"max-age=(\d+)", resp.headers.get("Cache-Control", ""))
    return resp.json(), int(match.group(1)) if match else _DEFAULT_MAX_AGE


def _get_certs_sync() -> dict:
    global _certs, _certs_expiry
    with _certs_lock:
        if _certs and time.time() < _certs_expiry:
            return _certs
        certs, max_age = _fetch_certs_sync()
        _certs, _certs_expiry = certs, time.time() + max_age
        return _certs


def reset_cert_cache() -> None:
    """Forget cached certs (used by tests)."""
    global _certs, _certs_expiry
    with _certs_lock:
        _certs, _certs_expiry = {}, 0.0


def _decode_sync(token: str) -> dict:
    from google.auth import jwt

    claims = jwt.decode(token, certs=_get_certs_sync(),
                        audience=settings.FIREBASE_PROJECT_ID,
                        clock_skew_in_seconds=30)
    project = settings.FIREBASE_PROJECT_ID
    if claims.get("iss") != f"https://securetoken.google.com/{project}":
        raise ValueError("bad issuer")
    if not claims.get("sub"):
        raise ValueError("no subject")
    if (claims.get("firebase") or {}).get("sign_in_provider") != "google.com":
        raise ValueError("provider not allowed")
    return claims


async def verify_id_token(token: str) -> dict:
    """Return the verified claims, or raise ValueError. Tests monkeypatch this."""
    try:
        return await run_in_threadpool(_decode_sync, token)
    except ValueError:
        raise
    except Exception as exc:  # bad signature, expired, cert fetch failure, ...
        logger.warning("id token rejected: %s", type(exc).__name__)
        raise ValueError("invalid token") from exc


def admin_emails() -> set[str]:
    return {e.strip().lower() for e in settings.ADMIN_EMAILS.split(",") if e.strip()}


def is_admin_email(email: Optional[str], email_verified) -> bool:
    """Admin = verified email that is on the ADMIN_EMAILS allowlist."""
    return bool(email) and email_verified is True and email.strip().lower() in admin_emails()


def _invalid() -> ApiError:
    return ApiError(401, "auth_invalid",
                    "Your sign-in has expired. Please sign in again.")


async def _claims_from_request(request: Request) -> Optional[dict]:
    header = request.headers.get("authorization")
    if header is None:
        return None
    parts = header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise _invalid()
    try:
        claims = await verify_id_token(parts[1].strip())
    except ValueError:
        raise _invalid()
    if not claims or not claims.get("sub"):
        raise _invalid()
    return claims


async def optional_user(request: Request) -> Optional[dict]:
    """Claims-only identity (no database access); None when signed out."""
    header = request.headers.get("authorization")
    cached = getattr(request.state, "optional_user_cache", None)
    if cached is not None and cached[0] == header:  # verified earlier in this request
        return cached[1]
    claims = await _claims_from_request(request)
    if claims is None:
        return None
    user = {"uid": claims["sub"], "name": claims.get("name"),
            "email": claims.get("email"), "photo_url": claims.get("picture")}
    request.state.optional_user_cache = (header, user)  # only verified users are cached
    return user


async def require_user(request: Request) -> dict:
    claims = await _claims_from_request(request)
    if claims is None:
        raise ApiError(401, "auth_required", "Please sign in to continue.")
    uid = claims["sub"]
    now = datetime.now(timezone.utc)
    doc = await get_db().users.find_one_and_update(
        {"_id": uid},
        {"$set": {"email": claims.get("email"), "name": claims.get("name"),
                  "photo_url": claims.get("picture"), "last_seen_at": now,
                  "email_verified": claims.get("email_verified") is True},
         "$setOnInsert": {"created_at": now, "ai_enabled": False}},
        upsert=True, return_document=True)
    user = {
        "uid": uid, "name": doc.get("name"), "email": doc.get("email"),
        "photo_url": doc.get("photo_url"),
        "ai_enabled": bool(doc.get("ai_enabled")),
        "is_admin": is_admin_email(claims.get("email"), claims.get("email_verified")),
    }
    request.state.user = user
    return user


async def require_ai_user(user: dict = Depends(require_user)) -> dict:
    if not user["ai_enabled"]:
        raise ApiError(403, "ai_not_enabled",
                       "Ask AI is invite-only during the pilot.")
    return user


async def require_admin(user: dict = Depends(require_user)) -> dict:
    if not user["is_admin"]:
        raise ApiError(403, "admin_only", "Not available.")
    return user
