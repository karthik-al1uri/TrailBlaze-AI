"""The streaming probe: SSE parsing and the incremental / all-at-once verdict."""

import importlib.util
import pathlib

spec = importlib.util.spec_from_file_location(
    "probe_stream", pathlib.Path(__file__).resolve().parents[2] / "scripts" / "probe_stream.py")
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def test_parse_blocks():
    lines = ["event: meta", 'data: {"a":1}', "", "event: delta", 'data: {"text":"hi"}', "",
             "data: x", "data: y", ""]
    assert list(probe.parse_blocks(lines)) == [
        ("meta", '{"a":1}'), ("delta", '{"text":"hi"}'), ("message", "x\ny")]


def ev(*pairs):
    return [(t, name, "") for t, name in pairs]


def test_incremental_when_deltas_are_spread():
    events = ev((0.1, "meta"), (1.0, "delta"), (1.3, "delta"), (1.6, "delta"), (2.0, "delta"), (2.1, "done"))
    assert probe.verdict(events).startswith("INCREMENTAL")


def test_all_at_once_when_deltas_arrive_together_at_the_end():
    events = ev((0.1, "meta"), (5.00, "delta"), (5.01, "delta"), (5.02, "delta"), (5.03, "delta"), (5.04, "done"))
    assert probe.verdict(events).startswith("ALL AT ONCE")


def test_missing_done_or_deltas():
    assert probe.verdict(ev((0.1, "meta"), (1.0, "delta"))).startswith("NO DONE")
    assert probe.verdict(ev((0.1, "meta"), (1.0, "done"))).startswith("NO DELTAS")
