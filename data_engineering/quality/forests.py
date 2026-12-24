"""National forest lookup by coordinates (USFS EDW forest boundaries, cached on disk).

The USFS trail records carry a `manager` derived from ADMIN_ORG code prefixes that are not
reliable (most Roosevelt-area trails say "Rio Grande NF"). The official boundary polygons say which
forest a point is really in.
"""

from typing import Dict, List, Optional, Tuple

from data_engineering.quality.polite_http import PoliteClient

URL = "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_ForestSystemBoundaries_01/MapServer/0/query"
CO_ENVELOPE = "-109.06,36.99,-102.04,41.01"

# Official name -> the manager label used in this app's data.
APP_NAMES = {
    "Grand Mesa, Uncompahgre and Gunnison National Forests": "Grand Mesa / Uncompahgre / Gunnison NF",
    "Medicine Bow-Routt National Forest": "Routt NF",
    "Rio Grande National Forest": "Rio Grande NF",
    "Arapaho and Roosevelt National Forests": "Arapaho & Roosevelt NF",
    "Pike and San Isabel National Forests": "Pike & San Isabel NF",
    "San Juan National Forest": "San Juan NF",
    "White River National Forest": "White River NF",
}

Ring = List[List[float]]


def fetch_forests(client: PoliteClient) -> List[Dict]:
    """[{name, app_name, rings}] for the forests that touch Colorado (one cached call)."""
    data = client.get_json(URL, params={
        "where": "1=1", "geometry": CO_ENVELOPE, "geometryType": "esriGeometryEnvelope", "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects", "outFields": "FORESTNAME", "returnGeometry": "true",
        "outSR": "4326", "maxAllowableOffset": "0.002", "f": "json"})
    out = []
    for f in data.get("features", []):
        name = (f.get("attributes") or {}).get("forestname") or (f.get("attributes") or {}).get("FORESTNAME")
        if name in APP_NAMES:
            out.append({"name": name, "app_name": APP_NAMES[name], "rings": (f.get("geometry") or {}).get("rings", [])})
    return out


def _in_ring(lng: float, lat: float, ring: Ring) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > lat) != (yj > lat) and lng < (xj - xi) * (lat - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def forest_at(forests: List[Dict], lat: float, lng: float) -> Optional[str]:
    """App-style forest label for a point, or None when it is in no listed forest.

    Esri polygon rings: outer rings clockwise, holes counter-clockwise; with the even-odd test
    over all rings of a feature, a point in a hole is outside.
    """
    for f in forests:
        hits = sum(_in_ring(lng, lat, r) for r in f["rings"])
        if hits % 2 == 1:
            return f["app_name"]
    return None
