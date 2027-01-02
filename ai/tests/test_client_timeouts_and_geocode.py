"""LLM client timeouts, geocode locking and cache bounds (CR-08)."""
import threading
import time
from unittest.mock import MagicMock, patch

from openai import Timeout

from ai import llm_config
from ai.services import geocode as g


def _check(t):
    assert isinstance(t, Timeout)
    assert t.connect == 5.0 and t.read == 20.0


def test_async_clients_have_timeout_and_one_retry(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    for client in (llm_config.get_async_client(), llm_config.primary_target().client()):
        _check(client.timeout)
        assert client.max_retries == 1


def test_chat_llm_has_timeout_and_one_retry(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    llm = llm_config.get_chat_llm()
    _check(llm.request_timeout)
    assert llm.max_retries == 1
    assert llm.root_async_client.timeout.read == 20.0


def test_fallback_chain_timeouts_are_coherent(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setenv("CHAT_FALLBACK_MODEL", "gpt-4o-mini")
    llm = llm_config.get_chat_llm_with_fallback()
    assert llm.primary.max_retries == 0
    assert llm.primary.request_timeout.read == llm_config._PRIMARY_HARD_TIMEOUT_S
    assert llm.timeout < llm_config.READ_TIMEOUT_S < llm_config._PRIMARY_HARD_TIMEOUT_S
    assert llm.fallback.request_timeout.read == 20.0


def test_geocode_lock_not_held_during_http(monkeypatch):
    monkeypatch.setattr(g, "_MIN_INTERVAL_S", 0.05)
    active, peak, guard = 0, 0, threading.Lock()

    def slow_get(*a, **k):
        nonlocal active, peak
        with guard:
            active += 1
            peak = max(peak, active)
        time.sleep(0.5)
        with guard:
            active -= 1
        resp = MagicMock()
        resp.json.return_value = [{"lat": "38.9", "lon": "-106.9"}]
        return resp

    out = []
    with patch.object(g.requests, "get", side_effect=slow_get):
        ts = [threading.Thread(target=lambda n=n: out.append(g.geocode(n)))
              for n in ("Placeone", "Placetwo")]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
    assert peak == 2 and out == [(38.9, -106.9)] * 2


def test_geocode_rate_spacing_is_kept(monkeypatch):
    monkeypatch.setattr(g, "_next_slot", 0.0)
    waits = [g._reserve_slot() for _ in range(3)]
    assert waits[0] <= 0.001 and 0.9 < waits[1] < 1.01 and 1.9 < waits[2] < 2.01


def test_failure_retried_after_ttl():
    now = [1000.0]
    g._fail_cache._clock = lambda: now[0]
    try:
        with patch.object(g.requests, "get", side_effect=RuntimeError("boom")) as get, \
                patch.object(g.time, "sleep"):
            assert g.geocode("Failville") is None
            assert g.geocode("Failville") is None
            assert get.call_count == 1          # cached as a miss
            now[0] += g.FAILURE_TTL_S + 1
            assert g.geocode("Failville") is None
            assert get.call_count == 2          # retried after 10 minutes
    finally:
        g._fail_cache._clock = time.monotonic
    assert g.FAILURE_TTL_S <= 600


def test_geocode_caches_are_bounded():
    assert g._cache.maxsize == g._fail_cache.maxsize == 2000
    for i in range(2100):
        g._fail_cache.set(f"k{i}", True)
    assert len(g._fail_cache) == 2000


def test_embeddings_have_timeout_and_one_retry(monkeypatch):
    from backend.app.services import ai_service

    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    emb = ai_service._get_embeddings()
    _check(emb.request_timeout)
    assert emb.max_retries == 1
    assert emb.client._client.timeout.read == 20.0


def test_geocode_queue_wait_is_capped(monkeypatch):
    monkeypatch.setattr(g, "_MIN_INTERVAL_S", 1.0)
    monkeypatch.setattr(g, "_next_slot", time.monotonic() + 11)
    before = g._next_slot
    with patch.object(g.requests, "get") as get:
        assert g.geocode("Queuedville") is None
        get.assert_not_called()
    assert g._next_slot == before                      # nothing reserved
    assert g._fail_cache.get("queuedville", "miss") == "miss"   # not cached as a failure


def test_lazy_embeddings_build_on_first_use_only():
    from ai.services.embedding_cache import CachedEmbeddings, LazyEmbeddings

    built = []

    class Fake:
        def embed_query(self, t):
            return [1.0]

        def embed_documents(self, ts):
            return [[1.0] for _ in ts]

    def factory():
        built.append(1)
        return Fake()

    lazy = LazyEmbeddings(factory)
    cached = CachedEmbeddings(lazy)
    assert built == [] and not lazy.built
    assert cached.embed_query("a") == [1.0] and cached.embed_query("a") == [1.0]
    assert built == [1] and lazy.built


def test_warmup_does_not_import_openai_stack():
    import subprocess
    import sys
    code = ("import os; os.environ['OPENAI_API_KEY']='sk-x'\n"
            "from backend.app.services import ai_service\n"
            "ai_service._initialize_ai_sync()\n"
            "import sys; print('langchain_openai' in sys.modules, ai_service.ai_ready_now())")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True,
                         env={**__import__("os").environ, "PYTHONPATH": "."}, timeout=120)
    assert out.stdout.split()[-2:] == ["False", "True"], out.stderr[-500:]
