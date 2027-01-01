"""Single source of truth for the chat model: provider, model id, client and parameters.

Env vars:
  CHAT_PROVIDER      "openai" (default) or "gemini"
  CHAT_MODEL         model id; else OPENAI_CHAT_MODEL (openai only); else the provider default
  OPENAI_API_KEY     key for the openai provider
  GEMINI_API_KEY     key for the gemini provider (Google's OpenAI-compatible endpoint)

Rollback in one line: CHAT_MODEL=gpt-4o-mini (valid until OpenAI shuts it down, Jan 14 2027).
Embeddings are not handled here (text-embedding-3-small is unaffected).
"""

import os
from typing import Any, Dict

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


def client_kwargs() -> Dict[str, Any]:
    """api_key and base_url for the OpenAI-compatible client of the current provider."""
    if chat_provider() == "gemini":
        return {"api_key": os.getenv("GEMINI_API_KEY"), "base_url": GEMINI_BASE_URL}
    return {"api_key": os.getenv("OPENAI_API_KEY")}


def chat_completions_url() -> str:
    """Full chat-completions URL for raw httpx calls."""
    base = GEMINI_BASE_URL if chat_provider() == "gemini" else "https://api.openai.com/v1/"
    return base + "chat/completions"


def api_key() -> str:
    return client_kwargs().get("api_key") or ""


def key_env_name() -> str:
    return "GEMINI_API_KEY" if chat_provider() == "gemini" else "OPENAI_API_KEY"


def get_async_client():
    """An openai.AsyncOpenAI pointed at the current provider."""
    from openai import AsyncOpenAI

    return AsyncOpenAI(**client_kwargs())


def completion_params(max_tokens: int = None, temperature: float = None) -> Dict[str, Any]:
    """Model id plus the token-limit and temperature params, in the form the model accepts.

    Use as `client.chat.completions.create(model=..., messages=..., **params)`; callers pass
    `**completion_params(...)` and never name a model or a token-limit key themselves.
    """
    params: Dict[str, Any] = {"model": chat_model()}
    if max_tokens is not None:
        params[_token_limit_key()] = max_tokens
    if temperature is not None and _accepts_temperature():
        params["temperature"] = temperature
    return params


def _token_limit_key() -> str:
    # gpt-4o-* (the rollback model) takes max_tokens. Newer OpenAI models are documented to
    # want max_completion_tokens (TODO: verify gpt-6-luna; the probe hit a 429 no-credits).
    # Gemini/Gemma accept both (verified).
    model = chat_model()
    if chat_provider() == "openai" and model.startswith("gpt-4o"):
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
    from langchain_openai import ChatOpenAI

    d = model_defaults()
    opts: Dict[str, Any] = {"model": chat_model(), "stream_usage": True,
                            "max_completion_tokens": d["max_tokens"]}
    if d.get("temperature") is not None:
        opts["temperature"] = d["temperature"]
    if d.get("reasoning_effort"):
        opts["reasoning_effort"] = d["reasoning_effort"]
    opts.update(client_kwargs())
    if "base_url" in opts:
        opts["openai_api_base"] = opts.pop("base_url")
    opts["openai_api_key"] = opts.pop("api_key")
    opts.update(kwargs)
    return ChatOpenAI(**opts)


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
