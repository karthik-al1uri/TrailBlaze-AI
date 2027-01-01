"""The rule router: clear questions are routed without a model call, unclear ones return None."""

import json
from pathlib import Path

import pytest

from ai.langgraph import agents
from ai.langgraph.router_rules import norm, rule_route, signals

QUESTIONS = json.loads(
    (Path(__file__).resolve().parents[1] / "eval" / "speed_questions.json").read_text())["questions"]

# Questions that were NOT used to write the rules. (question, expected route or None = ask the model)
HELD_OUT = [
    ("Show me beginner-friendly hikes with a lake near Frisco", "trail"),
    ("Any dog friendly trails around Fort Collins?", "trail"),
    ("long hard hikes over 10 miles near Telluride", "trail"),
    ("what's the forecast for Crested Butte this weekend", "weather"),
    ("Is it going to rain in Boulder today?", "weather"),
    ("how cold is it in Leadville right now", "weather"),
    ("Will it snow near Winter Park tomorrow?", "weather"),
    ("Best easy loop near Colorado Springs and is lightning expected?", "both"),
    ("Moderate hike near Salida, what's the wind like?", "both"),
    ("recommend a trail in Durango given the weather", "both"),
    ("Is Bear Lake crowded?", "national_park"),
    ("hikes in Rocky Mountain National Park with waterfalls", "national_park"),
    ("What's the weather like on Trail Ridge Road?", "national_park"),
    ("weather for hiking", None),   # weather only, or both? ask the model
    ("tell me something fun", None),
    ("hello", None),
    ("thanks!", None),
    ("and then?", None),
    ("¿Cuál es el clima en Boulder hoy?", None),  # not English: the model decides
]


def test_norm_matches_the_search_parser():
    assert norm("  Café   Trail & Co.! ") == "cafe trail and co"
    assert norm("") == ""


@pytest.mark.parametrize("q", QUESTIONS, ids=lambda q: f"q{q['id']}")
def test_bench_questions_never_misrouted(q):
    hit = rule_route(q["query"], q.get("history"))
    assert hit is None or hit["route"] == q["route"]


def test_bench_questions_mostly_need_no_model():
    undecided = [q["id"] for q in QUESTIONS if rule_route(q["query"], q.get("history")) is None]
    assert undecided == [17, 18]  # the two vague ones


@pytest.mark.parametrize("query,expected", HELD_OUT)
def test_held_out(query, expected):
    hit = rule_route(query)
    assert (hit["route"] if hit else None) == expected


def test_national_park_sets_filters():
    hit = rule_route("Is Longs Peak doable for a beginner?")
    assert hit == {"route": "national_park", "source_filter": ["NPS"],
                   "region_filter": "Rocky Mountains", "route_method": "rule"}


def test_signals_report_what_was_found():
    s = signals("easy dog-friendly hike near Boulder under 5 miles, what's the forecast?")
    assert {"easy", "miles", "dogs"} <= set(s["trail"]) and s["weather"] == ["forecast"]
    assert s["place"] == "boulder" and s["near_place"]


def test_router_agent_skips_the_model_for_clear_questions(monkeypatch):
    def no_model():
        raise AssertionError("the model must not be called")

    monkeypatch.setattr(agents, "_get_llm", no_model)
    out = agents.router_agent({"user_query": "Easy hikes near Boulder", "chat_history": []})
    assert out["route"] == "trail" and out["route_method"] == "rule"


class _Model:
    """Answers the classifier with a fixed label."""

    def __init__(self, label):
        self.label = label

    def invoke(self, messages):
        from langchain_core.messages import AIMessage
        return AIMessage(content=self.label)


def test_router_agent_asks_the_model_for_unclear_ones(monkeypatch):
    monkeypatch.setattr(agents, "_get_llm", lambda: _Model("trail"))
    out = agents.router_agent({"user_query": "Surprise me", "chat_history": []})
    assert out["route"] == "trail" and out["route_method"] == "model"


def test_rules_can_be_switched_off(monkeypatch):
    monkeypatch.setenv("SPEED_ROUTER_RULES", "0")
    monkeypatch.setattr(agents, "_get_llm", lambda: _Model("trail"))
    out = agents.router_agent({"user_query": "Easy hikes near Boulder", "chat_history": []})
    assert out["route_method"] == "model"
    np = agents.router_agent({"user_query": "hikes at Bear Lake", "chat_history": []})
    assert np["route"] == "national_park" and np["route_method"] == "rule"  # keywords always skip the model
