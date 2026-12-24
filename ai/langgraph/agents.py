"""
LangGraph agent nodes for TrailBlaze AI.
Each function takes a TrailBlazeState and returns a partial state update.
"""

import os
import time
from contextvars import ContextVar
from typing import Dict, Any, List, Optional

from langchain_openai import ChatOpenAI
from langchain_core.messages import HumanMessage, SystemMessage, AIMessage

from ai.langgraph.prompt import build_synth_messages, format_context_compact
from ai.langgraph.router_rules import rule_route, signals
from ai.langgraph.state import TrailBlazeState
from ai.langgraph.timing import current_timings, timed


# Token usage of every LLM call made while a sink is set (see ai_service.run_query).
usage_sink: ContextVar[Optional[List[Dict[str, Any]]]] = ContextVar(
    "usage_sink", default=None)


def _record_usage(messages: list, response) -> None:
    """Append this call's token counts to the active sink (chars/4 if unknown)."""
    sink = usage_sink.get()
    if sink is None:
        return
    meta = getattr(response, "usage_metadata", None) or {}
    if meta.get("input_tokens") is not None:
        sink.append({"input_tokens": int(meta.get("input_tokens") or 0),
                     "output_tokens": int(meta.get("output_tokens") or 0),
                     "estimated": False})
        return
    prompt = sum(len(str(getattr(m, "content", ""))) for m in messages)
    answer = len(str(getattr(response, "content", "")))
    sink.append({"input_tokens": max(1, prompt // 4),
                 "output_tokens": max(1, answer // 4), "estimated": True})


def _get_llm() -> ChatOpenAI:
    """Return a ChatOpenAI instance using env config (token usage is reported while streaming)."""
    model = os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini")
    return ChatOpenAI(model=model, temperature=0, stream_usage=True)


# ---------------------------------------------------------------------------
# Node 1: Router: classifies the query intent (rules first, the model only if unclear)
# ---------------------------------------------------------------------------

def rules_enabled() -> bool:
    return os.getenv("SPEED_ROUTER_RULES", "1") != "0"


def llm_route(query: str, chat_history: Optional[list]) -> Dict[str, Any]:
    """Ask the model for the route (trail, weather or both). The original router prompt."""
    llm = _get_llm()

    history_context = ""
    if chat_history:
        recent = chat_history[-4:]  # Last 2 turns
        history_context = "\n".join(
            f"{m['role'].upper()}: {m['content'][:200]}" for m in recent
        )
        history_context = f"\n\nRecent conversation:\n{history_context}\n"

    messages = [
        SystemMessage(content=(
            "You are a query classifier for a Colorado trail assistant. "
            "Classify the user query into exactly one category:\n"
            "- 'trail' if the user is asking about trail recommendations, difficulty, distance, scenery, or reviews.\n"
            "- 'weather' if the user is asking only about weather, lightning risk, or conditions.\n"
            "- 'both' if the query involves trail selection AND weather/conditions.\n"
            "Consider the conversation history to understand follow-up questions. "
            "For example, 'make it easier' after a trail recommendation is still a 'trail' query.\n"
            "Respond with ONLY one word: trail, weather, or both."
        )),
        HumanMessage(content=f"{history_context}Current query: {query}"),
    ]
    response = llm.invoke(messages)
    _record_usage(messages, response)
    route = response.content.strip().lower()

    if route not in ("trail", "weather", "both"):
        route = "both"

    return {"route": route, "route_method": "model"}


def route_query(query: str, chat_history: Optional[list]) -> Dict[str, Any]:
    """Route a question: national-park keywords and the rule router first, else the model."""
    if rules_enabled():
        hit = rule_route(query, chat_history)
    else:  # the old behavior: only the national-park keywords skip the model
        sig = signals(query)
        hit = rule_route(query, chat_history) if sig["national_park"] else None
    if hit is not None:
        return hit
    return llm_route(query, chat_history)


def router_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Classify the user query: 'trail', 'weather', 'both' or 'national_park'."""
    with timed("routing"):
        out = route_query(state["user_query"], state.get("chat_history"))
    tm = current_timings.get()
    if tm is not None:
        tm.flags["route_method"] = out.get("route_method")
    return out


# ---------------------------------------------------------------------------
# Node 2: Vector retrieval agent: searches FAISS for relevant trails
# ---------------------------------------------------------------------------

def resolve_place(query: str):
    """(place name, coords) for a place named in the query, else (None, None). Timed as geocode."""
    from ai.services.geocode import extract_place, geocode

    with timed("geocode"):
        place = extract_place(query)
        coords = geocode(place) if place else None
    return (place, coords) if coords else (None, None)


def vector_agent(state: TrailBlazeState, faiss_index) -> Dict[str, Any]:
    """
    Retrieve trail documents from FAISS and format them as context.
    Uses location-aware filtering when the user mentions a specific Colorado area.
    Passes source_filter/region_filter from state when set by router.
    """
    from ai.rag.retriever import retrieve_context, retrieve_near
    from ai.services.geography import resolve_location_managers

    t_start = time.perf_counter()
    tm = current_timings.get()
    embed_before = tm.ms.get("embedding", 0.0) if tm else 0.0
    geo_before = tm.ms.get("geocode", 0.0) if tm else 0.0

    source_filter = state.get("source_filter")
    region_filter = state.get("region_filter")
    query = state["user_query"]
    extra: Dict[str, Any] = {}
    docs = None
    notice = ""

    # Place-aware path: geocode the named place (the pipeline may already have) and
    # restrict to nearby trails
    place, coords = state.get("place_name"), state.get("place_coords")
    if not coords:
        place, coords = resolve_place(query)
    if coords:
        docs = retrieve_near(
            faiss_index, query, coords, radius_mi=25, pool=50, top_k=3,
            place_name=place.title(),
            filters={"source_filter": source_filter, "region_filter": region_filter},
        )
        extra = {"place_name": place, "place_coords": coords}
        if docs:
            radius = docs[0].metadata.get("place_radius_mi", 25)
            extra["place_radius_mi"] = radius
            extra["place_no_nearby"] = False
            notice = f"Trails below are within {radius:g} miles of {place.title()}.\n\n"
        else:
            docs = None
            extra["place_no_nearby"] = True
            notice = (
                f"No trails were found near {place.title()}; "
                "the trails below are general matches elsewhere.\n\n"
            )

    if docs is None:
        # If router set explicit filters (e.g. national_park), use those
        if source_filter or region_filter:
            docs = retrieve_context(
                faiss_index, query, top_k=3,
                source_filter=source_filter,
                region_filter=region_filter,
            )
        else:
            # Existing location_managers path
            location_managers = resolve_location_managers(query)
            docs = retrieve_context(
                faiss_index, query, top_k=3,
                location_managers=location_managers if location_managers else None,
            )
    context = notice + format_context_compact(docs)
    if tm is not None:
        spent = time.perf_counter() - t_start
        spent -= (tm.ms.get("embedding", 0.0) - embed_before) / 1000.0
        spent -= (tm.ms.get("geocode", 0.0) - geo_before) / 1000.0
        tm.add("retrieval", max(0.0, spent))
    return {"retrieved_docs": docs, "trail_context": context, **extra}


# ---------------------------------------------------------------------------
# Node 3: Weather agent: live weather from Open-Meteo (one cached call)
# ---------------------------------------------------------------------------

def weather_context_for(query: str, place_name: Optional[str], place_coords,
                        docs: Optional[list]) -> Dict[str, Any]:
    """Weather text for the place (else the first retrieved trail's area, else the query)."""
    from ai.services.weather import fetch_weather, fetch_weather_bundle

    with timed("weather"):
        weather_data, forecast_text, cache_hit = None, "", False
        location_name = "Central Colorado"
        coords = place_coords
        if coords:
            location_name = (place_name or "trail area").title()
        else:
            for doc in docs or []:
                lat, lng = doc.metadata.get("lat"), doc.metadata.get("lng")
                if lat and lng:
                    coords = (lat, lng)
                    location_name = doc.metadata.get("nearby_city", "") or "trail area"
                    break
        if coords:
            weather_data, forecast_text, cache_hit = fetch_weather_bundle(
                coords[0], coords[1], location_name)
        if weather_data is None:  # no known place: parse a location from the question
            weather_data = fetch_weather(query)
    tm = current_timings.get()
    if tm is not None:
        tm.flags["weather_cache_hit"] = cache_hit
        if "error" in weather_data:
            tm.flags["weather_error"] = True

    summary = weather_data.get("summary", "Weather data unavailable.")
    if "error" in weather_data:
        return {"weather_context": summary}
    details = [summary]
    if weather_data.get("safety_notes"):
        details.append("Safety alerts: " + " | ".join(weather_data["safety_notes"]))
    if forecast_text:
        details.append(forecast_text)
    return {"weather_context": "\n".join(details)}


def weather_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Fetch live weather; uses the named place, else the retrieved trails' area."""
    name, coords = state.get("place_name"), state.get("place_coords")
    if not coords and not state.get("retrieved_docs"):
        name, coords = resolve_place(state["user_query"])
    return weather_context_for(state["user_query"], name, coords, state.get("retrieved_docs"))


# ---------------------------------------------------------------------------
# Node 4: Synthesizer: combines all context into a final answer
# ---------------------------------------------------------------------------

def synth_messages(state: TrailBlazeState) -> list:
    return build_synth_messages(
        state["user_query"], state.get("trail_context", ""), state.get("weather_context", ""),
        state.get("chat_history", []), state.get("language", "en"))


def synthesizer_agent(state: TrailBlazeState) -> Dict[str, Any]:
    """Synthesize a final grounded answer from trail and weather context (not streamed)."""
    llm = _get_llm()
    messages = synth_messages(state)
    with timed("synthesis"):
        response = llm.invoke(messages)
    _record_usage(messages, response)
    return {"answer": response.content.strip()}
