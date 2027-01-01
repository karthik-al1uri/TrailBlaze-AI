"""Streaming probe: does Ask AI stream through this URL, or does everything arrive at once?

POSTs one question to <base-url>/api/chat with Accept: text/event-stream and prints when each
server-sent event arrives (meta, status, delta..., done), then a verdict: incremental (the first
delta arrives well before done) or all at once (a proxy or CDN buffered the stream).

Usage (project venv, httpx is already installed):
  PROBE_ID_TOKEN=<firebase id token> python scripts/probe_stream.py http://localhost:3002
  python scripts/probe_stream.py https://<host> --question "Easy hikes near Boulder"

The backend needs a signed-in, AI-enabled user, so pass a Firebase ID token in the environment
variable PROBE_ID_TOKEN. It is sent as a bearer header and never printed. Each run is one real
question (it counts toward that user's quota and costs a model call unless the backend is a fake).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

import httpx

DEFAULT_QUESTION = "What are some easy family-friendly hikes near Boulder?"
MIN_SPREAD_S = 0.25  # deltas spread over less than this, or fewer than 3 deltas: treated as one block
MIN_DELTAS = 3


def parse_blocks(lines):
    """Yield (event, data) for each SSE block from an iterator of text lines."""
    event, data = "message", []
    for line in lines:
        if line == "":
            if data:
                yield event, "\n".join(data)
            event, data = "message", []
        elif line.startswith("event:"):
            event = line[6:].strip()
        elif line.startswith("data:"):
            data.append(line[5:].lstrip(" "))


def verdict(events) -> str:
    """events: [(seconds, name, info)]. Incremental if the deltas are spread out in time."""
    deltas = [t for t, name, _ in events if name == "delta"]
    done = next((t for t, name, _ in events if name == "done"), None)
    if done is None:
        return "NO DONE EVENT: the stream ended early or failed (see the last event above)"
    if not deltas:
        return "NO DELTAS: the answer arrived only in the done event"
    spread = deltas[-1] - deltas[0]
    lead = done - deltas[0]
    if len(deltas) >= MIN_DELTAS and spread >= MIN_SPREAD_S:
        return (f"INCREMENTAL: first delta at {deltas[0]:.2f}s, done at {done:.2f}s "
                f"({lead:.2f}s earlier), {len(deltas)} deltas spread over {spread:.2f}s")
    return (f"ALL AT ONCE: {len(deltas)} deltas within {spread:.2f}s of each other, "
            f"first delta at {deltas[0]:.2f}s, done at {done:.2f}s (buffered by a proxy, or too short to tell)")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("base_url", help="e.g. http://localhost:3002 (Next proxy) or http://localhost:8002 (backend)")
    ap.add_argument("--question", default=DEFAULT_QUESTION)
    ap.add_argument("--path", default="/api/chat")
    ap.add_argument("--timeout", type=float, default=90.0)
    ap.add_argument("--max-lines", type=int, default=30, help="print at most this many event lines")
    args = ap.parse_args(argv)

    token = os.environ.get("PROBE_ID_TOKEN", "").strip()
    headers = {"Accept": "text/event-stream", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    else:
        print("note: PROBE_ID_TOKEN is not set; a server that needs sign-in will answer 401", file=sys.stderr)

    url = args.base_url.rstrip("/") + args.path
    events = []
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=httpx.Timeout(args.timeout, connect=10.0)) as client:
            with client.stream("POST", url, headers=headers,
                               json={"query": args.question, "language": "en"}) as resp:
                t_headers = time.perf_counter() - t0
                ctype = resp.headers.get("content-type", "")
                print(f"POST {url}\nstatus {resp.status_code}  content-type {ctype}  "
                      f"headers at {t_headers:.2f}s  content-encoding {resp.headers.get('content-encoding', 'none')}")
                if resp.status_code != 200 or "event-stream" not in ctype:
                    resp.read()
                    print("not a stream; body:", resp.text[:300].replace(token, "***") if token else resp.text[:300])
                    return 2
                for name, raw in parse_blocks(resp.iter_lines()):
                    t = time.perf_counter() - t0
                    try:
                        obj = json.loads(raw)
                    except ValueError:
                        obj = {}
                    info = ""
                    if name == "delta":
                        info = f"{len(obj.get('text', ''))} chars"
                    elif name == "status":
                        info = str(obj.get("step", ""))
                    elif name == "error":
                        info = str(obj)
                    events.append((t, name, info))
    except httpx.HTTPError as exc:
        print(f"request failed: {type(exc).__name__}")
        return 2

    shown = events if len(events) <= args.max_lines else events[:args.max_lines - 4] + events[-3:]
    for i, (t, name, info) in enumerate(shown):
        if len(events) > args.max_lines and i == args.max_lines - 4:
            print(f"  ... {len(events) - len(shown)} more events ...")
        print(f"  +{t:6.2f}s  {name:<7} {info}")
    print(verdict(events))
    return 0


if __name__ == "__main__":
    sys.exit(main())
