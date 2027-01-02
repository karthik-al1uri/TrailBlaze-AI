"""Single source of truth for the chat model: provider, model id, client and parameters.

Env vars:
  CHAT_PROVIDER      "openai" (default) or "gemini"
  CHAT_MODEL         model id; else OPENAI_CHAT_MODEL (openai only); else the provider default
  OPENAI_API_KEY     key for the openai provider
  GEMINI_API_KEY     key for the gemini provider (Google's OpenAI-compatible endpoint)
  CHAT_FALLBACK_PROVIDER / CHAT_FALLBACK_MODEL   optional automatic fallback (off unless the
                     model is set; provider defaults to openai). See "Fallback chain" below.
  CHAT_FALLBACK_TIMEOUT_S   seconds to wait for the primary's first token / answer (default 6)

Rollback in one line: CHAT_MODEL=gpt-4o-mini (valid until OpenAI shuts it down, Jan 14 2027).
Embeddings are not handled here (text-embedding-3-small is unaffected).
"""

import asyncio
import contextvars
import logging
import os
import queue
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"

DEFAULT_MODELS = {
    "openai": "gpt-6-luna",
    "gemini": "gemini-3.1-flash-lite",
}
PROVIDERS = tuple(DEFAULT_MODELS)


def chat_provider() -> str:
    value = (os.getenv("CHAT_PROVIDER") or "openai").strip().lower()
    if value not in PROVIDERS:
        raise ValueError(f"CHAT_PROVIDER must be one of {PROVIDERS}, got {value!r}")
    return value


def chat_model() -> str:
    """CHAT_MODEL, then OPENAI_CHAT_MODEL (openai only), then the provider default."""
    provider = chat_provider()
    explicit = (os.getenv("CHAT_MODEL") or "").strip()
    if explicit:
        return explicit
    if provider == "openai":
        legacy = (os.getenv("OPENAI_CHAT_MODEL") or "").strip()
        if legacy:
            return legacy
    return DEFAULT_MODELS[provider]


def _client_kwargs_for(provider: str) -> Dict[str, Any]:
    if provider == "gemini":
        return {"api_key": os.getenv("GEMINI_API_KEY"), "base_url": GEMINI_BASE_URL}
    return {"api_key": os.getenv("OPENAI_API_KEY")}


def client_kwargs() -> Dict[str, Any]:
    """api_key and base_url for the OpenAI-compatible client of the current provider."""
    return _client_kwargs_for(chat_provider())


def _completions_url_for(provider: str) -> str:
    base = GEMINI_BASE_URL if provider == "gemini" else "https://api.openai.com/v1/"
    return base + "chat/completions"


def chat_completions_url() -> str:
    """Full chat-completions URL for raw httpx calls."""
    return _completions_url_for(chat_provider())


def api_key() -> str:
    return client_kwargs().get("api_key") or ""


def key_env_name() -> str:
    return "GEMINI_API_KEY" if chat_provider() == "gemini" else "OPENAI_API_KEY"


# Client timeouts (CR-08). httpx's read timeout applies to each wait for data, not to the whole
# response, so a long stream that keeps sending text is never cut; only a stalled one is.
# Order of the waits in the fallback chain: CHAT_FALLBACK_TIMEOUT_S (6 s, first token)
# < READ_TIMEOUT_S (20 s, idle) < _PRIMARY_HARD_TIMEOUT_S (30 s, abandoned primary).
CONNECT_TIMEOUT_S = 5.0
READ_TIMEOUT_S = 20.0
MAX_RETRIES = 1


def http_timeout(read: float = READ_TIMEOUT_S):
    """openai.Timeout (the httpx Timeout the SDK uses): connect 5 s, per-read (idle) `read` s,
    write 10 s, pool 5 s."""
    from openai import Timeout

    return Timeout(connect=CONNECT_TIMEOUT_S, read=read, write=10.0, pool=5.0)


def _openai_client(provider: str):
    from openai import AsyncOpenAI

    return AsyncOpenAI(timeout=http_timeout(), max_retries=MAX_RETRIES,
                       **_client_kwargs_for(provider))


def get_async_client():
    """An openai.AsyncOpenAI pointed at the current provider."""
    return _openai_client(chat_provider())


def completion_params(max_tokens: int = None, temperature: float = None) -> Dict[str, Any]:
    """Model id plus the token-limit and temperature params, in the form the model accepts.

    Use as `client.chat.completions.create(model=..., messages=..., **params)`; callers pass
    `**completion_params(...)` and never name a model or a token-limit key themselves.
    """
    return _params_for(chat_provider(), chat_model(), max_tokens, temperature)


def _params_for(provider: str, model: str, max_tokens: int = None,
                temperature: float = None) -> Dict[str, Any]:
    params: Dict[str, Any] = {"model": model}
    if max_tokens is not None:
        params[_token_limit_key(provider, model)] = max_tokens
    if temperature is not None and model_defaults(model).get("temperature") is not None:
        params["temperature"] = temperature
    effort = model_defaults(model).get("reasoning_effort")
    if effort:  # gpt-6-luna: "none", so reasoning tokens do not eat a small cap
        params["reasoning_effort"] = effort
    return params


def _token_limit_key(provider: str = None, model: str = None) -> str:
    # gpt-4o-* (the rollback model) takes max_tokens. Newer OpenAI models are documented to
    # want max_completion_tokens (TODO: verify gpt-6-luna; the probe hit a 429 no-credits).
    # Gemini/Gemma accept both (verified).
    model = model or chat_model()
    if (provider or chat_provider()) == "openai" and model.startswith("gpt-4o"):
        return "max_tokens"
    return "max_completion_tokens"


# Per-model call settings (lowest cost first). Verified with one tiny call on 2027-01-01:
# gpt-6-luna rejects temperature != 1 and reasoning_effort "minimal"; it accepts "none"
# (the lowest), "low", "medium", "high", "xhigh". Gemma writes its reasoning into the output
# (a <thought> block that is stripped), so it needs a larger cap.
MODEL_DEFAULTS: Dict[str, Dict[str, Any]] = {
    "gpt-6-luna": {"reasoning_effort": "none", "max_tokens": 400, "temperature": None},
    "gpt-4o-mini": {"max_tokens": 400, "temperature": 0},
    "gemini-3.1-flash-lite": {"max_tokens": 500, "temperature": 0},
    "gemma-4-31b-it": {"max_tokens": 1500, "temperature": 0},
}
FALLBACK_DEFAULTS: Dict[str, Any] = {"max_tokens": 500, "temperature": 0}


def model_defaults(model: str = None) -> Dict[str, Any]:
    """Call settings for the model: answer token cap, temperature (None = model default)
    and reasoning_effort where it applies."""
    return dict(MODEL_DEFAULTS.get(model or chat_model(), FALLBACK_DEFAULTS))


def _accepts_temperature() -> bool:
    return model_defaults().get("temperature") is not None


def get_chat_llm(**kwargs):
    """A LangChain chat model for the current provider. kwargs override the defaults."""
    return _chat_llm_for(chat_provider(), chat_model(), **kwargs)


def _chat_llm_for(provider: str, model: str, **kwargs):
    from langchain_openai import ChatOpenAI

    d = model_defaults(model)
    opts: Dict[str, Any] = {"model": model, "stream_usage": True,
                            "max_completion_tokens": d["max_tokens"],
                            "timeout": http_timeout(), "max_retries": MAX_RETRIES}
    if d.get("temperature") is not None:
        opts["temperature"] = d["temperature"]
    if d.get("reasoning_effort"):
        opts["reasoning_effort"] = d["reasoning_effort"]
    opts.update(_client_kwargs_for(provider))
    if "base_url" in opts:
        opts["openai_api_base"] = opts.pop("base_url")
    opts["openai_api_key"] = opts.pop("api_key")
    opts.update(kwargs)
    return ChatOpenAI(**opts)


# ---------------------------------------------------------------------------
# Fallback chain (off unless CHAT_FALLBACK_MODEL is set)
#
# The primary model is tried first. The call moves to the fallback model when the primary
# raises a 429 or rate-limit error, any other API or network error, or gives no first token
# (streaming) / no answer (non-streaming) within CHAT_FALLBACK_TIMEOUT_S. Only before any
# text has been produced: once the primary has streamed text, an error is not retried.
# One structured line "model_fallback primary=.. fallback=.. reason=429|error|timeout" is
# logged (model names and the reason only, never a prompt).
# ---------------------------------------------------------------------------

DEFAULT_FALLBACK_TIMEOUT_S = 6.0
_PRIMARY_HARD_TIMEOUT_S = 30.0  # caps an abandoned primary request (fallback mode only)


class ModelTarget:
    """One (provider, model) pair with the client settings needed to call it."""

    def __init__(self, provider: str, model: str) -> None:
        self.provider, self.model = provider, model

    @property
    def api_key(self) -> str:
        return _client_kwargs_for(self.provider).get("api_key") or ""

    @property
    def url(self) -> str:
        return _completions_url_for(self.provider)

    def client(self):
        """An openai.AsyncOpenAI pointed at this target's provider."""
        return _openai_client(self.provider)

    def params(self, max_tokens: int = None, temperature: float = None) -> Dict[str, Any]:
        """Like completion_params(), for this target's model."""
        return _params_for(self.provider, self.model, max_tokens, temperature)

    def chat_llm(self, **kwargs):
        return _chat_llm_for(self.provider, self.model, **kwargs)


def primary_target() -> ModelTarget:
    return ModelTarget(chat_provider(), chat_model())


def fallback_target() -> Optional[ModelTarget]:
    """The fallback model, or None when CHAT_FALLBACK_MODEL is not set (the default)."""
    model = (os.getenv("CHAT_FALLBACK_MODEL") or "").strip()
    if not model:
        return None
    provider = (os.getenv("CHAT_FALLBACK_PROVIDER") or "openai").strip().lower()
    if provider not in PROVIDERS:
        logger.warning("CHAT_FALLBACK_PROVIDER %r is not one of %s: fallback disabled",
                       provider, PROVIDERS)
        return None
    return ModelTarget(provider, model)


def fallback_timeout_s() -> float:
    try:
        value = float(os.getenv("CHAT_FALLBACK_TIMEOUT_S") or DEFAULT_FALLBACK_TIMEOUT_S)
    except ValueError:
        return DEFAULT_FALLBACK_TIMEOUT_S
    return value if value > 0 else DEFAULT_FALLBACK_TIMEOUT_S


def fallback_reason(exc: BaseException) -> str:
    """"429" (rate limit), "timeout" or "error" for an exception from a model call."""
    status = getattr(exc, "status_code", None)
    if status is None:
        status = getattr(getattr(exc, "response", None), "status_code", None)
    name = type(exc).__name__.lower()
    if status == 429 or "ratelimit" in name or "resource_exhausted" in str(exc)[:200].lower():
        return "429"
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError, FutureTimeout)) or "timeout" in name:
        return "timeout"
    return "error"


def log_fallback(primary: str, fallback: str, reason: str) -> None:
    """The structured model_fallback line: model names and the reason, nothing else."""
    logger.warning("model_fallback primary=%s fallback=%s reason=%s", primary, fallback, reason)


def _has_text(chunk) -> bool:
    return isinstance(getattr(chunk, "content", None), str) and bool(chunk.content)


_POOL = ThreadPoolExecutor(max_workers=16, thread_name_prefix="llm-fallback")


class FallbackLLM:
    """A LangChain-style model (`invoke`, `stream`) that falls back to a second model.

    After a call, `answered_model` is the model that answered and `fallback_reason` is
    "429" | "error" | "timeout" when the fallback answered, else None. One instance per
    request (it keeps that state).
    """

    def __init__(self, primary, fallback, primary_name: str, fallback_name: str,
                 timeout: float = DEFAULT_FALLBACK_TIMEOUT_S) -> None:
        self.primary, self.fallback = primary, fallback
        self.primary_name, self.fallback_name = primary_name, fallback_name
        self.timeout = timeout
        self.answered_model = primary_name
        self.fallback_reason: Optional[str] = None

    def _switch(self, reason: str) -> None:
        self.answered_model, self.fallback_reason = self.fallback_name, reason
        log_fallback(self.primary_name, self.fallback_name, reason)

    def invoke(self, messages):
        cx = contextvars.copy_context()
        fut = _POOL.submit(cx.run, self.primary.invoke, messages)
        try:
            return fut.result(timeout=self.timeout)
        except Exception as exc:
            fut.cancel()
            self._switch(fallback_reason(exc))
        return self.fallback.invoke(messages)

    def stream(self, messages):
        q: "queue.Queue" = queue.Queue()
        stop = threading.Event()

        def pump() -> None:
            try:
                for chunk in self.primary.stream(messages):
                    if stop.is_set():
                        return
                    q.put(("chunk", chunk))
                q.put(("end", None))
            except BaseException as exc:  # handed to the consumer
                q.put(("error", exc))

        _POOL.submit(contextvars.copy_context().run, pump)
        head, reason = [], None
        end_at = time.monotonic() + self.timeout
        try:
            while True:  # wait for the first text
                try:
                    kind, val = q.get(timeout=max(0.001, end_at - time.monotonic()))
                except queue.Empty:
                    reason = "timeout"
                    break
                if kind == "error":
                    reason = fallback_reason(val)
                    break
                if kind == "end":
                    reason = "error"  # finished without any text
                    break
                head.append(val)
                if _has_text(val):
                    break
            if reason is None:  # the primary is writing: stay with it, errors now surface
                yield from head
                while True:
                    kind, val = q.get()
                    if kind == "end":
                        return
                    if kind == "error":
                        raise val
                    yield val
            stop.set()
            self._switch(reason)
            yield from self.fallback.stream(messages)
        finally:
            stop.set()


def get_chat_llm_with_fallback(**kwargs):
    """The chat model for the current provider; wrapped with the fallback when one is set."""
    fb = fallback_target()
    if fb is None:
        return get_chat_llm(**kwargs)
    primary = primary_target()
    return FallbackLLM(
        # No retry on the primary: the fallback is the retry, and an abandoned request must end.
        primary.chat_llm(timeout=http_timeout(_PRIMARY_HARD_TIMEOUT_S), max_retries=0, **kwargs),
        fb.chat_llm(**kwargs),
        primary.model, fb.model, fallback_timeout_s())


def answering_model(llm) -> tuple:
    """(model name, fallback reason or None) for the model object that just answered."""
    return (getattr(llm, "answered_model", None) or chat_model(),
            getattr(llm, "fallback_reason", None))


async def acall_with_fallback(call, timeout: float = None) -> tuple:
    """Await `call(target)` on the primary model, else on the fallback (non-streaming).

    `call` is an async function taking a ModelTarget (use target.client(), target.params(),
    target.url, target.api_key). Returns (result, answering model name, fallback reason).
    """
    primary, fb = primary_target(), fallback_target()
    if fb is None:
        return await call(primary), primary.model, None
    try:
        return (await asyncio.wait_for(call(primary), timeout or fallback_timeout_s()),
                primary.model, None)
    except Exception as exc:
        reason = fallback_reason(exc)
        log_fallback(primary.model, fb.model, reason)
    return await call(fb), fb.model, reason


# ---------------------------------------------------------------------------
# Gemma writes its reasoning as a literal "<thought>...</thought>" block at the start of the
# content. It is stripped here, in one place, before anything is streamed or saved.
# ---------------------------------------------------------------------------

_THOUGHT_OPEN = "<thought>"
_THOUGHT_CLOSE = "</thought>"


def strip_thought(text: str) -> str:
    """Remove a leading <thought>...</thought> block (an unclosed one removes everything)."""
    stripper = ThoughtStripper()
    return (stripper.feed(text or "") + stripper.flush()).strip()


class ThoughtStripper:
    """Streaming form of strip_thought: feed chunks, get the text that is safe to show.

    Only a block at the very start of the content is removed. Text is held back until it is
    clear whether it begins with "<thought>"; a normal answer passes through after the first
    few characters. Call flush() at the end of the stream.
    """

    def __init__(self) -> None:
        self._buf = ""
        self._state = "start"  # start -> thought -> body

    def feed(self, chunk: str) -> str:
        if self._state == "body":
            return chunk
        if self._state == "after":  # just past </thought>: drop the blank space before the answer
            out = chunk.lstrip()
            if out:
                self._state = "body"
            return out
        self._buf += chunk
        if self._state == "start":
            head = self._buf.lstrip()
            if _THOUGHT_OPEN.startswith(head):  # empty or a prefix of the tag: keep waiting
                return ""
            if not head.startswith(_THOUGHT_OPEN):
                self._state, out, self._buf = "body", self._buf, ""
                return out
            self._state, self._buf = "thought", head[len(_THOUGHT_OPEN):]
        end = self._buf.find(_THOUGHT_CLOSE)
        if end < 0:
            self._buf = self._buf[-len(_THOUGHT_CLOSE):]  # the tag may be split across chunks
            return ""
        out = self._buf[end + len(_THOUGHT_CLOSE):].lstrip()
        self._state, self._buf = ("body" if out else "after"), ""
        return out

    def flush(self) -> str:
        """End of stream: text still held back (only a bare prefix of the tag can be)."""
        out = self._buf if self._state == "start" else ""
        self._buf, self._state = "", "body"
        return out
