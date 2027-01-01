"""Provider/model selection, client params, pricing and the no-hard-coded-model guard."""

import pathlib

import pytest

from ai import llm_config as cfg
from backend.app.services.usage import cost_usd

ROOT = pathlib.Path(__file__).resolve().parents[2]


@pytest.fixture(autouse=True)
def _clean(monkeypatch):
    for k in ("CHAT_PROVIDER", "CHAT_MODEL", "OPENAI_CHAT_MODEL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-openai")
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini")


def test_defaults():
    assert cfg.chat_provider() == "openai"
    assert cfg.chat_model() == "gpt-6-luna"


def test_precedence_chat_model_over_legacy(monkeypatch):
    monkeypatch.setenv("OPENAI_CHAT_MODEL", "legacy-model")
    assert cfg.chat_model() == "legacy-model"
    monkeypatch.setenv("CHAT_MODEL", "new-model")
    assert cfg.chat_model() == "new-model"


def test_legacy_env_ignored_for_gemini(monkeypatch):
    monkeypatch.setenv("CHAT_PROVIDER", "gemini")
    monkeypatch.setenv("OPENAI_CHAT_MODEL", "gpt-4o-mini")
    assert cfg.chat_model() == "gemini-3.1-flash-lite"
    monkeypatch.setenv("CHAT_MODEL", "gemma-4-31b-it")
    assert cfg.chat_model() == "gemma-4-31b-it"


def test_bad_provider(monkeypatch):
    monkeypatch.setenv("CHAT_PROVIDER", "nope")
    with pytest.raises(ValueError):
        cfg.chat_provider()


def test_gemini_base_url_and_key(monkeypatch):
    monkeypatch.setenv("CHAT_PROVIDER", "gemini")
    kw = cfg.client_kwargs()
    assert kw == {"api_key": "test-gemini",
                  "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/"}
    assert cfg.chat_completions_url().endswith("/v1beta/openai/chat/completions")
    llm = cfg.get_chat_llm()
    assert llm.model_name == "gemini-3.1-flash-lite"
    assert llm.openai_api_base == kw["base_url"]
    assert llm.openai_api_key.get_secret_value() == "test-gemini"
    assert llm.temperature == 0 and llm.stream_usage is True


def test_openai_client_uses_openai_key():
    assert cfg.client_kwargs() == {"api_key": "sk-test-openai"}
    assert cfg.chat_completions_url() == "https://api.openai.com/v1/chat/completions"
    llm = cfg.get_chat_llm()
    assert llm.model_name == "gpt-6-luna"
    assert llm.openai_api_key.get_secret_value() == "sk-test-openai"


def test_rollback_restores_old_behaviour(monkeypatch):
    monkeypatch.setenv("CHAT_MODEL", "gpt-4o-mini")
    assert cfg.chat_model() == "gpt-4o-mini"
    assert cfg.get_chat_llm().model_name == "gpt-4o-mini"
    assert cfg.completion_params(max_tokens=120, temperature=0.4) == {
        "model": "gpt-4o-mini", "max_tokens": 120, "temperature": 0.4}


def test_new_models_use_max_completion_tokens(monkeypatch):
    assert cfg.completion_params(max_tokens=5)["max_completion_tokens"] == 5
    monkeypatch.setenv("CHAT_PROVIDER", "gemini")
    assert "max_completion_tokens" in cfg.completion_params(max_tokens=5)


def test_pricing_new_models():
    assert cost_usd("gpt-6-luna", 1_000_000, 1_000_000) == (0.60, True)
    assert cost_usd("gpt-4o-mini", 1_000_000, 1_000_000) == (0.75, True)
    assert cost_usd("gemini-3.1-flash-lite", 1_000_000, 1_000_000) == (1.75, True)
    assert cost_usd("gemma-4-31b-it", 1_000_000, 1_000_000) == (0.0, True)


def test_unknown_model_falls_back_to_luna_prices():
    assert cost_usd("mystery", 1_000_000, 1_000_000) == (0.60, False)


_ALLOWED = {
    "ai/llm_config.py", "backend/app/services/usage.py",
    # prose only, not model calls (docs diagram and a benchmark docstring)
    "docs/assets/diagrams/src/make_diagrams.py", "scripts/bench_speed.py",
    # the comparison harness lists gpt-4o-mini as a model to evaluate (owner decision), not a call
    "scripts/eval_models.py",
}


def test_no_hardcoded_retired_model_string():
    offenders = []
    for path in ROOT.rglob("*.py"):
        rel = path.relative_to(ROOT).as_posix()
        parts = rel.split("/")
        if any(p in (".venv", "node_modules", "tests", "__pycache__") for p in parts):
            continue
        if path.name.startswith("test_") or path.name == "conftest.py" or rel in _ALLOWED:
            continue
        if "gpt-4o-mini" in path.read_text(errors="ignore"):
            offenders.append(rel)
    assert not offenders, offenders


def test_per_model_defaults_lowest_cost_settings(monkeypatch):
    from ai.llm_config import get_chat_llm, model_defaults
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    luna = model_defaults("gpt-6-luna")
    assert luna["reasoning_effort"] == "none" and luna["max_tokens"] == 400 and luna["temperature"] is None
    assert model_defaults("gpt-4o-mini")["temperature"] == 0
    assert model_defaults("gemma-4-31b-it")["max_tokens"] > 400          # its <thought> block counts
    monkeypatch.setenv("CHAT_MODEL", "gpt-6-luna")
    llm = get_chat_llm()
    assert llm.reasoning_effort == "none" and llm.max_tokens == 400
    assert llm.temperature is None                                       # luna rejects temperature 0
    monkeypatch.setenv("CHAT_MODEL", "gpt-4o-mini")
    assert get_chat_llm().temperature == 0


def test_completion_params_carry_luna_settings_for_narrate_and_itineraries(monkeypatch):
    from ai.llm_config import ModelTarget, completion_params
    monkeypatch.setenv("CHAT_MODEL", "gpt-6-luna")
    for p in (completion_params(max_tokens=120, temperature=0.4),
              ModelTarget("openai", "gpt-6-luna").params(max_tokens=120, temperature=0.4)):
        assert p == {"model": "gpt-6-luna", "max_completion_tokens": 120, "reasoning_effort": "none"}
    mini = ModelTarget("openai", "gpt-4o-mini").params(max_tokens=120, temperature=0.4)
    assert mini == {"model": "gpt-4o-mini", "max_tokens": 120, "temperature": 0.4}
