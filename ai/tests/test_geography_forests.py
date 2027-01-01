"""USFS national forest names (trail_metrics.manager_fix) resolve to a region."""
import pytest

from ai.services.geography import MANAGER_REGIONS, get_region_for_manager, get_region_text
from backend.app.services.trail_metrics import apply_quality, region_for_manager

FORESTS = [
    "Pike & San Isabel NF",
    "Arapaho & Roosevelt NF",
    "Rio Grande NF",
    "Routt NF",
    "White River NF",
    "Grand Mesa / Uncompahgre / Gunnison NF",
    "San Juan NF",
]


@pytest.mark.parametrize("forest", FORESTS)
def test_forest_resolves(forest):
    desc, city, lat, lng = get_region_for_manager(forest)
    assert desc and city
    assert 36.9 < lat < 41.1 and -109.1 < lng < -102.0
    assert region_for_manager(forest) == desc
    assert city in get_region_text(forest)


def test_blm_entries_unchanged():
    assert get_region_for_manager("BLM Kremmling Field Office") == (
        "North-central Colorado, near Kremmling and Gore Range", "Kremmling", 40.06, -106.39,
    )
    assert get_region_for_manager("BLM Tres Rios Field Office") == (
        "Southwest Colorado, Durango and Mesa Verde area", "Durango", 37.28, -107.88,
    )
    assert len([k for k in MANAGER_REGIONS if k.startswith("BLM ")]) == 10
    assert get_region_for_manager("Unknown Manager") is None


def test_apply_quality_sets_region_from_manager_fix():
    trail = {"manager": "USFS Somewhere Ranger District", "region": "stale", "length_miles": 3}
    apply_quality(trail, {"manager_fix": "Routt NF"})
    assert trail["manager"] == "Routt NF"
    assert trail["region"] == MANAGER_REGIONS["Routt NF"][0]
