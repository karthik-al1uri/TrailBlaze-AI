"""Offline stand-ins for the eval harness dry run and for tests: no network, no model cost.

  FakeAgentModel   a chat model that follows the answer rules from the context block:
                   clarifies when details are missing, declines off-topic questions, names
                   the first trail with its listed facts otherwise.
  fake_requests_get  canned Open-Meteo answer (four days from today); anything else raises.
  KeywordIndex     a FAISS-like index over trail documents ranked by word overlap, so the
                   real pipeline can run without embedding calls.
"""

import re
from datetime import date, timedelta
from typing import Any, Callable, Dict, Iterable, List, Optional

from langchain_core.documents import Document
from langchain_core.messages import AIMessage, AIMessageChunk

from ai.langgraph.router_rules import norm


class FakeAgentModel:
    """Deterministic model. `invent` makes it name a trail and a length that do not exist."""

    def __init__(self, invent: bool = False, first_token_delay_s: float = 0.0) -> None:
        self.invent = invent
        self.delay = first_token_delay_s

    def invoke(self, messages):
        system, human = messages[0].content, messages[-1].content
        if system.startswith("You are a query classifier"):
            q = human.split("Current query:", 1)[-1].lower()
            weather = any(k in q for k in ("weather", "forecast", "lightning", "snow"))
            return AIMessage(content="both" if weather and "trail" in q else
                             ("weather" if weather else "trail"))
        return AIMessage(content=self._answer(human))

    def _answer(self, human: str) -> str:
        if "the question looks off-topic" in human:
            return ("I help with Colorado trails, so I can't help with that one. "
                    "Tell me an area and a difficulty and I will suggest trails.")
        if "MISSING DETAILS" in human:
            return "Which area of Colorado do you want to hike in, and how hard should it be?"
        refers = re.search(r"It refers to: (.+?)\.\n", human)
        trails = re.findall(r"^Trail (\d+): (.+?)(?:  \(shown earlier\))?$", human, re.M)
        if not trails:
            weather = re.search(r"Day asked about: (.+)", human)
            if "Expect" in human or "WEATHER" in human:
                return (f"### Weather Conditions\nLive weather is in the app's forecast "
                        f"({weather.group(1) if weather else 'today'}). Start early and watch for "
                        "afternoon storms above treeline.")
            return "I do not have trail data for that. Try the Explore map and filters."
        wanted = [n.strip().lower() for n in refers.group(1).split(", ")] if refers else []
        picks = [t for t in trails if t[1].strip().lower() in wanted] or trails[:1]
        parts = []
        for num, name in picks:
            block = human.split(f"Trail {num}: ", 1)[1].split("\n\nTrail ", 1)[0]
            length = re.search(r"Length: ([\d.]+) mi", block)
            gain = re.search(r"Elevation gain: ([\d.]+) ft", block)
            diff = re.search(r"Difficulty: (\w+)", block)
            bits = []
            if diff:
                bits.append(f"{diff.group(1)} difficulty")
            if length:
                bits.append(f"{length.group(1)} miles")
            if gain:
                bits.append(f"{gain.group(1)} ft of elevation gain")
            cond = re.search(r"Condition report \(([^)]*)\)[^:]*: (.+)", block)
            text = f"**{name}** fits: " + (", ".join(bits) if bits else "no length is on record") + "."
            if cond:
                text += f" Latest condition report ({cond.group(1)}): {cond.group(2)}."
            parts.append(text)
        text = " ".join(parts)
        if self.invent:
            text += " You could also try **Phantom Ridge Trail**, a 99.9 mile loop."
        return text + " Bring water and check conditions before you go."

    def stream(self, messages):
        import time
        text = self.invoke(messages).content
        if self.delay:
            time.sleep(self.delay)
        words = text.split(" ")
        for i, word in enumerate(words):
            yield AIMessageChunk(content=word + (" " if i < len(words) - 1 else ""))
        prompt = sum(len(str(m.content)) for m in messages)
        yield AIMessageChunk(content="", usage_metadata={
            "input_tokens": max(1, prompt // 4), "output_tokens": max(1, len(text) // 4),
            "total_tokens": max(2, prompt // 4 + len(text) // 4)})


class _Resp:
    def __init__(self, payload: Dict[str, Any]) -> None:
        self._p = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> Dict[str, Any]:
        return self._p


def fake_requests_get(url, *args, **kwargs):
    if "open-meteo" in url:
        days = [(date.today() + timedelta(days=i)).isoformat() for i in range(4)]
        return _Resp({
            "current": {"temperature_2m": 48.0, "apparent_temperature": 44.0,
                        "relative_humidity_2m": 40, "weather_code": 2, "wind_speed_10m": 9.0,
                        "wind_gusts_10m": 18.0, "uv_index": 3.0},
            "hourly": {"temperature_2m": [45.0] * 24, "precipitation_probability": [20] * 24,
                       "weather_code": [2] * 24, "uv_index": [3.0] * 24},
            "daily": {"time": days, "weather_code": [2, 71, 3, 1],
                      "temperature_2m_max": [50.0, 31.0, 44.0, 52.0],
                      "temperature_2m_min": [28.0, 18.0, 25.0, 30.0],
                      "precipitation_sum": [0.0, 0.1, 0.0, 0.0],
                      "snowfall_sum": [0.0, 1.5, 0.0, 0.0],
                      "wind_speed_10m_max": [12.0, 25.0, 14.0, 10.0]},
        })
    if "nominatim" in url:
        return _Resp([])
    raise RuntimeError(f"network access is disabled in the dry run: {url}")


_WORD = re.compile(r"[a-z0-9]+")
_SYN = {"beginner": "easy", "beginners": "easy", "easier": "easy", "harder": "hard",
        "challenging": "hard", "difficult": "hard", "dog": "dogs", "pets": "dogs",
        "friendly": "", "hikes": "", "hike": "", "trail": "", "trails": "", "near": "",
        "the": "", "in": "", "a": "", "an": "", "and": "", "for": "", "me": "", "to": ""}


def _tokens(text: str) -> List[str]:
    out = []
    for w in _WORD.findall(norm(text)):
        w = _SYN.get(w, w)
        if w:
            out.append(w)
    return out


class _Store:
    def __init__(self, docs: List[Document]) -> None:
        self._dict = {str(i): d for i, d in enumerate(docs)}


class _Idx:
    def __init__(self, n: int) -> None:
        self.ntotal = n


class KeywordIndex:
    """FAISS-like index (the parts the pipeline uses) ranked by word overlap, no embeddings."""

    def __init__(self, docs: Iterable[Document]) -> None:
        self._docs = list(docs)
        self.docstore = _Store(self._docs)
        self.index = _Idx(len(self._docs))
        self._tok = []
        for d in self._docs:
            m = d.metadata
            name = set(_tokens(str(m.get("name", ""))))
            other = set(_tokens(" ".join(str(m.get(k) or "") for k in
                                         ("region", "manager", "location", "difficulty"))))
            dogs = {"dogs"} if str(m.get("dogs") or "").lower() in ("yes", "leashed", "yes-leash") else set()
            self._tok.append((name, other, dogs))

    def _rank(self, query: str, docs: Optional[List[int]] = None):
        q = set(_tokens(query))
        scored = []
        for i in (docs if docs is not None else range(len(self._docs))):
            name, other, dogs = self._tok[i]
            score = 3 * len(q & name) + len(q & other) + 2 * len(q & dogs)
            md = self._docs[i].metadata
            score += 0.01 * min(float(md.get("distance_miles") or 0), 10.0)  # tie-break: longer first
            scored.append((score, i))
        scored.sort(key=lambda t: -t[0])
        return scored

    def similarity_search(self, query: str, k: int = 4, **_: Any) -> List[Document]:
        return [self._docs[i] for _, i in self._rank(query)[:k]]

    def similarity_search_with_score(self, query: str, k: int = 4,
                                     filter: Optional[Callable[[Dict[str, Any]], bool]] = None,
                                     fetch_k: int = 20, **_: Any):
        ids = [i for i, d in enumerate(self._docs) if filter is None or filter(d.metadata)]
        return [(self._docs[i], 1.0 - 0.001 * n) for n, (_, i) in enumerate(self._rank(query, ids)[:k])]
