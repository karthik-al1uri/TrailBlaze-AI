"""Per-request step timings (no prompts, no user data: only step names and milliseconds)."""

import threading
import time
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Dict, Iterator, Optional

# Steps reported by the pipeline, in order.
STEP_NAMES = ("routing", "geocode", "embedding", "retrieval", "weather", "synthesis")


class Timings:
    """Thread-safe accumulator of milliseconds per step, plus marks and flags."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.ms: Dict[str, float] = {}
        self.flags: Dict[str, object] = {}
        self.started = time.perf_counter()

    def add(self, name: str, seconds: float) -> None:
        with self._lock:
            self.ms[name] = self.ms.get(name, 0.0) + seconds * 1000.0

    def set_ms(self, name: str, ms: float) -> None:
        with self._lock:
            self.ms[name] = ms

    def elapsed_ms(self) -> float:
        return (time.perf_counter() - self.started) * 1000.0

    def as_dict(self) -> Dict[str, float]:
        with self._lock:
            return {k: round(v, 1) for k, v in self.ms.items()}


current_timings: ContextVar[Optional[Timings]] = ContextVar("current_timings", default=None)


def record(name: str, seconds: float) -> None:
    t = current_timings.get()
    if t is not None:
        t.add(name, seconds)


@contextmanager
def timed(name: str) -> Iterator[None]:
    """Add the elapsed time of the block to step `name` (a no-op without active timings)."""
    t0 = time.perf_counter()
    try:
        yield
    finally:
        record(name, time.perf_counter() - t0)


def log_line(route: str, method: str, cached: bool, outcome: str, ms: Dict[str, float]) -> str:
    """The WARNING-level log line (Cloud Run shows WARNING). Names and numbers only."""
    parts = " ".join(f"{k}={ms[k]:.0f}ms" for k in
                     ("routing", "geocode", "embedding", "retrieval", "weather",
                      "synthesis_first", "synthesis", "total") if k in ms)
    return f"ai_timing route={route} router={method} cached={int(cached)} outcome={outcome} {parts}"
