"""Post-check of a finished answer against the trail facts it was written from.

  * a trail id that is not in the context is removed (ids are never shown to the user);
  * a bolded trail name that is not a context trail is dropped with its line or sentence;
  * a length, elevation gain or difficulty stated for a context trail must match that
    trail's facts within rounding; a mismatch is fixed when one trail is meant, else the
    sentence is removed;
  * a length or elevation gain stated for a trail whose numbers are hidden (low confidence,
    fact["hidden_fields"]) is always removed with its sentence: there is no number to fix it to.
The result lists the context trails the answer names (in order): the structured trail ids
the UI shows as cards.
"""

import re
from typing import Any, Dict, List, Optional, Tuple

from ai.langgraph.context import fmt_miles
from ai.langgraph.router_rules import norm

ID_RE = re.compile(r"[\(\[]?\s*\b(?:cotrex|usfs|osm|nps):[A-Za-z0-9_.\-]*[A-Za-z0-9_]\s*[\)\]]?")
BOLD_RE = re.compile(r"\*\*([^*\n]{3,80})\*\*")
# A bolded phrase only counts as a trail name when it looks like one.
TRAIL_WORD_RE = re.compile(
    r"\b(?:trail|loop|path|falls|fall|lake|peak|creek|canyon|ridge|pass|mountain|mtn|gulch|"
    r"summit|route|track|trailhead|mesa|flats|park|point|basin|river|hill|hills|butte|"
    r"rim|overlook|bridge|meadow|meadows|wash|nature)\b", re.I)
NOT_TRAIL = {"weather conditions", "safety note", "tips", "tip", "note", "warning", "safety",
             "weather", "gear", "what to bring", "best time", "trail conditions", "conditions"}
MILES_RE = re.compile(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(?:mi\b|miles?\b)", re.I)
GAIN_RE = re.compile(
    r"(?:(?<![\d,.])(\d[\d,]*)\s*(?:ft|feet|foot)\b\s*(?:of\s+)?(?:elevation\s+)?(?:gain|climb|ascent))"
    r"|(?:(?:elevation\s+gain|gain|climb|ascent)\w*\s*(?:of|is|:)?\s*(?:about|around|roughly|~)?\s*"
    r"(?<![\d,.])(\d[\d,]*)\s*(?:ft|feet|foot)\b)", re.I)
DIFF_RE = re.compile(r"\b(easy|moderate|hard|difficult|strenuous|challenging)\b", re.I)
DIFF_CLASS = {"easy": "easy", "moderate": "moderate", "hard": "hard", "difficult": "hard",
              "strenuous": "hard", "challenging": "hard", "expert": "hard"}
_LEAD = re.compile(r"(?:is|are|rated|rates|a|an|as|quite|very|fairly|pretty|really|considered|"
                   r"it's|be|difficulty:?|level:?|somewhat|relatively)\s*(?:\w+\s+)?$", re.I)
_TRAIL_AFTER = re.compile(r"^\s*(?:hike|trail|trek|climb|route|scramble|day|one|option|walk|loop|"
                          r"[,.;:!)]|$)", re.I)
_DIST_GUARD_BEFORE = re.compile(r"(?:within|under|over|less than|more than|up to|at least|"
                                r"about|around|roughly)\s*$", re.I)
_DIST_GUARD_AFTER = re.compile(r"^\s*(?:of|from|away|drive|radius|north|south|east|west|"
                               r"northeast|northwest|southeast|southwest)\b", re.I)
_RANGE_BEFORE = re.compile(r"\d\s*(?:-|–|to)\s*$")
_SENT_SPLIT = re.compile(r"(?<=[.!?])\s+(?=[A-Z*#\-\d])")
_BULLET = re.compile(r"^\s*(?:[-*+•]|\d+[.)])\s+")

EMPTY_FALLBACK = ("I could not confirm the trails I was about to suggest, so I will not guess. "
                  "Try the Explore map and filters, or ask again with a place and a difficulty.")


def _entry_key(f: Dict[str, Any]) -> str:
    return f.get("trail_id") or f"name:{norm(f['name'])}"


def _name_in(nline: str, nname: str) -> Optional[int]:
    """Index of the normalized trail name as whole words in the normalized line, else None."""
    if not nname:
        return None
    m = re.search(rf"(?<![a-z0-9]){re.escape(nname)}(?![a-z0-9])", nline)
    return m.start() if m else None


def _mentions(line: str, facts: List[Dict[str, Any]]) -> List[Tuple[int, Dict[str, Any]]]:
    nline = norm(line)
    found = []
    seen = set()
    for f in facts:
        pos = _name_in(nline, norm(f["name"]))
        if pos is not None and _entry_key(f) not in seen:
            seen.add(_entry_key(f))
            found.append((pos, f))
    return sorted(found, key=lambda t: t[0])


def _miles_ok(stated: float, decimals: int, fact: Dict[str, Any]) -> bool:
    allowed = [fact.get(k) for k in ("miles", "mapped_miles", "listed_miles")]
    allowed.append(fact.get("distance_from_place_mi"))
    allowed = [a for a in allowed if isinstance(a, (int, float))]
    if not allowed:
        # Nothing on record to contradict, unless the length is hidden as unreliable: then a stated
        # one is removed (never "corrected" to the hidden number).
        return "length" not in (fact.get("hidden_fields") or [])
    tol = 0.5 * 10 ** (-decimals) + 0.005
    return any(abs(stated - a) <= tol for a in allowed)


def _gain_ok(stated: float, fact: Dict[str, Any]) -> bool:
    if "elevation" in (fact.get("hidden_fields") or []):
        return False
    f = fact.get("elevation_gain_ft")
    if not isinstance(f, (int, float)):
        return True
    return abs(stated - f) <= max(10.0, 0.05 * f)


def _case(word: str, like: str) -> str:
    return word.capitalize() if like[:1].isupper() else word


def _rating_use(text: str, m: "re.Match") -> bool:
    return bool(_LEAD.search(text[max(0, m.start() - 24):m.start()]) or _TRAIL_AFTER.match(text[m.end():]))


def _check_segment(seg: str, owners: List[Dict[str, Any]], fixes: List[str]) -> Tuple[str, bool]:
    """Fix numbers in one segment about `owners`. Returns (segment, ok); ok False = remove."""
    single = owners[0] if len(owners) == 1 else None
    bad = False

    def miles_sub(m):
        nonlocal bad
        before, after = seg[:m.start()], seg[m.end():]
        if _DIST_GUARD_BEFORE.search(before) or _DIST_GUARD_AFTER.match(after) or _RANGE_BEFORE.search(before):
            return m.group(0)
        dec = len(m.group(1).split(".")[1]) if "." in m.group(1) else 0
        stated = float(m.group(1))
        if any(_miles_ok(stated, dec, o) for o in owners):
            return m.group(0)
        if single is not None and single.get("miles") is not None:
            fixes.append(f"miles {m.group(1)} -> {fmt_miles(single['miles'])} ({single['name']})")
            return m.group(0).replace(m.group(1), fmt_miles(single["miles"]), 1)
        bad = True
        return m.group(0)

    seg = MILES_RE.sub(miles_sub, seg)

    def gain_sub(m):
        nonlocal bad
        raw = m.group(1) or m.group(2)
        stated = float(raw.replace(",", ""))
        if any(_gain_ok(stated, o) for o in owners):
            return m.group(0)
        if single is not None and isinstance(single.get("elevation_gain_ft"), (int, float)):
            new = f"{single['elevation_gain_ft']:,.0f}" if "," in raw else f"{single['elevation_gain_ft']:.0f}"
            fixes.append(f"gain {raw} -> {new} ({single['name']})")
            return m.group(0).replace(raw, new, 1)
        bad = True
        return m.group(0)

    seg = GAIN_RE.sub(gain_sub, seg)

    if single is not None and single.get("difficulty"):
        want = DIFF_CLASS.get(str(single["difficulty"]).lower())
        found = [(m, DIFF_CLASS[m.group(1).lower()]) for m in DIFF_RE.finditer(seg) if _rating_use(seg, m)]
        classes = {c for _, c in found}
        if want and classes and classes != {want} and len(classes) == 1:
            m = found[0][0]
            fixes.append(f"difficulty {m.group(1)} -> {want} ({single['name']})")
            seg = seg[:m.start()] + _case(want, m.group(1)) + seg[m.end():]
            article = "an" if want == "easy" else "a"  # "an easy", "a hard"
            seg = re.sub(rf"\b(?:a|an)(?= {want}\b)", article, seg, flags=re.I)
            # a second use of the same wrong word in the segment
            seg = DIFF_RE.sub(lambda mm: _case(want, mm.group(1))
                              if DIFF_CLASS[mm.group(1).lower()] != want and _rating_use(seg, mm)
                              else mm.group(0), seg)
    return seg, not bad


def _is_known_name(span: str, facts: List[Dict[str, Any]]) -> bool:
    n = norm(span)
    for f in facts:
        fn = norm(f["name"])
        if fn and (fn == n or fn in n or n in fn):
            return True
    return False


def check_answer(text: str, facts: List[Dict[str, Any]],
                 extra_known: Optional[List[Dict[str, str]]] = None) -> Tuple[str, Dict[str, Any]]:
    """Check `text`. `facts` are the context trails (dicts from context.trail_fact);
    `extra_known` are other real trails ({"trail_id","name"}), e.g. ones shown earlier.
    Returns (checked text, report)."""
    report: Dict[str, Any] = {"invented_ids": [], "invented_names": [], "number_fixes": 0,
                              "fix_details": [], "mentioned_ids": [], "changed": False,
                              "emptied": False}
    known_facts = list(facts)
    for t in extra_known or []:
        if not any(_entry_key(f) == (t.get("trail_id") or f"name:{norm(t['name'])}") for f in known_facts):
            known_facts.append({"trail_id": t.get("trail_id") or "", "name": t["name"], "_stub": True})
    known_ids = {f["trail_id"] for f in known_facts if f.get("trail_id")}

    # 1. ids: never shown; an unknown one is an invented trail
    def id_sub(m):
        token = re.sub(r"[\(\)\[\]\s]", "", m.group(0))
        if token not in known_ids:
            report["invented_ids"].append(token)
        return ""

    out_lines: List[str] = []
    invented_names: List[str] = []
    fixes: List[str] = []
    for raw_line in ID_RE.sub(id_sub, text).split("\n"):
        line = raw_line
        bullet = bool(_BULLET.match(line))
        segs = [line] if bullet or not line.strip() else _SENT_SPLIT.split(line)
        kept: List[str] = []
        current: List[Dict[str, Any]] = []
        for seg in segs:
            # invented bolded names
            drop = False
            for bm in BOLD_RE.finditer(seg):
                span = bm.group(1).strip()
                if span.lower().rstrip(":") in NOT_TRAIL or _is_known_name(span, known_facts):
                    continue
                if TRAIL_WORD_RE.search(span):
                    invented_names.append(span)
                    drop = True
            if drop:
                if bullet:
                    kept = []
                    break
                continue
            mentions = _mentions(seg, known_facts)
            if len(mentions) == 1:
                current = [mentions[0][1]]
            elif len(mentions) > 1:
                current = [f for _, f in mentions]
            owners = [f for f in current if not f.get("_stub")]
            if owners:
                seg, ok = _check_segment(seg, owners, fixes)
                if not ok:
                    fixes.append("removed: numbers do not match " + ", ".join(o["name"] for o in owners))
                    if bullet:
                        kept = []
                        break
                    continue
            kept.append(seg)
        if kept or not line.strip():
            out_lines.append(" ".join(kept) if not bullet else kept[0])
        elif not bullet:  # every sentence of the line was dropped
            pass

    report["invented_names"] = invented_names
    report["fix_details"] = fixes
    report["number_fixes"] = len(fixes)
    modified = bool(report["invented_ids"] or invented_names or fixes)
    if modified:
        new_text = "\n".join(out_lines)
        new_text = re.sub(r"\n{3,}", "\n\n", new_text).strip()
        new_text = re.sub(r"[ \t]+([.,;:!?])", r"\1", new_text)
        new_text = re.sub(r"[ \t]{2,}", " ", new_text)
    else:
        new_text = text.strip()

    if not new_text.strip() and text.strip():
        new_text, report["emptied"] = EMPTY_FALLBACK, True

    # 2. the trails the checked answer names, in order of appearance
    ordered = _mentions(new_text, known_facts)
    report["mentioned_ids"] = [_entry_key(f) if not f.get("trail_id") else f["trail_id"]
                               for _, f in ordered if not f.get("_stub")]
    report["mentioned"] = [f for _, f in ordered if not f.get("_stub")]
    report["changed"] = new_text != text.strip()
    return new_text, report


def grounded(report: Dict[str, Any]) -> bool:
    """True when nothing in the answer had to be dropped or fixed."""
    return not (report["invented_ids"] or report["invented_names"] or report["number_fixes"])
