"""Pytest configuration — ensures the repo root is on sys.path."""

import sys
import os

# Add the repo root so `ai.*` imports work
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))


import pytest


@pytest.fixture(autouse=True)
def _clear_geocode_caches():
    """Geocode results and cached failures must not leak between tests."""
    from ai.services import geocode

    geocode._cache.clear()
    geocode._fail_cache.clear()
    yield
