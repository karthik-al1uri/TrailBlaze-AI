"""
Shared state definition for the TrailBlaze AI LangGraph execution.
All agents read from and write to this typed state dict.
"""

from typing import Any, TypedDict, List, Optional, Dict

from langchain_core.documents import Document


class TrailBlazeState(TypedDict):
    """State passed through the LangGraph nodes."""

    # User's original natural-language query
    user_query: str

    # Conversation history: list of {"role": "user"|"assistant", "content": str}
    chat_history: List[Dict[str, str]]

    # Routing decision: which agents should handle the query
    route: Optional[str]  # "trail", "weather", "both", "national_park"

    # How the route was chosen: "rule" (no model call) or "model"
    route_method: Optional[str]

    # Retrieved trail documents from FAISS
    retrieved_docs: List[Document]

    # Formatted context string built from retrieved docs
    trail_context: str

    # Weather context from Open-Meteo API
    weather_context: str

    # Optional filters for source/region-scoped retrieval
    source_filter: Optional[List[str]]
    region_filter: Optional[str]

    # Place-aware retrieval ("trails near Leadville")
    place_name: Optional[str]
    place_coords: Optional[tuple]
    place_radius_mi: Optional[float]
    place_no_nearby: bool

    # Response language: "en" or "es"
    language: str

    # Final synthesized answer
    answer: str

    # App context from the client (whitelisted by ai.langgraph.context.clean_app_context)
    app_context: Dict[str, Any]

    # What a follow-up refers to (ai.langgraph.context.resolve_followup)
    followup: Dict[str, Any]

    # Structured facts of the trails in the context, in order (context.trail_fact dicts)
    trail_facts: List[Dict[str, Any]]

    # The complete context block the synthesizer was given
    context_block: str

    # The trails the checked answer names, in order: ids for the UI's trail cards
    trail_ids: List[str]

    # Post-check report (invented ids/names, number fixes)
    postcheck: Dict[str, Any]

    # Trails the checked answer names, shaped like backend TrailReference (for the cards)
    trail_refs: List[Dict[str, Any]]

    # Real trails named in the conversation or app (shown, open, saved): trail_id and name
    known_trails: List[Dict[str, str]]

    # Notice line for the trail facts (for example "within 25 miles of Boulder")
    notice: str
