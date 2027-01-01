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


def _accepts_temperature() -> bool:
    # TODO: verify gpt-6-luna; if it rejects temperature, return False for it here.
    return True


def get_chat_llm(**kwargs):
    """A LangChain chat model for the current provider. kwargs override the defaults."""
    from langchain_openai import ChatOpenAI

    opts: Dict[str, Any] = {"model": chat_model(), "temperature": 0, "stream_usage": True}
    opts.update(client_kwargs())
    if "base_url" in opts:
        opts["openai_api_base"] = opts.pop("base_url")
    opts["openai_api_key"] = opts.pop("api_key")
    opts.update(kwargs)
    return ChatOpenAI(**opts)
