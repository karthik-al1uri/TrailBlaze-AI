"""Token verification (real RS256 path) and the auth error contract."""

import asyncio
import time

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from google.auth import crypt, jwt

from backend.app.config import settings
from backend.app.services import auth
from backend.tests.authutil import bearer, login

REAL_VERIFY = auth.verify_id_token  # captured before the autouse fake replaces it
PROJECT = settings.FIREBASE_PROJECT_ID

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIV = _KEY.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
    serialization.NoEncryption())
_PUB = _KEY.public_key().public_bytes(
    serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def make_token(provider="google.com", aud=PROJECT, iss=None, exp_in=3600, sub="uid-1", key=_PRIV):
    now = int(time.time())
    payload = {"iss": iss or f"https://securetoken.google.com/{PROJECT}", "aud": aud,
               "sub": sub, "iat": now, "exp": now + exp_in,
               "firebase": {"sign_in_provider": provider}}
    signer = crypt.RSASigner.from_string(key, "kid1")
    return jwt.encode(signer, payload).decode()


@pytest.fixture
def certs(monkeypatch):
    auth.reset_cert_cache()
    calls = []

    def fetch():
        calls.append(1)
        return {"kid1": _PUB}, 3600

    monkeypatch.setattr(auth, "_fetch_certs_sync", fetch)
    yield calls
    auth.reset_cert_cache()


@pytest.mark.asyncio
async def test_valid_token(certs):
    claims = await REAL_VERIFY(make_token())
    assert claims["sub"] == "uid-1"
    await REAL_VERIFY(make_token())
    assert len(certs) == 1  # cached by max-age


@pytest.mark.asyncio
@pytest.mark.parametrize("kwargs", [
    {"provider": "anonymous"},
    {"provider": "password"},
    {"aud": "other-project"},
    {"iss": "https://securetoken.google.com/other-project"},
    {"exp_in": -3600},
    {"sub": ""},
])
async def test_rejected_tokens(certs, kwargs):
    with pytest.raises(ValueError):
        await REAL_VERIFY(make_token(**kwargs))


@pytest.mark.asyncio
async def test_bad_signature_and_garbage(certs):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption())
    with pytest.raises(ValueError):
        await REAL_VERIFY(make_token(key=other))
    with pytest.raises(ValueError):
        await REAL_VERIFY("not-a-jwt")


@pytest.mark.asyncio
async def test_cert_fetch_failure_is_invalid_token(monkeypatch):
    auth.reset_cert_cache()

    def boom():
        raise OSError("offline")

    monkeypatch.setattr(auth, "_fetch_certs_sync", boom)
    with pytest.raises(ValueError):
        await REAL_VERIFY(make_token())


@pytest.mark.asyncio
async def test_cert_fetch_does_not_block_event_loop(client, monkeypatch):
    auth.reset_cert_cache()
    slow = 1.5

    def slow_fetch():
        time.sleep(slow)  # in a worker thread when the caller is non-blocking
        return {"kid1": _PUB}, 3600

    monkeypatch.setattr(auth, "_fetch_certs_sync", slow_fetch)
    t0 = time.perf_counter()
    done = {}

    async def verify():
        await REAL_VERIFY(make_token())
        done["slow"] = time.perf_counter() - t0

    async def fast():
        r = await client.get("/api/health")
        done["fast"] = time.perf_counter() - t0
        return r

    await asyncio.gather(verify(), fast())
    auth.reset_cert_cache()
    assert done["slow"] >= slow
    assert done["fast"] < slow * 0.6, done


@pytest.mark.asyncio
async def test_missing_token_is_401_auth_required(client):
    r = await client.get("/api/me")
    assert r.status_code == 401 and r.json()["reason"] == "auth_required"
    assert r.json()["detail"]


@pytest.mark.asyncio
@pytest.mark.parametrize("header", ["Bearer nope", "Bearer ", "Basic abc", "tok-x", "Bearer"])
async def test_invalid_token_is_401_auth_invalid(client, header):
    r = await client.get("/api/me", headers={"Authorization": header})
    assert r.status_code == 401 and r.json()["reason"] == "auth_invalid"


@pytest.mark.asyncio
async def test_optional_user_bad_token_is_401_but_no_token_is_fine(client):
    assert (await client.get("/api/reviews/Columbine Trail")).status_code == 200
    r = await client.get("/api/reviews/Columbine Trail", headers={"Authorization": "Bearer bad"})
    assert r.status_code == 401 and r.json()["reason"] == "auth_invalid"


@pytest.mark.asyncio
async def test_anonymous_provider_rejected_end_to_end(client, certs, monkeypatch):
    monkeypatch.setattr(auth, "verify_id_token", REAL_VERIFY)  # bypass the fake
    r = await client.get("/api/me", headers={"Authorization": f"Bearer {make_token(provider='anonymous')}"})
    assert r.status_code == 401 and r.json()["reason"] == "auth_invalid"
    r = await client.get("/api/me", headers={"Authorization": f"Bearer {make_token()}"})
    assert r.status_code == 200 and r.json()["uid"] == "uid-1"


@pytest.mark.asyncio
async def test_require_user_creates_user_ai_off(client):
    r = await client.post("/api/sessions", headers=bearer("newbie"))
    assert r.status_code == 201
    me = (await client.get("/api/me", headers=bearer("newbie"))).json()
    assert me["ai_enabled"] is False
