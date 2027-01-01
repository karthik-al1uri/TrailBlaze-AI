"""Stage 4.8: structured logs, request id, 500 handler, deep health, client error grouping,
admin Health section."""

import asyncio
import io
import json
import logging
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from backend.app import logging_setup
from backend.app.config import settings
from backend.app.database import close_db, connect_db, get_db
from backend.app.main import app
from backend.app.services import ai_service
from backend.tests.authutil import login

ERR = "/api/client-errors"


@pytest_asyncio.fixture
async def client():
    await connect_db()
    # raise_app_exceptions=False: see the 500 response the way a browser would
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    await close_db()


@pytest.fixture
def logs():
    """Everything logged (as JSON lines, as Cloud Run would see it) during the test."""
    buf = io.StringIO()
    handler = logging.StreamHandler(buf)
    handler.setFormatter(logging_setup.JsonFormatter())
    root = logging.getLogger()
    root.addHandler(handler)
    old = root.level
    root.setLevel(logging.INFO)
    yield lambda: [json.loads(x) for x in buf.getvalue().splitlines() if x.strip()]
    root.removeHandler(handler)
    root.setLevel(old)


@pytest.fixture(autouse=True)
def _admins(monkeypatch):
    monkeypatch.setattr(settings, "ADMIN_EMAILS", "boss@example.com")


def _requests(lines):
    return [l for l in lines if l.get("event") == "request"]


# ---- request log, request id, redaction -------------------------------------------------

@pytest.mark.asyncio
async def test_request_line_fields_and_request_id(client, logs):
    r = await client.get("/health", headers={"X-Request-Id": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"
    r2 = await client.get("/health")
    assert len(r2.headers["x-request-id"]) >= 16  # generated
    line = _requests(logs())[0]
    assert line["severity"] == ("ERROR" if line["status"] >= 500 else "INFO")
    assert line["route"] == "/health"
    assert line["method"] == "GET" and line["status"] in (200, 503)
    assert line["request_id"] == "abc-123" and line["latency_ms"] >= 0
    assert line["build_id"] and "uid_hash" not in line
    assert line["httpRequest"]["status"] == line["status"]


@pytest.mark.asyncio
async def test_unsafe_request_id_is_replaced(client):
    r = await client.get("/health", headers={"X-Request-Id": "bad id\twith spaces"})
    assert r.headers["x-request-id"] != "bad id\twith spaces"


@pytest.mark.asyncio
async def test_route_is_a_template_not_the_raw_path(client, logs):
    await client.get("/api/trails/cotrex:12345?q=secret-query-text")
    text = json.dumps(logs())
    assert "12345" not in text and "secret-query-text" not in text


@pytest.mark.asyncio
async def test_logs_never_contain_tokens_emails_or_bodies(client, logs):
    headers = {**login("boss"), "Authorization": "Bearer tok-boss"}
    secret_mail = "hiker.person@leaky-example.org"
    await client.post("/api/feedback", json={"message": f"write me at {secret_mail}"},
                      headers={"Authorization": "Bearer tok-secret-token-value"})
    await client.post(ERR, json={"kind": "js_error", "message": "boom", "page": "/",
                                 "viewport": "1x1", "app_version": "1"},
                      headers={"Authorization": "Bearer tok-secret-token-value"})
    r = await client.get("/api/admin/health", headers=headers)
    assert r.status_code == 200
    lines = logs()
    text = json.dumps(lines)
    for banned in (secret_mail, "tok-secret-token-value", "tok-boss", "boss@example.com",
                   "write me at", "Name boss"):
        assert banned not in text
    admin_line = [l for l in _requests(lines) if l["route"] == "/api/admin/health"][0]
    assert admin_line["uid_hash"] == logging_setup.hash_uid("boss")
    assert '"boss"' not in text and len(admin_line["uid_hash"]) == 16


def test_severity_mapping():
    assert logging_setup._severity(logging.INFO) == "INFO"
    assert logging_setup._severity(logging.WARNING) == "WARNING"
    assert logging_setup._severity(logging.ERROR) == "ERROR"
    assert logging_setup._severity(logging.CRITICAL) == "CRITICAL"
    rec = logging.LogRecord("x", logging.WARNING, "f", 1,
                            "ai_warmup_timing imports=%.2fs", (1.5,), None)
    out = json.loads(logging_setup.JsonFormatter().format(rec))
    assert out["severity"] == "WARNING" and out["message"] == "ai_warmup_timing imports=1.50s"


def test_build_id_order(monkeypatch):
    monkeypatch.delenv("BUILD_ID", raising=False)
    monkeypatch.delenv("K_REVISION", raising=False)
    assert logging_setup.build_id() == settings.APP_VERSION
    monkeypatch.setenv("K_REVISION", "trailblaze-api-00009")
    assert logging_setup.build_id() == "trailblaze-api-00009"
    monkeypatch.setenv("BUILD_ID", "abc1234")
    assert logging_setup.build_id() == "abc1234"


# ---- exception handler ------------------------------------------------------------------

@pytest.mark.asyncio
async def test_unhandled_exception_handler(client, logs, monkeypatch):
    monkeypatch.setenv("BUILD_ID", "b-777")
    r = await client.post("/api/admin/health/test-error", headers=login("boss"))
    assert r.status_code == 500
    assert r.json() == {"detail": "Something went wrong on our side. Please try again.",
                        "reason": "server_error"}
    assert r.headers["x-request-id"]
    lines = logs()
    err = [l for l in lines if l.get("@type")][0]
    assert err["severity"] == "ERROR"
    assert err["@type"] == ("type.googleapis.com/google.devtools.clouderrorreporting"
                            ".v1beta1.ReportedErrorEvent")
    assert "FIRE DRILL test exception" in err["message"] and "Traceback" in err["message"]
    assert err["serviceContext"] == {"service": "trailblaze-api", "version": "b-777"}
    assert err["request_id"] == r.headers["x-request-id"]
    req = [l for l in _requests(lines) if l["route"] == "/api/admin/health/test-error"][0]
    assert req["status"] == 500 and req["severity"] == "ERROR"


# ---- admin health -----------------------------------------------------------------------

@pytest.mark.asyncio
@pytest.mark.parametrize("method,url", [("get", "/api/admin/health"),
                                        ("post", "/api/admin/health/test-error")])
async def test_admin_health_admin_only(client, method, url):
    r = await getattr(client, method)(url)
    assert r.status_code == 401 and r.json()["reason"] == "auth_required"
    r = await getattr(client, method)(url, headers=login("alice"))
    assert r.status_code == 403 and r.json()["reason"] == "admin_only"


@pytest.mark.asyncio
async def test_admin_health_counts(client):
    db = get_db()
    now = datetime.now(timezone.utc)
    for c in ("client_errors", "feedback", "ai_usage", "ai_feedback", "health_hourly"):
        await db[c].delete_many({})
    await db.client_errors.insert_one({"fingerprint": "f1", "count": 4, "last_seen": now,
                                       "created_at": now, "build_id": "bld-1",
                                       "hours": {f"{now:%Y%m%d%H}": 3, "2020010100": 1}})
    await db.feedback.insert_one({"created_at": now, "message": "x"})
    await db.ai_usage.insert_many([{"created_at": now}, {"created_at": now}])
    await db.ai_feedback.insert_many([{"created_at": now, "rating": "up"},
                                      {"created_at": now, "rating": "down"},
                                      {"created_at": now, "rating": "down"}])
    r = await client.get("/api/admin/health", headers=login("boss"))
    assert r.status_code == 200
    body = r.json()
    assert len(body["hours"]) == 24
    assert body["totals"] == {"client_errors": 3, "user_reports": 1, "ai_calls": 2,
                              "thumbs_up": 1, "thumbs_down": 2,
                              "http_5xx": 0, "ai_failures": 0}
    assert body["thumbs_down_rate"] == round(2 / 3, 4)
    assert body["hours"][-1]["ai_calls"] == 2
    assert body["ai_latency_ms"] == {"p50": "not recorded", "p95": "not recorded"}
    assert body["assistant_unavailable"] == "not recorded"
    assert body["build"]["last_client_error_build"] == "bld-1"
    assert body["build"]["backend_build_id"]
    for c in ("client_errors", "feedback", "ai_usage", "ai_feedback"):
        await db[c].delete_many({})


# ---- hourly 5xx / AI failure counters -----------------------------------------------------

async def _settle():
    await asyncio.gather(*list(logging_setup._pending))


def _this_hour():
    return datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)


@pytest.mark.asyncio
async def test_5xx_increments_hourly_counter_and_200_does_not(client):
    db = get_db()
    await db.health_hourly.delete_many({})
    assert (await client.get("/api/admin/health", headers=login("boss"))).status_code == 200
    await _settle()
    assert await db.health_hourly.count_documents({}) == 0
    r = await client.post("/api/admin/health/test-error", headers=login("boss"))
    assert r.status_code == 500
    await _settle()
    doc = await db.health_hourly.find_one({"_id": _this_hour()})
    assert doc["http_5xx"] == 1 and "ai_failures" not in doc
    assert set(doc) == {"_id", "hour", "http_5xx"}  # counts only, nothing personal
    await db.health_hourly.delete_many({})


@pytest.mark.asyncio
async def test_ai_failures_counted_for_chat_503_only(client):
    db = get_db()
    await db.health_hourly.delete_many({})
    logging_setup.record_server_error("/api/chat", 503)
    logging_setup.record_server_error("/api/chat/stream", 503)
    logging_setup.record_server_error("/api/chat", 500)
    logging_setup.record_server_error("/api/trails", 503)
    await _settle()
    doc = await db.health_hourly.find_one({"_id": _this_hour()})
    assert doc["http_5xx"] == 4 and doc["ai_failures"] == 2
    await db.health_hourly.delete_many({})


@pytest.mark.asyncio
async def test_counter_failure_never_breaks_the_request(client, logs, monkeypatch):
    import backend.app.database as dbmod
    real = dbmod.get_db

    class Boom:
        def update_one(self, *a, **k):
            raise RuntimeError("mongo down")

    class FakeDb:
        def __getitem__(self, name):
            return Boom() if name == "health_hourly" else real()[name]

        def __getattr__(self, name):
            return getattr(real(), name)

    monkeypatch.setattr(dbmod, "get_db", lambda: FakeDb())
    r = await client.post("/api/admin/health/test-error", headers=login("boss"))
    assert r.status_code == 500 and r.json()["reason"] == "server_error"
    await _settle()
    warns = [l for l in logs() if l["severity"] == "WARNING" and "health_hourly" in l["message"]]
    assert len(warns) == 1 and "RuntimeError" in warns[0]["message"]


@pytest.mark.asyncio
async def test_counter_timeout_is_swallowed(client, logs, monkeypatch):
    monkeypatch.setattr(logging_setup, "HEALTH_HOURLY_TIMEOUT_S", 0.01)

    class Slow:
        async def update_one(self, *a, **k):
            await asyncio.sleep(1)

    class FakeDb:
        def __getitem__(self, name):
            return Slow()

    import backend.app.database as dbmod
    monkeypatch.setattr(dbmod, "get_db", lambda: FakeDb())
    logging_setup.record_server_error("/x", 500)
    await _settle()
    assert any("health_hourly" in l["message"] for l in logs() if l["severity"] == "WARNING")


@pytest.mark.asyncio
async def test_health_hourly_has_ttl_index(client):
    from backend.app.database import ensure_indexes
    await ensure_indexes()
    info = await get_db().health_hourly.index_information()
    assert info["health_hourly_ttl"]["expireAfterSeconds"] == 30 * 24 * 3600


@pytest.mark.asyncio
async def test_admin_health_includes_5xx_and_ai_failures(client):
    db = get_db()
    await db.health_hourly.delete_many({})
    hour = _this_hour()
    await db.health_hourly.insert_many([
        {"_id": hour, "hour": hour, "http_5xx": 5, "ai_failures": 2},
        {"_id": hour.replace(year=2020), "hour": hour.replace(year=2020), "http_5xx": 9}])
    r = await client.get("/api/admin/health", headers=login("boss"))
    body = r.json()
    assert body["hours"][-1]["http_5xx"] == 5 and body["hours"][-1]["ai_failures"] == 2
    assert body["hours"][0]["http_5xx"] == 0
    assert body["totals"]["http_5xx"] == 5 and body["totals"]["ai_failures"] == 2
    await db.health_hourly.delete_many({})


# ---- client error grouping --------------------------------------------------------------

def _err(**over):
    p = {"kind": "js_error", "message": "TypeError: x is undefined",
         "stack": "TypeError: x\n    at foo (https://a/app.js:10:5)\n    at bar (https://a/app.js:20:1)",
         "page": "/?trail=t1&tab=map&q=hidden", "viewport": "390x844", "app_version": "0.1.0+abc",
         "build_id": "0.1.0+abc", "tab": "map", "trail_id": "t1", "browser": "Chrome 131",
         "breadcrumbs": ["tab:map", "trail:t1", "search", "api:/api/x 500"]}
    p.update(over)
    return p


@pytest_asyncio.fixture
async def errs(client):
    c = get_db()["client_errors"]
    await c.delete_many({})
    yield c
    await c.delete_many({})


def test_fingerprint_ignores_line_numbers_but_not_message_or_frame():
    a = logging_setup  # noqa: F841
    from backend.app.routes.client_errors import fingerprint
    s1 = "E\n    at foo (u/app.js:10:5)"
    s2 = "E\n    at foo (u/app.js:99:7)"
    assert fingerprint("m", s1) == fingerprint("m", s2)
    assert fingerprint("m", s1) != fingerprint("other", s1)
    assert fingerprint("m", s1) != fingerprint("m", "E\n    at bar (u/app.js:1:1)")
    assert fingerprint("m", None) == fingerprint("m", "")


@pytest.mark.asyncio
async def test_repeats_group_by_fingerprint(client, errs, logs):
    for _ in range(3):
        assert (await client.post(ERR, json=_err())).status_code == 204
    assert (await client.post(ERR, json=_err(message="different"))).status_code == 204
    assert await errs.count_documents({}) == 2
    doc = await errs.find_one({"message": "TypeError: x is undefined"})
    assert doc["count"] == 3 and doc["last_seen"] >= doc["first_seen"]
    assert sum(doc["hours"].values()) == 3
    assert doc["page"] == "/?trail=t1&tab=map"  # query text dropped
    assert doc["browser"] == "Chrome 131" and doc["build_id"] == "0.1.0+abc"
    assert doc["breadcrumbs"][1] == "trail:t1"
    assert "created_at" in doc  # TTL index field is refreshed on every repeat
    ev = [l for l in logs() if l.get("event") == "client_error_reported"]
    assert len(ev) == 4 and "fingerprint" in ev[0]
    assert all("TypeError" not in json.dumps(l) for l in ev)


@pytest.mark.asyncio
async def test_new_fields_are_validated_and_capped(client, errs, monkeypatch):
    monkeypatch.setattr(settings, "CLIENT_ERRORS_PER_MINUTE", 100)
    assert (await client.post(ERR, json=_err(browser="<script>alert(1)</script>"))).status_code == 422
    assert (await client.post(ERR, json=_err(build_id="x" * 41))).status_code == 422
    assert (await client.post(ERR, json=_err(breadcrumbs=["a"] * 11))).status_code == 422
    assert (await client.post(ERR, json=_err(breadcrumbs=["y" * 500]))).status_code == 204
    doc = await errs.find_one({})
    assert len(doc["breadcrumbs"][0]) == 100
    # old clients without the new fields still work
    old = {k: v for k, v in _err(message="old").items()
           if k not in ("build_id", "tab", "browser", "breadcrumbs")}
    assert (await client.post(ERR, json=old)).status_code == 204


@pytest.mark.asyncio
async def test_client_error_rate_limit_still_applies(client, errs, monkeypatch):
    monkeypatch.setattr(settings, "CLIENT_ERRORS_PER_MINUTE", 2)
    codes = [(await client.post(ERR, json=_err(message=f"m{i}"))).status_code for i in range(3)]
    assert codes == [204, 204, 429]


# ---- user report line -------------------------------------------------------------------

@pytest.mark.asyncio
async def test_user_report_line_has_id_and_kind_only(client, logs):
    await get_db().feedback.delete_many({})
    r = await client.post("/api/feedback", json={"message": "private words here"})
    assert r.status_code == 201
    ev = [l for l in logs() if l.get("event") == "user_report_created"]
    assert len(ev) == 1 and ev[0]["kind"] == "report_problem" and ev[0]["feedback_id"]
    assert "private words" not in json.dumps(logs())
    await get_db().feedback.delete_many({})


# ---- deep health ------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_deep_health_ok_without_embedding_call(client, monkeypatch):
    if not (ai_service._INDEX_DIR / "index.faiss").exists():
        pytest.skip("FAISS index not present")

    def boom():
        raise AssertionError("deep health must not create embeddings")

    await ai_service.initialize_ai()  # loads with the offline fake embeddings
    monkeypatch.setattr(ai_service, "_get_embeddings", boom)
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-present")
    r = await client.get("/api/health/deep")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "healthy"
    c = body["checks"]
    assert c["database"]["ok"] and c["index"]["ok"] and c["search"]["ok"]
    assert c["index"]["vectors"] > 0 and c["search"]["embedding_call"] is False
    assert c["model_config"]["present"] == {"OPENAI_API_KEY": True, "OPENAI_EMBEDDING_MODEL": True}
    assert "sk-present" not in r.text


@pytest.mark.asyncio
async def test_deep_health_does_not_require_a_chat_model_setting(client, monkeypatch):
    """The chat model has a code default; an empty OPENAI_CHAT_MODEL must not make deep health fail."""
    await ai_service.initialize_ai()
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "sk-present")
    monkeypatch.setattr(settings, "OPENAI_CHAT_MODEL", "")
    r = await client.get("/api/health/deep")
    assert r.status_code == 200, r.text
    assert r.json()["checks"]["model_config"]["ok"] is True


@pytest.mark.asyncio
async def test_deep_health_503_without_index_and_config(client, monkeypatch):
    monkeypatch.setattr(ai_service, "_faiss_index", None)
    monkeypatch.setattr(settings, "OPENAI_API_KEY", "")
    r = await client.get("/api/health/deep")
    assert r.status_code == 503
    body = r.json()
    assert body["status"] == "degraded"
    assert body["checks"]["index"]["ok"] is False
    assert body["checks"]["model_config"]["present"]["OPENAI_API_KEY"] is False


@pytest.mark.asyncio
async def test_deep_health_expected_vector_count_from_env(client, monkeypatch):
    if not (ai_service._INDEX_DIR / "index.faiss").exists():
        pytest.skip("FAISS index not present")
    await ai_service.initialize_ai()
    monkeypatch.setenv("EXPECTED_INDEX_VECTORS", "3")
    r = await client.get("/api/health/deep")
    assert r.status_code == 503 and r.json()["checks"]["index"]["expected"] == 3
