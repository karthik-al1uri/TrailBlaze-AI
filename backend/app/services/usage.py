"""LLM token usage and cost logging (collection `ai_usage`, one doc per route call)."""

import logging
from datetime import datetime, timezone
from typing import Optional

from backend.app.database import get_db

logger = logging.getLogger(__name__)

# USD per 1M tokens: (input, output)
PRICES = {
    "gpt-6-luna": (0.10, 0.50),
    "gpt-4o-mini": (0.15, 0.60),  # rollback model, shut down by OpenAI on 2027-01-14
    # TODO: verify (paid tier; pricing page was read from a truncated summary)
    "gemini-3.1-flash-lite": (0.25, 1.50),
    # Free tier only, no paid tier exists; cost is 0.0 while on the free tier
    "gemma-4-31b-it": (0.0, 0.0),
    "text-embedding-3-small": (0.02, 0.0),
}
DEFAULT_MODEL = "gpt-6-luna"  # price fallback for unknown models


def estimate_tokens(text: str) -> int:
    return max(1, len(text or "") // 4)


def cost_usd(model: str, input_tokens: int, output_tokens: int) -> tuple[float, bool]:
    """Return (cost, price_known). Unknown models use gpt-6-luna prices."""
    known = model in PRICES
    p_in, p_out = PRICES.get(model, PRICES[DEFAULT_MODEL])
    return round((input_tokens * p_in + output_tokens * p_out) / 1_000_000, 8), known


def usage_from_openai(usage: Optional[dict], prompt_text: str, answer_text: str):
    """(input, output, estimated) from an OpenAI usage dict, else chars/4."""
    if usage and usage.get("prompt_tokens") is not None:
        return (int(usage.get("prompt_tokens") or 0),
                int(usage.get("completion_tokens") or 0), False)
    return estimate_tokens(prompt_text), estimate_tokens(answer_text), True


async def log_usage(uid: Optional[str], route: str, model: str,
                    input_tokens: int, output_tokens: int,
                    estimated: bool = False, timings: Optional[dict] = None,
                    outcome: Optional[str] = None, route_label: Optional[str] = None,
                    cached: bool = False, fallback_reason: Optional[str] = None,
                    calls: Optional[list] = None) -> None:
    """Write one ai_usage doc; never raises.

    `timings` (step name to milliseconds), `outcome` (ok, error, cancelled), the route
    label and `cached` are numbers and labels only: never a prompt or an answer.
    `model` is the model that answered; `fallback_reason` (429, error, timeout) is set when
    the fallback model answered. `calls` (each with its own model and token counts) prices
    a request whose calls ran on different models; the cost is the sum.
    """
    try:
        now = datetime.now(timezone.utc)
        cost, known = cost_usd(model, input_tokens, output_tokens)
        if calls and any(c.get("model") for c in calls):
            priced = [cost_usd(c.get("model") or model, c["input_tokens"], c["output_tokens"])
                      for c in calls]
            cost, known = round(sum(p[0] for p in priced), 8), all(p[1] for p in priced)
        doc = {
            "day": f"{now:%Y-%m-%d}", "created_at": now, "uid": uid,
            "route": route, "model": model,
            "input_tokens": input_tokens, "output_tokens": output_tokens,
            "estimated": bool(estimated or not known), "cost_usd": cost,
        }
        if fallback_reason:
            doc["fallback_reason"] = fallback_reason
        if timings:
            doc["timings"] = {k: float(v) for k, v in timings.items()}
            doc["outcome"] = outcome or "ok"
            doc["route_label"] = route_label
            doc["cached"] = bool(cached)
        await get_db().ai_usage.insert_one(doc)
    except Exception as exc:
        logger.warning("ai_usage log failed: %s", type(exc).__name__)
