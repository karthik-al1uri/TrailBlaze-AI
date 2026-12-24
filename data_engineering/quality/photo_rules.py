"""Pure photo rules: reusable-licence filter, landscape relevance filter, selection.

Everything here works on already-fetched metadata (recorded fixtures in the tests), no network.
"""

import html
import re
from typing import Dict, List, Optional

MAX_DISTANCE_M = 300.0
MAPILLARY_MAX_DISTANCE_M = 50.0
MIN_WIDTH = 800
MAX_PHOTOS = 6

# Names (as written by Wikimedia) of the licences we may reuse with credit.
_CC_BY_SA = re.compile(r"^CC[ -]BY[ -]SA[ -](\d\.\d)(?:\b|$)", re.I)
_CC_BY = re.compile(r"^CC[ -]BY[ -](\d\.\d)(?:\b|$)", re.I)
_PD = re.compile(r"^(public domain|pd\b|pd-|cc[ -]?pdm|no known copyright)", re.I)
_BLOCKED = re.compile(r"\b(NC|ND|GFDL|fair use|non[- ]?commercial|no derivs)\b", re.I)

_LICENSE_URLS = {
    "CC0": "https://creativecommons.org/publicdomain/zero/1.0/",
    "CC BY-SA 4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
}


def normalize_license(short_name: Optional[str]) -> Optional[Dict[str, str]]:
    """{"license", "license_url"} for CC0, CC BY, CC BY-SA and public-domain names, else None."""
    s = (short_name or "").strip()
    if not s or _BLOCKED.search(s):
        return None
    if s.upper().startswith("CC0") or re.match(r"^CC[ -]?0\b", s, re.I):
        return {"license": "CC0", "license_url": _LICENSE_URLS["CC0"]}
    m = _CC_BY_SA.match(s)
    if m:
        v = m.group(1)
        return {"license": f"CC BY-SA {v}",
                "license_url": f"https://creativecommons.org/licenses/by-sa/{v}/"}
    m = _CC_BY.match(s)
    if m:
        v = m.group(1)
        return {"license": f"CC BY {v}", "license_url": f"https://creativecommons.org/licenses/by/{v}/"}
    if _PD.match(s):
        return {"license": "Public domain",
                "license_url": "https://creativecommons.org/publicdomain/mark/1.0/"}
    return None


_EXCLUDE = re.compile(
    r"\b(building|church|chapel|cathedral|house|home|cabin|barn|cemetery|grave|road|street|highway|"
    r"interstate|bridge|railway|railroad|train|locomotive|station|sign|signage|plaque|map|portrait|"
    r"people|person|crowd|group|wedding|interior|museum|visitor center|car|cars|truck|bus|vehicle|"
    r"aircraft|airplane|logo|diagram|flag|coat of arms|monument|memorial|hotel|lodge|restaurant|"
    r"school|hospital|stadium|tower|dam|mine|mill|parking|campground|selfie|athlete|skier|"
    r"cyclist|motorcycle|dog|horse|cattle|scan|document|poster|painting|drawing|postcard)\b", re.I)
_LANDSCAPE = re.compile(
    r"\b(mountain|mountains|peak|lake|lakes|trail|trails|forest|canyon|national park|wilderness|"
    r"river|waterfall|falls|valley|landscape|landscapes|hiking|meadow|ridge|creek|geology|"
    r"rock formation|wildflower|wildflowers|alpine|tundra|aspen|summit|glacier|mesa|arch|reservoir|"
    r"national forest|natural areas|scenery|sunset|sunrise|view|views)\b", re.I)


def strip_html(value: Optional[str]) -> str:
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", value or "")).split())


def is_relevant_commons(info: Dict, distance_m: float) -> bool:
    """Landscape-style image near the route.

    info keys: title, categories (list), description, mime, width, height, restrictions.
    Positive landscape category/title wording accepts; a built-environment, road, people or
    vehicle word rejects unless a landscape word is also present; with no signal at all the
    image is accepted only when it is within 150 m of the route.
    """
    if distance_m > MAX_DISTANCE_M:
        return False
    if (info.get("mime") or "") not in ("image/jpeg", "image/png"):
        return False
    if (info.get("width") or 0) < MIN_WIDTH:
        return False
    if "personality" in (info.get("restrictions") or "").lower():
        return False
    title = re.sub(r"^File:|\.[A-Za-z0-9]+$", "", info.get("title") or "")
    text = " ".join([title, " ".join(info.get("categories") or []), strip_html(info.get("description"))])
    land = bool(_LANDSCAPE.search(text))
    bad = bool(_EXCLUDE.search(text))
    if land:
        # a landscape word wins over a built-environment word only when the category list (not just
        # the caption) says so, so "Trail sign" or "Church near lake" stay out
        cats = " ".join(info.get("categories") or [])
        if bad and not _LANDSCAPE.search(cats):
            return False
        if bad and _EXCLUDE.search(title):
            return False
        return True
    if bad:
        return False
    return distance_m <= 150.0


def select_photos(candidates: List[Dict], limit: int = MAX_PHOTOS, max_mapillary: int = 3,
                  min_gap_m: float = 100.0) -> List[Dict]:
    """Best first: wikimedia and nps before mapillary, then closer to the route. Mapillary images
    are thinned so no two are within min_gap_m of each other."""
    from data_engineering.quality.geo import haversine_mi, MI_TO_M
    seen, out, mapillary = set(), [], []
    prio = {"nps": 0, "wikimedia": 0, "mapillary": 1}
    for c in sorted(candidates, key=lambda c: (prio.get(c.get("source"), 2), c.get("distance_m", 1e9))):
        key = c.get("url")
        if key in seen:
            continue
        seen.add(key)
        if c.get("source") == "mapillary":
            if len(mapillary) >= max_mapillary:
                continue
            if any(haversine_mi(c["lat"], c["lng"], m["lat"], m["lng"]) * MI_TO_M < min_gap_m
                   for m in mapillary):
                continue
            mapillary.append(c)
        out.append(c)
        if len(out) >= limit:
            break
    return out


def nps_license(credit: Optional[str]) -> Optional[Dict[str, str]]:
    """NPS API images are public domain when the credit is the NPS itself; others are skipped."""
    c = (credit or "").strip().lower()
    if c.startswith("nps") or c.startswith("national park service") or "public domain" in c:
        return {"license": "Public domain", "license_url": "https://www.nps.gov/aboutus/disclaimer.htm"}
    return None
