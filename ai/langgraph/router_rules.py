"""Rule router: classifies clear questions without a model call.

Ported from the Stage 3.5 search parser (frontend/nextjs-app/src/lib/search/parse.ts and
text.ts): `norm`, the difficulty words, dogs, miles, waterfall and "near <place>" patterns,
plus weather and trail intent words. Returns None for anything unclear, and the caller
then asks the model. Labels are the same as the model router: trail, weather, both,
national_park.
"""

import re
import unicodedata
from typing import Any, Dict, List, Optional

# national_park intent (case-insensitive), the same keywords the model router always honored.
NP_KEYWORDS = [
    "rocky mountain national park", "rmnp", "estes park",
    "national park", "bear lake", "trail ridge",
    "longs peak", "hallett peak",
]


def norm(s: str) -> str:
    """Lowercase, accents removed, anything that is not a letter or digit becomes one space."""
    s = unicodedata.normalize("NFD", s)
    s = re.sub(r"[̀-ͯ]", "", s).lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


DIFFICULTY_WORDS = {
    "easy", "easier", "beginner", "beginners", "gentle", "moderate", "medium", "intermediate",
    "hard", "harder", "difficult", "challenging", "strenuous", "expert",
}
# Words that mean the user is asking about trails (not weather).
# Generic activity words: "weather for hiking" may be a weather question, so with a weather
# word they are not enough to say "both" (the model decides).
GENERIC_TRAIL_WORDS = {
    "trail", "trails", "trailhead", "trailheads", "hike", "hikes", "hiking", "hiker", "hikers",
    "walk", "walks", "walking", "route", "routes", "backpacking",
}
# Words that mean the user wants trails chosen or described.
TRAIL_WORDS = {
    "loop", "loops", "scenic", "scenery", "views", "summit", "waterfall", "waterfalls", "falls",
    "elevation", "distance", "mile", "miles", "mi", "kids", "family", "reviews", "review",
    "best", "top", "recommend", "recommendations", "suggest", "popular",
}
WEATHER_WORDS = {
    "weather", "forecast", "forecasts", "temperature", "temperatures", "temp", "lightning",
    "thunderstorm", "thunderstorms", "storm", "storms", "rain", "raining", "rainy", "snow",
    "snowing", "snowy", "snowfall", "wind", "windy", "freezing", "sunny", "cloudy", "humid",
    "humidity", "precipitation", "hail",
}
_HOW_WEATHER = re.compile(r"\b(?:how|is it|will it be|going to be)\s+(?:cold|hot|warm)\b")
_DOGS = re.compile(r"\b(?:dog|dogs|pet|pets)\b")
_MILES = re.compile(r"\b(?:under|below|less than|shorter than|up to|no more than|over|above|"
                    r"more than|longer than|at least)\s+\d+(?:\.\d+)?\b")
_NEAR_PLACE = re.compile(r"(?:^|\s)(?:near|in|around|by|close to|outside of|outside)\s+(.+)$")
_PRONOUN_ONLY = re.compile(r"^(?:and |what about |how about )?(?:it|that|there|this|those|them)\b")


def _place_in(text: str) -> Optional[str]:
    from ai.services.geocode import COLORADO_TOWNS

    for name in sorted(COLORADO_TOWNS, key=len, reverse=True):
        if re.search(rf"(?<![a-z0-9]){re.escape(name)}(?![a-z0-9])", text):
            return name
    return None


def signals(query: str) -> Dict[str, Any]:
    """The intent signals found in a question (for routing and for tests)."""
    n = norm(query)
    words = set(n.split())
    raw = " " + query.lower() + " "
    generic = sorted(words & GENERIC_TRAIL_WORDS)
    trail = sorted((words & TRAIL_WORDS) | (words & DIFFICULTY_WORDS))
    if _DOGS.search(n):
        trail.append("dogs")
    if _MILES.search(raw) and re.search(r"\b(?:miles?|mi)\b", raw):
        trail.append("miles")
    weather = sorted(words & WEATHER_WORDS)
    if _HOW_WEATHER.search(n):
        weather.append("how_cold_hot")
    place = _place_in(n)
    near_place = bool(place and _NEAR_PLACE.search(f" {n}"))
    return {"trail": trail, "generic": generic, "weather": weather, "place": place, "near_place": near_place,
            "national_park": any(kw in query.lower() for kw in NP_KEYWORDS)}


# Clearly not about Colorado trails: answered briefly with no retrieval and no weather call.
OUTSIDE_COLORADO = [
    "yosemite", "zion", "grand canyon", "yellowstone", "grand teton", "california", "utah",
    "arizona", "new mexico", "wyoming", "oregon", "alaska", "hawaii", "montana", "moab",
    "sedona", "tokyo", "paris", "london", "alps", "everest", "patagonia", "appalachian",
    "smoky mountains", "glacier national park", "mount rainier", "banff", "switzerland",
    "new zealand", "iceland", "peru", "nepal",
]
# Words that make a question off-topic even when it also says "trail" ("scrape trail data").
OFFTOPIC_STRONG = {
    "recipe", "recipes", "bitcoin", "crypto", "homework", "essay", "poem", "nfl", "nba",
    "election", "python", "javascript", "lyrics", "horoscope", "mortgage", "taxes", "stocks",
}
# Words that only mean off-topic when the question has no hiking words.
OFFTOPIC_WORDS = OFFTOPIC_STRONG | {
    "pizza", "burger", "restaurant", "restaurants", "brewery", "stock", "joke", "jokes",
    "movie", "movies", "president", "dating", "lawyer", "translate",
}


def offtopic(query: str, sig: Optional[Dict[str, Any]] = None) -> bool:
    """True for a question that is plainly off-topic or about a place outside Colorado."""
    sig = sig or signals(query)
    n = norm(query)
    if sig["place"]:
        return False
    if any(re.search(rf"(?<![a-z0-9]){re.escape(p)}(?![a-z0-9])", n) for p in OUTSIDE_COLORADO):
        return True
    words = set(n.split())
    if words & OFFTOPIC_STRONG:
        return True
    return bool(words & OFFTOPIC_WORDS) and not sig["generic"] and not sig["national_park"]


def rule_route(query: str, chat_history: Optional[List[Dict[str, str]]] = None,
               app_context: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """The route for a clear question, or None when the model should decide.

    Follow-ups ("the second one", "what about dog-friendly ones?") are routed with the
    conversation in mind: about a trail already shown they go to retrieval of that trail
    (plus weather when asked); a weather follow-up with no trail to refer to stays weather.
    """
    from ai.langgraph.context import resolve_followup, shown_trails

    sig = signals(query)
    if offtopic(query, sig):
        return {"route": "offtopic", "route_method": "rule"}
    fu = resolve_followup(query, chat_history, app_context) if (chat_history or app_context) else {}
    kind = fu.get("kind")
    if kind in ("ordinal", "set", "pronoun") and not sig["national_park"]:
        has_ref = bool(shown_trails(chat_history) or (app_context or {}).get("open_trail"))
        if sig["weather"] and not has_ref:
            return {"route": "weather", "route_method": "rule"}
        if has_ref or kind in ("ordinal", "set"):
            return {"route": "both" if sig["weather"] else "trail", "route_method": "rule"}
    if kind == "refine" and not sig["weather"] and not sig["national_park"] and not sig["trail"] \
            and not sig["generic"]:
        return {"route": "trail", "route_method": "rule"}
    if sig["national_park"]:
        return {"route": "national_park", "source_filter": ["NPS"],
                "region_filter": "Rocky Mountains", "route_method": "rule"}
    has_weather = bool(sig["weather"])
    has_trail = bool(sig["trail"])
    if has_weather:
        if has_trail:
            route = "both"
        elif sig["generic"]:
            return None  # "weather for hiking": weather only, or both? ask the model
        else:
            route = "weather"
    elif has_trail or sig["generic"] or sig["near_place"]:
        route = "trail"
    else:
        return None
    return {"route": route, "route_method": "rule"}
