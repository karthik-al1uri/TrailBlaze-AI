"""The structured context the synthesizer answers from.

Four sections (see build_context_block):
  (a) conversation: the last turns, the trails already shown (ids, in order) and what a
      follow-up like "the second one" refers to;
  (b) app context sent by the client: map area or searched place, active filters, the open
      trail, saved trails and the user's location (only if shared);
  (c) trail facts: one entry per retrieved trail with its trail_id;
  (d) weather for the day asked about.
Fields that do not exist for a trail are left out, never filled in.
"""

import re
from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from ai.langgraph.router_rules import norm
from ai.services.trail_facts import real_manager

TRAIL_ID_RE = re.compile(r"^(?:cotrex|usfs|osm|nps):[A-Za-z0-9_.\-]{1,80}$")
_SAFE_TEXT = re.compile(r"[^\w .,'\-:/&()]")
MAX_HISTORY_TURNS_CHARS = (200, 320)  # user, assistant characters kept per message


# ---------------------------------------------------------------------------
# App context from the client (never trusted: whitelisted, clamped, stripped)
# ---------------------------------------------------------------------------

def _text(value: Any, limit: int = 80) -> Optional[str]:
    if not isinstance(value, str):
        return None
    out = _SAFE_TEXT.sub("", value).strip()[:limit]
    return out or None


def _num(value: Any, lo: float, hi: float) -> Optional[float]:
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if lo <= n <= hi else None


def _tid(value: Any) -> Optional[str]:
    return value if isinstance(value, str) and TRAIL_ID_RE.match(value) else None


def clean_app_context(raw: Any) -> Dict[str, Any]:
    """Keep only the known, valid parts of the client's app context."""
    if not isinstance(raw, dict):
        return {}
    out: Dict[str, Any] = {}
    view = raw.get("view")
    if isinstance(view, dict):
        s, w = _num(view.get("south"), -90, 90), _num(view.get("west"), -180, 180)
        n, e = _num(view.get("north"), -90, 90), _num(view.get("east"), -180, 180)
        if None not in (s, w, n, e) and s < n and w < e:
            out["view"] = {"south": s, "west": w, "north": n, "east": e}
    place = _text(raw.get("place"))
    if place:
        out["place"] = place
    f = raw.get("filters")
    if isinstance(f, dict):
        filters: Dict[str, Any] = {}
        diffs = [d for d in (f.get("difficulty") or []) if d in ("easy", "moderate", "hard")] \
            if isinstance(f.get("difficulty"), list) else []
        if diffs:
            filters["difficulty"] = diffs[:3]
        if f.get("dogs") is True:
            filters["dogs"] = True
        for key in ("max_miles", "min_miles"):
            n_ = _num(f.get(key), 0, 500)
            if n_ is not None:
                filters[key] = n_
        if isinstance(f.get("features"), list):
            feats = [x for x in f["features"] if x in ("waterfall",)]
            if feats:
                filters["features"] = feats
        if filters:
            out["filters"] = filters
    open_trail = _tid(raw.get("open_trail"))
    if open_trail:
        out["open_trail"] = open_trail
    saved = [t for t in (raw.get("saved_trail_ids") or []) if _tid(t)] \
        if isinstance(raw.get("saved_trail_ids"), list) else []
    if saved:
        out["saved_trail_ids"] = list(dict.fromkeys(saved))[:12]
    loc = raw.get("user_location")
    if isinstance(loc, dict):
        lat, lng = _num(loc.get("lat"), -90, 90), _num(loc.get("lng"), -180, 180)
        if lat is not None and lng is not None:
            out["user_location"] = {"lat": round(lat, 2), "lng": round(lng, 2)}
    return out


def view_center_radius(view: Dict[str, float]):
    """((lat, lng), radius_mi) of a map view, or None when it shows too much to mean a place."""
    from ai.services.geocode import haversine_mi
    if view["north"] - view["south"] > 2.5 or view["east"] - view["west"] > 3.5:
        return None  # the whole state: no bias
    center = ((view["south"] + view["north"]) / 2, (view["west"] + view["east"]) / 2)
    half = haversine_mi(view["south"], view["west"], view["north"], view["east"]) / 2
    return center, float(min(max(half, 5.0), 40.0))


# ---------------------------------------------------------------------------
# Conversation: trails already shown and follow-up resolution
# ---------------------------------------------------------------------------

_ORD = {"first": 1, "1st": 1, "second": 2, "2nd": 2, "third": 3, "3rd": 3, "fourth": 4,
        "4th": 4, "fifth": 5, "5th": 5, "last": -1, "latter": -1}
_NOUN = r"(?:one|trail|hike|option|choice|suggestion|result|recommendation|route)"
_ORDINAL_STRICT = re.compile(
    rf"\b(?:the\s+)?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|last|latter)\s+{_NOUN}\b"
    rf"|\b(?:the\s+)?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\b(?=[\s?.!,]*$)"
    rf"|(?:#|\b(?:number|option|trail)\s+)(\d)\b", re.I)
_PRONOUN = re.compile(
    r"\b(?:that one|this one|that trail|this trail|that hike|this hike|the trail|it|there|"
    r"its|it's)\b", re.I)
_REFINE_START = re.compile(
    r"^(?:and |also |but |ok(?:ay)?,? |so )?(?:what about|how about|any |anything |something |"
    r"make it|make them|only |just |instead|show me (?:more|another|other)|more |another |"
    r"other |the same|same but|with |without |shorter|longer|easier|harder|"
    r"not |less |can you|what else)", re.I)
_SET = re.compile(r"\b(?:those|these|them|which (?:one|of)|each (?:one|of)|all of them|"
                  r"the (?:two|three|four|five))\b", re.I)
_REFINE_WORDS = re.compile(r"\b(?:ones|those|them|these|else|instead|another|other)\b", re.I)


def shown_trails(history: Optional[List[Dict[str, Any]]]) -> List[Dict[str, str]]:
    """The trails of the latest assistant answer that showed any, in the order shown."""
    for msg in reversed(history or []):
        if msg.get("role") == "assistant" and msg.get("trails"):
            out = []
            for t in msg["trails"]:
                if isinstance(t, dict) and t.get("name"):
                    out.append({"trail_id": t.get("trail_id") or "", "name": str(t["name"])})
            if out:
                return out
    return []


def followup_kind(query: str, has_context: bool) -> Optional[str]:
    """'ordinal', 'set', 'pronoun', 'refine' or None. Only a question with something to refer to."""
    if not has_context:
        return None
    q = query.strip()
    words = len(q.split())
    if _ORDINAL_STRICT.search(q) and words <= 14:
        return "ordinal"
    if words <= 12 and _REFINE_START.search(q):
        return "refine"
    if words <= 14 and _SET.search(q):
        return "set"
    if words <= 12 and _PRONOUN.search(q):
        return "pronoun"
    if words <= 8 and _REFINE_WORDS.search(q):
        return "refine"
    return None


def resolve_followup(query: str, history: Optional[List[Dict[str, Any]]],
                     app_context: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """What a follow-up refers to.

    Returns {"kind", "target_ids", "target_names", "unresolved", "query", "shown"}:
    `query` is the text to retrieve with (the earlier question joined to a refinement).
    """
    app_context = app_context or {}
    shown = shown_trails(history)
    open_trail = app_context.get("open_trail")
    prev_user = next((m["content"] for m in reversed(history or []) if m.get("role") == "user"), "")
    kind = followup_kind(query, bool(history) or bool(open_trail))
    res: Dict[str, Any] = {"kind": kind, "target_ids": [], "target_names": [], "unresolved": "",
                           "query": query, "shown": shown}
    if kind == "ordinal":
        m = _ORDINAL_STRICT.search(query)
        token = next(g for g in m.groups() if g).lower()
        n = _ORD.get(token) or int(token)
        if not shown:
            res["unresolved"] = f"the user referred to trail #{abs(n)} but no trails were shown yet"
        else:
            idx = len(shown) - 1 if n == -1 else n - 1
            if 0 <= idx < len(shown):
                t = shown[idx]
                res["target_ids"], res["target_names"] = [t["trail_id"]], [t["name"]]
            else:
                res["unresolved"] = (f"the user referred to trail #{n} but only {len(shown)} "
                                     "trails were shown")
    elif kind == "set" and shown:
        res["target_ids"] = [t["trail_id"] for t in shown[:5] if t["trail_id"]]
        res["target_names"] = [t["name"] for t in shown[:5]]
    elif kind == "pronoun":
        if open_trail:
            res["target_ids"] = [open_trail]
        elif len(shown) == 1:
            res["target_ids"], res["target_names"] = [shown[0]["trail_id"]], [shown[0]["name"]]
        elif shown:
            res["unresolved"] = ("the user said it/that/there and several trails were shown: "
                                 "ask which one, or answer for the first if the place is clear")
    elif kind == "refine" and prev_user:
        res["query"] = f"{prev_user.strip().rstrip('.?!')}; {query.strip()}"
    return res


def place_from_history(history: Optional[List[Dict[str, Any]]]) -> Optional[str]:
    """The most recent town named in the conversation (user messages first, then answers)."""
    from ai.langgraph.router_rules import _place_in
    for role in ("user", "assistant"):
        for msg in reversed(history or []):
            if msg.get("role") == role:
                hit = _place_in(norm(str(msg.get("content", ""))))
                if hit:
                    return hit
    return None


# ---------------------------------------------------------------------------
# Missing details and the day asked about
# ---------------------------------------------------------------------------

_WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def day_asked(query: str, today: Optional[date] = None) -> Dict[str, Any]:
    """{"label", "date"} for 'today', 'tonight', 'tomorrow' or a weekday; date None if no day."""
    today = today or date.today()
    n = norm(query)
    if re.search(r"\b(?:tomorrow|tmrw)\b", n):
        return {"label": "tomorrow", "date": today + timedelta(days=1)}
    if re.search(r"\b(?:today|tonight|right now|now|this morning|this afternoon|this evening)\b", n):
        return {"label": "today", "date": today}
    for i, name in enumerate(_WEEKDAYS):
        if re.search(rf"\b{name}\b", n):
            ahead = (i - today.weekday()) % 7
            return {"label": name.capitalize(), "date": today + timedelta(days=ahead)}
    if re.search(r"\b(?:this weekend|weekend)\b", n):
        ahead = (5 - today.weekday()) % 7
        return {"label": "this weekend (Saturday)", "date": today + timedelta(days=ahead)}
    if re.search(r"\b(?:next week|next month|this week)\b", n):
        return {"label": "this week", "date": None}
    return {"label": "", "date": None}


_TRAIL_ASK = re.compile(r"\b(?:hike|hikes|hiking|trail|trails|walk|walks|trek|loop|route)\b", re.I)


def names_a_trail(query: str, facts: List[Dict[str, Any]]) -> bool:
    """True when the question carries the name of one of the retrieved trails (ignoring the
    words trail, loop and the like), so it needs no place to be answered."""
    q = set(norm(query).split())
    generic = {"trail", "trails", "loop", "path", "route", "the", "of", "to", "and", "a"}
    for f in facts:
        toks = [t for t in norm(f["name"]).split() if t not in generic]
        if len(toks) >= 2 and all(t in q for t in toks):
            return True
        if len(toks) == 1 and len(toks[0]) > 5 and toks[0] in q:
            return True
    return False


def missing_details(query: str, route: str, have_place: bool, have_trail_ref: bool,
                    difficulty_known: bool, day: Dict[str, Any]) -> List[str]:
    """What is missing and would change the answer: place, day, difficulty (at most two)."""
    if route in ("offtopic",):
        return []
    missing: List[str] = []
    asks_trails = route in ("trail", "both") and bool(_TRAIL_ASK.search(query) or "recommend" in query.lower()
                                                      or "suggest" in query.lower() or "plan" in query.lower())
    if route in ("trail", "both", "national_park", "weather") and not have_place and not have_trail_ref:
        if route != "national_park":
            missing.append("place")
    if asks_trails and not difficulty_known and not have_trail_ref and "place" in missing:
        missing.append("difficulty")
    if route in ("weather", "both") and not day["label"] and re.search(
            r"\b(?:should|can|is it (?:safe|ok|okay|ok to)|good (?:day|time)|go)\b", query.lower()):
        missing.append("day")
    return missing[:2]


# ---------------------------------------------------------------------------
# Trail facts (c)
# ---------------------------------------------------------------------------

NOT_RELIABLE = "not reliable for this trail"


def _present(v: Any) -> bool:
    return v not in (None, "", "unknown", "Unknown", "N/A")


def fmt_miles(x: float) -> str:
    return f"{x:.2f}".rstrip("0").rstrip(".")


def trail_fact(doc, extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """One trail's facts: the index metadata merged with the provider's extras."""
    m, extra = doc.metadata, extra or {}
    hidden = set(extra.get("hidden_fields") or [])  # the app hides these numbers (low confidence)
    listed = extra.get("listed_miles") or m.get("distance_miles")
    mapped = extra.get("mapped_miles")
    if "length" in hidden:
        listed = mapped = None
    if _present(mapped) and _present(listed) and abs(mapped - listed) > 0.1 * max(mapped, 0.1):
        listed = None  # the mapped route differs from the listed length: the mapped one rules
    miles = mapped if _present(mapped) else listed
    fact: Dict[str, Any] = {
        "trail_id": m.get("trail_id") or "", "name": m.get("name") or "Unknown",
        "source": m.get("source") or extra.get("source"),
        "miles": miles if _present(miles) else None,
        "mapped_miles": mapped if _present(mapped) else None,
        "listed_miles": listed if _present(listed) else None,
        "hidden_fields": sorted(hidden),
        "time_min": None if "time" in hidden else extra.get("time_min"),
        "elevation_gain_ft": None if "elevation" in hidden else (
            extra.get("elevation_gain_ft") if extra.get("elevation_gain_ft") is not None
            else m.get("elevation_gain_ft")),
        "difficulty": m.get("difficulty") if _present(m.get("difficulty")) else None,
        "dogs": extra.get("dogs") or (m.get("dogs") if _present(m.get("dogs")) else None),
        "surface": extra.get("surface"),
        "manager": real_manager(extra.get("manager") or m.get("manager")),
        "location": m.get("location"), "nearby_city": m.get("nearby_city"),
        "distance_from_place_mi": m.get("distance_from_place_mi"),
        "place_name": m.get("place_name"),
        "conditions": extra.get("conditions") or [], "reviews": extra.get("reviews"),
        "alerts": extra.get("alerts") or [],
    }
    if not fact["surface"]:
        hit = re.search(r"Surface: ([^.]+)\.", doc.page_content or "")
        if hit and hit.group(1).strip().lower() != "unknown":
            fact["surface"] = hit.group(1).strip()
    return fact


def _minutes(mins: Any) -> str:
    mins = int(mins)
    return f"{mins} min" if mins < 60 else f"{mins // 60} h {mins % 60:02d} min"


def format_fact(fact: Dict[str, Any], index: int) -> str:
    lines = [f"Trail {index}: {fact['name']}" + ("  (shown earlier)" if fact.get("earlier") else "")]
    if fact["trail_id"]:
        lines.append(f"  trail_id: {fact['trail_id']}")
    where = fact.get("location")
    if _present(where) or fact.get("nearby_city"):
        loc = f"  Location: {where or 'Colorado'}"
        if fact.get("distance_from_place_mi") is not None and fact.get("place_name"):
            loc = (f"  Location: {fact['distance_from_place_mi']:g} mi from {fact['place_name']} "
                   f"({where or 'Colorado'})")
        if fact.get("nearby_city"):
            loc += f" (near {fact['nearby_city']})"
        lines.append(loc)
    hidden = fact.get("hidden_fields") or []
    if "length" in hidden:
        lines.append(f"  Length: {NOT_RELIABLE}")
    elif fact["mapped_miles"] is not None:
        length = f"  Length: {fmt_miles(fact['mapped_miles'])} mi (mapped route)"
        if fact["listed_miles"] is not None:
            length += f"; listed {fmt_miles(fact['listed_miles'])} mi"
        lines.append(length)
    elif fact["listed_miles"] is not None:
        lines.append(f"  Length: {fmt_miles(fact['listed_miles'])} mi (listed)")
    if "time" in hidden:
        lines.append(f"  Time: {NOT_RELIABLE}")
    elif fact["time_min"]:
        lines.append(f"  Time: about {_minutes(fact['time_min'])} (estimate)")
    if "elevation" in hidden:
        lines.append(f"  Elevation gain: {NOT_RELIABLE}")
    elif fact["elevation_gain_ft"] is not None:
        lines.append(f"  Elevation gain: {fact['elevation_gain_ft']:g} ft")
    if fact["difficulty"]:
        lines.append(f"  Difficulty: {fact['difficulty']}")
    extras = [f"{k}: {fact[f]}" for k, f in (("Dogs", "dogs"), ("Surface", "surface"),
                                              ("Land manager", "manager")) if fact.get(f)]
    if extras:
        lines.append("  " + " | ".join(extras))
    for c in fact["conditions"][:2]:
        age = c.get("days_ago")
        when = "date unknown" if age is None else ("today" if age == 0 else f"{age} d ago")
        stale = " STALE, may have changed" if age is not None and age > 14 else ""
        note = f" - {c['note']}" if c.get("note") else ""
        lines.append(f"  Condition report ({when}){stale}: {c.get('condition')}{note}")
    rv = fact.get("reviews")
    if rv is not None:
        if rv.get("count"):
            avg = f", average {rv['avg']}/5" if rv.get("avg") is not None else ""
            lines.append(f"  Reviews: {rv['count']} counted{avg}")
        else:
            lines.append("  Reviews: none counted yet")
    for a in fact["alerts"][:3]:
        lines.append(f"  NPS alert: {a.get('title')} ({a.get('category')})")
    return "\n".join(lines)


# ---------------------------------------------------------------------------
# The block
# ---------------------------------------------------------------------------

def _short(text: str, limit: int) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "..."


def conversation_section(history, followup: Dict[str, Any]) -> str:
    lines = ["CONVERSATION"]
    turns = (history or [])[-4:]
    if turns:
        lines.append("  Recent turns (oldest first):")
        for m in turns:
            role, lim = ("User", MAX_HISTORY_TURNS_CHARS[0]) if m.get("role") == "user" \
                else ("Assistant", MAX_HISTORY_TURNS_CHARS[1])
            lines.append(f"    {role}: {_short(m.get('content', ''), lim)}")
    else:
        lines.append("  This is the first question of the conversation.")
    shown = followup.get("shown") or []
    if shown:
        lines.append("  Trails already shown to the user, in the order shown:")
        for i, t in enumerate(shown, 1):
            ident = f" [{t['trail_id']}]" if t.get("trail_id") else ""
            lines.append(f"    {i}. {t['name']}{ident}")
    if followup.get("kind"):
        lines.append(f"  This question looks like a follow-up ({followup['kind']}).")
    if followup.get("target_names"):
        lines.append("  It refers to: " + ", ".join(followup["target_names"]) + ".")
    if followup.get("unresolved"):
        lines.append(f"  Not resolved: {followup['unresolved']}.")
    return "\n".join(lines)


def app_section(app: Dict[str, Any], names: Dict[str, str]) -> str:
    lines = ["APP CONTEXT (what the user sees in the app)"]
    body = []
    if app.get("place"):
        body.append(f"  Searched place: {app['place']}")
    if app.get("view"):
        v = app["view"]
        cr = view_center_radius(v)
        size = f", about {cr[1] * 2:.0f} mi across" if cr else ", the whole state"
        body.append(f"  Map area: lat {v['south']:.2f} to {v['north']:.2f}, "
                    f"lng {v['west']:.2f} to {v['east']:.2f}{size}")
    f = app.get("filters")
    if f:
        parts = []
        if f.get("difficulty"):
            parts.append("difficulty " + "/".join(f["difficulty"]))
        if f.get("dogs"):
            parts.append("dogs allowed")
        if f.get("max_miles") is not None:
            parts.append(f"under {f['max_miles']:g} mi")
        if f.get("min_miles") is not None:
            parts.append(f"over {f['min_miles']:g} mi")
        parts.extend(f.get("features") or [])
        body.append("  Active filters: " + ", ".join(parts))
    if app.get("open_trail"):
        tid = app["open_trail"]
        body.append(f"  Trail the user has open: {names.get(tid, 'unknown name')} [{tid}]")
    if app.get("saved_trail_ids"):
        saved = [f"{names[t]} [{t}]" if t in names else f"[{t}]" for t in app["saved_trail_ids"][:8]]
        body.append("  Saved trails: " + ", ".join(saved))
    if app.get("user_location"):
        loc = app["user_location"]
        body.append(f"  User location (shared by the user): about {loc['lat']}, {loc['lng']}")
    return "\n".join(lines + body) if body else ""


def weather_section(weather_context: str, day: Dict[str, Any], query: str = "") -> str:
    if not weather_context:
        return ""
    lines = ["WEATHER (live)"]
    if day["label"]:
        when = f" ({day['date']:%A %Y-%m-%d})" if day["date"] else ""
        lines.append(f"  Day asked about: {day['label']}{when}")
        if day["date"]:
            match = re.search(rf"^\s*{day['date']:%Y-%m-%d}:.*$", weather_context, re.M)
            if match:
                lines.append(f"  Forecast for that day:{match.group(0)}")
            elif day["date"] != date.today():
                lines.append("  No forecast is available for that day (the forecast covers four "
                             "days): say so and suggest checking closer to the day.")
    else:
        lines.append("  Day asked about: not stated, so the weather below is for today.")
    lines.append(weather_context.strip("\n"))
    return "\n".join(lines)


def build_context_block(*, query: str, history, followup: Dict[str, Any], app: Dict[str, Any],
                        facts: List[Dict[str, Any]], names: Dict[str, str], weather_context: str,
                        day: Dict[str, Any], missing: List[str], notice: str = "",
                        route: str = "trail") -> str:
    """Sections (a) to (d) as one text block for the synthesizer."""
    parts = [conversation_section(history, followup)]
    app_text = app_section(app, names)
    if app_text:
        parts.append(app_text)
    if route == "offtopic":
        parts.append("TRAIL FACTS\n  None retrieved: the question looks off-topic or outside "
                     "Colorado. Answer briefly and politely, say what the app can do, and "
                     "name no trails.")
    elif route == "weather" and not facts:
        pass  # a weather-only question: no trail section
    elif facts:
        head = "TRAIL FACTS (only these trails may be named; each has a trail_id)"
        body = "\n\n".join(format_fact(f, i) for i, f in enumerate(facts, 1))
        parts.append(head + "\n" + (notice.strip() + "\n" if notice.strip() else "") + body)
    else:
        parts.append("TRAIL FACTS\n  No relevant trail information found. Say so plainly and "
                     "suggest what the app can show (the Explore map and filters).")
    w = weather_section(weather_context, day, query)
    if w:
        parts.append(w)
    if missing:
        parts.append("MISSING DETAILS\n  Not given and not in the app context: " + ", ".join(missing)
                     + ". If this changes the answer, ask ONE short clarifying question "
                     "instead of guessing.")
    return "\n\n".join(parts)
