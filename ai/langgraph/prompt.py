"""Prompt building for the synthesizer: only the trail fields the answer needs.

Grounding rules are kept as they were (exact name, distance, difficulty, elevation and
location from the context; honest when the area has no trails; weather warnings;
language). Only the wording is shorter, the per-trail context drops text that repeats
fields already listed, and the history is trimmed.
"""

import re
from typing import Any, Dict, List, Optional

from langchain_core.documents import Document
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

MAX_HISTORY_MESSAGES = 4
MAX_ASSISTANT_CHARS = 500
MAX_USER_CHARS = 300
MAX_REVIEW_CHARS = 240

_TYPE = re.compile(r"Trail type: ([^.]+)\.")
_SURFACE = re.compile(r"Surface: ([^.]+)\.")


def _val(v: Any, unit: str = "") -> str:
    return f"{v}{unit}" if v not in (None, "", "unknown") else "not listed"


def format_context_compact(documents: List[Document]) -> str:
    """Per-trail context with only the fields an answer uses (no repeated description)."""
    if not documents:
        return "No relevant trail information found."
    sections = []
    if any(d.metadata.get("filter_fallback") for d in documents):
        sections.append("[Note: No trails found matching filters — showing general results]")
    for i, doc in enumerate(documents, 1):
        m = doc.metadata
        lines = [f"Trail {i}: {m.get('name', 'Unknown')}"]
        who = [f"{k}: {m[f]}" for k, f in (("Source", "source"), ("Manager", "manager"),
                                            ("Region", "region")) if m.get(f)]
        if who:
            lines.append("  " + " | ".join(who))
        loc = f"  Location: {m.get('location', 'N/A')}"
        dist = m.get("distance_from_place_mi")
        if dist is not None and m.get("place_name"):
            loc = f"  Location: {dist:g} mi from {m['place_name']} ({m.get('location', 'N/A')})"
        if m.get("nearby_city"):
            loc += f" (near {m['nearby_city']})"
        lines.append(loc)
        lines.append(f"  Difficulty: {_val(m.get('difficulty'))}")
        hid = m.get("hidden_fields") or []
        lines.append("  Distance: not reliable for this trail" if "length" in hid
                     else f"  Distance: {_val(m.get('distance_miles'), ' miles')}")
        lines.append("  Elevation Gain: not reliable for this trail" if "elevation" in hid
                     else f"  Elevation Gain: {_val(m.get('elevation_gain_ft'), ' ft')}")
        text = doc.page_content or ""
        extras = []
        for label, rx in (("Type", _TYPE), ("Surface", _SURFACE)):
            hit = rx.search(text)
            if hit:
                extras.append(f"{label}: {hit.group(1)}")
        if m.get("dogs"):
            extras.append(f"Dogs: {m['dogs']}")
        if extras:
            lines.append("  " + " | ".join(extras))
        # Any "User reviews:" text in an older index is synthetic (CR-06): never shown to the model.
        sections.append("\n".join(lines))
    return "\n\n".join(sections)


def build_history_messages(chat_history: List[Dict[str, str]]) -> list:
    """The last two turns, with long messages cut (an old answer need not be repeated in full)."""
    msgs = []
    for msg in (chat_history or [])[-MAX_HISTORY_MESSAGES:]:
        if msg.get("role") == "user":
            msgs.append(HumanMessage(content=msg["content"][:MAX_USER_CHARS]))
        elif msg.get("role") == "assistant":
            msgs.append(AIMessage(content=msg["content"][:MAX_ASSISTANT_CHARS]))
    return msgs


ANSWER_RULES = (
    "ANSWER RULES:\n"
    "A. Order: a direct answer first (one or two sentences), then the trails (each **bold** "
    "name exactly as in TRAIL FACTS, with a short reason), then at most 2-3 short tips. "
    "Never print trail_id values. Keep the whole answer under about 150 words.\n"
    "B. If MISSING DETAILS lists something that changes the answer, ask ONE short clarifying "
    "question (no trails, no long text) instead of guessing. If the user's own words already "
    "give it, do not ask.\n"
    "C. Say plainly what is not known: no trail data, a stale or missing condition report, a "
    "day beyond the forecast, a place outside Colorado. Then suggest what the app can show "
    "(the Explore map, filters, or a trail's detail page). Never fill a gap with a guess.\n"
    "D. Add one short safety note when the weather, season, altitude, avalanche or closure "
    "facts call for it (snow, storms, cold, summer afternoon lightning above treeline, a "
    "closure or NPS alert). Do not add one when nothing calls for it.\n"
    "E. Off-topic requests and places outside Colorado: one or two polite sentences, say you "
    "help with Colorado trails, and offer a related thing you can do. Name no trails.\n"
    "F. Follow-ups: use CONVERSATION and APP CONTEXT. 'The second one' means item 2 of the "
    "trails already shown. Use only facts from TRAIL FACTS for any trail you name; a trail "
    "that is not listed there does not exist for you. State a length, elevation gain or "
    "difficulty only as written there. A length, time or elevation gain marked 'not reliable "
    "for this trail' is never stated, estimated or compared; say that it is not reliable.\n"
)


def system_prompt(language: str) -> str:
    lang = "Spanish (espa\u00f1ol)" if language == "es" else "English"
    return (
        "You are TrailBlaze AI, a Colorado trail planning assistant.\n"
        "STRICT RULES:\n"
        "1. ONLY recommend trails in the Retrieved Context. Never invent trail names, "
        "locations or details.\n"
        "2. Use the EXACT name, distance, difficulty, elevation and location from the context "
        "(a value marked 'not reliable for this trail' is not given: do not state or guess it). "
        "Do not change or embellish them, and never contradict them (an Easy 0.2 mi trail is "
        "not challenging).\n"
        "3. The Location line says where the trail really is; do not assume another area.\n"
        "4. If the trails do not match the requested area, say so honestly: 'I found these "
        "trails in [actual location]; our database may not have trails in [requested area] "
        "yet.' Exception: a Location line saying 'N mi from <place>' IS near that place; never "
        "claim the database lacks trails there.\n"
        "5. WEATHER (critical): if the weather shows snow, temperatures under 32\u00b0F, "
        "thunderstorms or other danger, WARN prominently at the top. Advise AGAINST hiking "
        "there if severe (heavy snow, ice, below 15\u00b0F, active storms) and suggest "
        "better-weather alternatives if possible. If moderate (light snow, above 25\u00b0F), "
        "still recommend with gear advice (traction, layers). When weather data is available "
        "include a '### Weather Conditions' section with specific temperatures, snowfall "
        "and wind.\n"
        "6. For follow-ups ('make it easier', 'tell me more') use the conversation history.\n"
        "7. Use markdown: **bold** trail names, bullet lists, ### headings. Be concise and "
        "actionable.\n"
        f"8. Respond in: {lang}.\n" + ANSWER_RULES
    )


def build_synth_messages(query: str, trail_context: str, weather_context: str,
                         chat_history: List[Dict[str, str]], language: str,
                         context_block: Optional[str] = None) -> list:
    """The synthesizer prompt. With `context_block` (see ai.langgraph.context) the conversation
    lives inside the block; otherwise the older layout with history messages is used."""
    messages = [SystemMessage(content=system_prompt(language))]
    if context_block is not None:
        messages.append(HumanMessage(content=f"{query}\n\nRetrieved Context:\n{context_block}"))
        return messages
    parts = []
    if trail_context:
        parts.append(f"TRAIL INFORMATION:\n{trail_context}")
    if weather_context:
        parts.append(f"WEATHER CONTEXT:\n{weather_context}")
    combined = "\n\n".join(parts) if parts else "No context available."
    messages.extend(build_history_messages(chat_history))
    messages.append(HumanMessage(content=f"{query}\n\nRetrieved Context:\n{combined}"))
    return messages
