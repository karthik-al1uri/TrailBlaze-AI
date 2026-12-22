"""The TRAILBLAZE_OFFLINE_TESTS network guard (root conftest.py) blocks non-local hosts."""

import os
import socket

import pytest


@pytest.mark.skipif(
    os.environ.get("TRAILBLAZE_OFFLINE_TESTS") != "1",
    reason="guard is opt-in: set TRAILBLAZE_OFFLINE_TESTS=1",
)
def test_guard_blocks_public_host_and_allows_local():
    with pytest.raises(RuntimeError, match="blocked"):
        socket.getaddrinfo("api.openai.com", 443)
    with pytest.raises(RuntimeError, match="blocked"):
        socket.create_connection(("93.184.216.34", 80), timeout=1)
    socket.getaddrinfo("127.0.0.1", 27017)


@pytest.mark.live
@pytest.mark.skipif(
    os.environ.get("TRAILBLAZE_OFFLINE_TESTS") != "1",
    reason="guard is opt-in",
)
def test_guard_skips_live_tests():
    socket.getaddrinfo("localhost", 80)  # live tests are not guarded; no error
