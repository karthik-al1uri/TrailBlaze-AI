"""Repo-wide pytest configuration.

Opt-in network guard: with TRAILBLAZE_OFFLINE_TESTS=1 (set by CI), any test not
marked `live` that tries to reach a host other than localhost fails with a
clear error instead of silently calling a public API or OpenAI.
"""

import os
import socket

import pytest

_LOCAL = {"127.0.0.1", "localhost", "::1", "0.0.0.0", None}


class OfflineTestNetworkError(RuntimeError):
    pass


def _check(host):
    if isinstance(host, bytes):
        host = host.decode()
    if host not in _LOCAL:
        raise OfflineTestNetworkError(
            f"network access to {host!r} blocked: TRAILBLAZE_OFFLINE_TESTS=1 and the "
            "test is not marked @pytest.mark.live"
        )


@pytest.fixture(autouse=True)
def _block_non_local_network(request, monkeypatch):
    if os.environ.get("TRAILBLAZE_OFFLINE_TESTS") != "1":
        return
    if request.node.get_closest_marker("live") is not None:
        return

    real_connect = socket.socket.connect
    real_getaddrinfo = socket.getaddrinfo

    def connect(self, address, *args, **kwargs):
        if isinstance(address, tuple):  # AF_INET / AF_INET6; AF_UNIX paths are strings
            _check(address[0])
        return real_connect(self, address, *args, **kwargs)

    def getaddrinfo(host, *args, **kwargs):
        _check(host)
        return real_getaddrinfo(host, *args, **kwargs)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
