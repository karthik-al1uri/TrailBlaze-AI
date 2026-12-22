"""
COTREX route geometry per trail, grouped by (name, manager).

Queries the CPW trails FeatureServer layer 2 for the names of our COTREX
trails, groups the returned segments by exact (name, manager) and returns one
per-trail record for each of our trail docs, keyed `cotrex:<feature_id>`.

A (name, manager) pair with no segments falls back to the segments of that
name only if every segment of the name has a single manager; otherwise the
trail gets no geometry (it is absent from the result).

Public API
    fetch_records(trails)  trails: iterable of (name, manager, feature_id)
    build_records(features, trails)   pure grouping step (no network)
"""

import logging
import time
from collections import defaultdict
from typing import Dict, Iterable, List, Sequence, Tuple

import requests

from data_engineering.trail_ids import cotrex_trail_id, make_record

logger = logging.getLogger(__name__)

COTREX_TRAILS_URL = (
    "https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services"
    "/CPW_Trails_08222024/FeatureServer/2/query"
)
OUT_FIELDS = "name,manager,feature_id,FID"
NAMES_PER_QUERY = 50          # keeps the POST body small
PAGE_SIZE = 1000
ATTEMPTS = 2
RETRY_SLEEP_SECONDS = 3
TIMEOUT = 60


class CotrexError(RuntimeError):
    """The COTREX service failed after retries."""


def sql_quote(value: str) -> str:
    return value.replace("'", "''")


def build_where(names: Sequence[str]) -> str:
    return "name IN (" + ",".join(f"'{sql_quote(n)}'" for n in names) + ")"


def _post(params: Dict) -> Dict:
    last = None
    for attempt in range(ATTEMPTS):
        try:
            resp = requests.post(COTREX_TRAILS_URL, data=params, timeout=TIMEOUT)
            resp.raise_for_status()
            data = resp.json()
            if "error" in data:  # ArcGIS reports errors with HTTP 200
                raise CotrexError(str(data["error"]))
            return data
        except Exception as e:
            last = e
            if attempt + 1 < ATTEMPTS:
                time.sleep(RETRY_SLEEP_SECONDS)
    raise CotrexError(f"COTREX query failed after {ATTEMPTS} attempts: {last}")


def fetch_segments(names: Iterable[str]) -> List[Dict]:
    """All layer-2 features (with paths, WGS84) whose name is in `names`."""
    unique = sorted(set(names))
    features: List[Dict] = []
    for i in range(0, len(unique), NAMES_PER_QUERY):
        where = build_where(unique[i:i + NAMES_PER_QUERY])
        offset = 0
        while True:
            data = _post({
                "where": where, "outFields": OUT_FIELDS, "returnGeometry": "true",
                "outSR": "4326", "f": "json",
                "resultRecordCount": str(PAGE_SIZE), "resultOffset": str(offset),
            })
            page = data.get("features", [])
            features.extend(page)
            if not page or not data.get("exceededTransferLimit"):
                break
            offset += len(page)
    return features


def build_records(features: List[Dict],
                  trails: Iterable[Tuple[str, str, str]]) -> Dict[str, Dict]:
    """{trail_id: record} for our (name, manager, feature_id) trails."""
    by_pair: Dict[Tuple[str, str], List[Dict]] = defaultdict(list)
    for f in features:
        a = f.get("attributes") or {}
        paths = (f.get("geometry") or {}).get("paths") or []
        if not paths:
            continue
        by_pair[((a.get("name") or "").strip(), (a.get("manager") or "").strip())].append(
            {"paths": paths, "feature_id": a.get("feature_id"), "fid": a.get("FID")})
    managers_by_name: Dict[str, set] = defaultdict(set)
    for (name, manager) in by_pair:
        managers_by_name[name].add(manager)

    out: Dict[str, Dict] = {}
    for name, manager, feature_id in trails:
        name, manager = (name or "").strip(), (manager or "").strip()
        segs = by_pair.get((name, manager))
        matched = "name+manager"
        if not segs:
            if len(managers_by_name.get(name, ())) == 1:
                segs = by_pair[(name, next(iter(managers_by_name[name])))]
                matched = "name"
            else:
                continue
        paths = [p for s in segs for p in s["paths"]]
        rec = make_record(
            cotrex_trail_id(feature_id), "cotrex", name,
            {"feature_id": str(feature_id), "segment_feature_ids":
             sorted({str(s["feature_id"]) for s in segs if s["feature_id"]}),
             "match": matched},
            paths,
        )
        out[rec["trail_id"]] = rec
    return out


def fetch_records(trails: Iterable[Tuple[str, str, str]]) -> Dict[str, Dict]:
    """Fetch COTREX geometry for (name, manager, feature_id) triples."""
    trails = list(trails)
    return build_records(fetch_segments(t[0] for t in trails), trails)
