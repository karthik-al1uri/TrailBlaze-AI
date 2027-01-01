"""Fallback chain: 429, error and timeout fall back; text already streamed never does."""

import logging
import time

import pytest
from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

from ai import llm_config as cfg

MSGS = [HumanMessage(content="a secret prompt about Boulder")]


class RateLimitError(Exception):
    status_code = 429


class Fake:
    """invoke returns `text`; stream yields its words. delay_s slows the first output."""

    def __init__(self, text="ok", delay_s=0.0, error=None, error_after=None):
        self.text, self.delay_s, self.error, self.error_after = text, delay_s, error, error_after
        self.calls = 0

    def invoke(self, messages):
        self.calls += 1
        time.sleep(self.delay_s)
        if self.error:
            raise self.error
        return AIMessage(content=self.text)

    def stream(self, messages):
        self.calls += 1
        time.sleep(self.delay_s)
        if self.error and self.error_after is None:
            raise self.error
        for i, w in enumerate(self.text.split(" ")):
            if self.error and i == self.error_after:
                raise self.error
            yield AIMessageChunk(content=w + " ")


def chain(primary, fallback=None, timeout=0.3):
    return cfg.FallbackLLM(primary, fallback or Fake("from fallback"), "model-a", "model-b", timeout)


def text(chunks):
    return "".join(c.content for c in chunks)


@pytest.mark.parametrize("error,reason", [
    (RateLimitError("slow down"), "429"),
    (ConnectionError("dropped"), "error"),
])
def test_invoke_falls_back_on_error(error, reason):
    llm = chain(Fake(error=error))
    assert llm.invoke(MSGS).content == "from fallback"
    assert (llm.answered_model, llm.fallback_reason) == ("model-b", reason)


def test_invoke_falls_back_on_timeout():
    llm = chain(Fake("slow", delay_s=1.0), timeout=0.2)
    t = time.perf_counter()
    assert llm.invoke(MSGS).content == "from fallback"
    assert time.perf_counter() - t < 0.9
    assert (llm.answered_model, llm.fallback_reason) == ("model-b", "timeout")


def test_invoke_keeps_the_primary_when_it_answers():
    llm = chain(Fake("primary answer"))
    assert llm.invoke(MSGS).content == "primary answer"
    assert (llm.answered_model, llm.fallback_reason) == ("model-a", None)


@pytest.mark.parametrize("error,reason", [
    (RateLimitError("slow down"), "429"),
    (ConnectionError("dropped"), "error"),
])
def test_stream_falls_back_before_any_text(error, reason):
    llm = chain(Fake(error=error))
    assert text(llm.stream(MSGS)).strip() == "from fallback"
    assert (llm.answered_model, llm.fallback_reason) == ("model-b", reason)


def test_stream_falls_back_on_first_token_timeout():
    llm = chain(Fake("late words", delay_s=1.0), timeout=0.2)
    t = time.perf_counter()
    assert text(llm.stream(MSGS)).strip() == "from fallback"
    assert time.perf_counter() - t < 0.9
    assert llm.fallback_reason == "timeout"


def test_stream_falls_back_when_the_primary_ends_with_no_text():
    class Empty(Fake):
        def stream(self, messages):
            yield AIMessageChunk(content="")

    llm = chain(Empty())
    assert text(llm.stream(MSGS)).strip() == "from fallback"
    assert llm.fallback_reason == "error"


def test_no_fallback_once_text_has_started():
    fallback = Fake("from fallback")
    llm = chain(Fake("one two three four", error=ConnectionError("dropped"), error_after=2), fallback)
    got = []
    with pytest.raises(ConnectionError):
        for c in llm.stream(MSGS):
            got.append(c)
    assert text(got) == "one two "  # what was streamed stays; the error surfaces
    assert fallback.calls == 0
    assert (llm.answered_model, llm.fallback_reason) == ("model-a", None)


def test_a_slow_second_half_is_not_a_timeout():
    """The timeout is for the first token only."""
    class Slowly(Fake):
        def stream(self, messages):
            yield AIMessageChunk(content="first ")
            time.sleep(0.5)
            yield AIMessageChunk(content="second")

    fallback = Fake()
    llm = chain(Slowly(), fallback, timeout=0.2)
    assert text(llm.stream(MSGS)) == "first second"
    assert fallback.calls == 0 and llm.fallback_reason is None


def test_log_line_has_models_and_reason_only(caplog):
    llm = chain(Fake(error=RateLimitError("429 for: a secret prompt about Boulder")))
    with caplog.at_level(logging.WARNING, logger="ai.llm_config"):
        llm.invoke(MSGS)
    lines = [m for m in caplog.messages if m.startswith("model_fallback")]
    assert lines == ["model_fallback primary=model-a fallback=model-b reason=429"]
    assert "secret" not in caplog.text and "Boulder" not in caplog.text


def test_fallback_is_off_by_default_and_configured_by_env(monkeypatch):
    for k in ("CHAT_FALLBACK_PROVIDER", "CHAT_FALLBACK_MODEL", "CHAT_FALLBACK_TIMEOUT_S"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setenv("GEMINI_API_KEY", "g-test")
    assert cfg.fallback_target() is None
    assert cfg.fallback_timeout_s() == 6.0
    assert not isinstance(cfg.get_chat_llm_with_fallback(), cfg.FallbackLLM)
    monkeypatch.setenv("CHAT_FALLBACK_PROVIDER", "openai")
    monkeypatch.setenv("CHAT_FALLBACK_MODEL", "gpt-6-luna")
    monkeypatch.setenv("CHAT_FALLBACK_TIMEOUT_S", "2.5")
    monkeypatch.setenv("CHAT_PROVIDER", "gemini")
    monkeypatch.setenv("CHAT_MODEL", "gemma-4-31b-it")
    t = cfg.fallback_target()
    assert (t.provider, t.model) == ("openai", "gpt-6-luna")
    assert cfg.fallback_timeout_s() == 2.5
    llm = cfg.get_chat_llm_with_fallback()
    assert isinstance(llm, cfg.FallbackLLM)
    assert (llm.primary_name, llm.fallback_name) == ("gemma-4-31b-it", "gpt-6-luna")
    # the fallback uses its own per-model defaults and provider, not the primary's
    assert llm.fallback.max_tokens == cfg.MODEL_DEFAULTS["gpt-6-luna"]["max_tokens"]
    assert llm.primary.max_tokens == cfg.MODEL_DEFAULTS["gemma-4-31b-it"]["max_tokens"]
    assert "generativelanguage" in str(llm.primary.openai_api_base)
    assert not llm.fallback.openai_api_base
    assert t.params(max_tokens=10) == {"model": "gpt-6-luna", "max_completion_tokens": 10,
                                       "reasoning_effort": "none"}


def test_fallback_reason_classification():
    assert cfg.fallback_reason(RateLimitError("x")) == "429"
    assert cfg.fallback_reason(type("RateLimitError", (Exception,), {})("x")) == "429"
    assert cfg.fallback_reason(TimeoutError()) == "timeout"
    assert cfg.fallback_reason(ValueError("x")) == "error"


@pytest.mark.asyncio
async def test_async_helper_falls_back(monkeypatch, caplog):
    import asyncio

    monkeypatch.setenv("CHAT_FALLBACK_MODEL", "gpt-4o-mini")
    monkeypatch.setenv("CHAT_FALLBACK_TIMEOUT_S", "0.2")
    monkeypatch.delenv("CHAT_PROVIDER", raising=False)
    monkeypatch.delenv("CHAT_MODEL", raising=False)
    monkeypatch.delenv("OPENAI_CHAT_MODEL", raising=False)
    seen = []

    async def ok(t):
        seen.append(t.model)
        return t.model

    assert await cfg.acall_with_fallback(ok) == ("gpt-6-luna", "gpt-6-luna", None)

    async def rate_limited(t):
        seen.append(t.model)
        if t.model == "gpt-6-luna":
            raise RateLimitError("429")
        return t.model

    with caplog.at_level(logging.WARNING, logger="ai.llm_config"):
        assert await cfg.acall_with_fallback(rate_limited) == ("gpt-4o-mini", "gpt-4o-mini", "429")

    async def slow(t):
        if t.model == "gpt-6-luna":
            await asyncio.sleep(2)
        return t.model

    t = time.perf_counter()
    assert await cfg.acall_with_fallback(slow) == ("gpt-4o-mini", "gpt-4o-mini", "timeout")
    assert time.perf_counter() - t < 1.0
    assert "model_fallback primary=gpt-6-luna fallback=gpt-4o-mini reason=timeout" in caplog.messages

    async def down(t):
        raise ConnectionError("down")

    with pytest.raises(ConnectionError):  # both failed: the caller's usual error path
        await cfg.acall_with_fallback(down)
