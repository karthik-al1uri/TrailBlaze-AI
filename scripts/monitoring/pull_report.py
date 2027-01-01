"""Parsing half of pull_report.sh: canned or real `gcloud logging read --format=json` output in,
report.log lines out. Run as `python -I pull_report.py ...` (no third-party imports).

Format of every line: time MT | source | what failed | likely cause | fix or status | commit

Privacy: only counts, route templates, statuses, fingerprints, feedback ids and the error type
plus first line of an exception are printed. Emails and token-like strings are removed from
anything printed; uids, uid hashes, user report text and request bodies are never read.
"""

import argparse
import json
import re
from collections import Counter
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

STATUS = "OPEN (auto)"
AI_ROUTES = ("/api/chat", "/api/chat/stream")
EMAIL = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(?:\.[A-Za-z0-9\-]+)+")
TOKENISH = re.compile(r"\b(?:[A-Za-z0-9_\-]{32,}|eyJ[A-Za-z0-9_\-\.]{10,})\b")
ID_OK = re.compile(r"^[A-Za-z0-9_\-]{1,40}$")
MAX_LINE = 120


def scrub(text, limit=MAX_LINE):
    text = EMAIL.sub("[email]", str(text))
    text = TOKENISH.sub("[redacted]", text)
    text = " ".join(text.split())
    return text[:limit]


def load(path):
    """A list of log entries, or None when the source could not be read."""
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, list) else None


def payload(entry):
    p = entry.get("jsonPayload") if isinstance(entry, dict) else None
    return p if isinstance(p, dict) else {}


def first_line(message):
    """Error type and first line. Tracebacks start with 'Traceback': use their last line."""
    lines = [l.strip() for l in str(message).splitlines() if l.strip()]
    if not lines:
        return "unknown error"
    if lines[0].startswith("Traceback") and len(lines) > 1:
        return scrub(lines[-1])
    return scrub(lines[0])


def build_lines(now, hours, requests, errors, reports, client_errs, uptime, configs):
    mt = now.astimezone(ZoneInfo("America/Denver"))
    when = mt.strftime("%Y-%m-%d ~%H:%M MT")
    source = f"pull_report (last {hours} h)"
    out = []

    def add(what, cause):
        out.append(f"{when} | {source} | {what} | {cause} | {STATUS} | -")

    if requests is None:
        add("request log not readable", "gcloud logging read failed (login or permission)")
    else:
        c5, cai = Counter(), Counter()
        for e in requests:
            p = payload(e)
            status, route = p.get("status"), p.get("route")
            if not isinstance(status, int) or status < 500:
                continue
            route = scrub(route or "unmatched", 80)
            c5[(route, status)] += 1
            if status == 503 and p.get("route") in AI_ROUTES:
                cai[route] += 1
        for (route, status), n in sorted(c5.items(), key=lambda kv: (-kv[1], kv[0])):
            add(f"{n} x {status} on {route}", "server error; see Error Reporting and the request log")
        for route, n in sorted(cai.items(), key=lambda kv: (-kv[1], kv[0])):
            add(f"{n} x AI failure (503 on {route})",
                "assistant unavailable: index or graph not loaded, or pipeline error")

    if errors is None:
        add("unhandled exceptions not readable", "gcloud logging read failed")
    else:
        groups = Counter()
        for e in errors:
            p = payload(e)
            msg = p.get("message") or e.get("textPayload") or ""
            groups[first_line(msg)] += 1
        for text, n in sorted(groups.items(), key=lambda kv: (-kv[1], kv[0])):
            add(f"{n} x unhandled exception: {text}", "backend bug; open the group in Error Reporting")

    if reports is None:
        add("user reports not readable", "gcloud logging read failed")
    elif reports:
        ids = []
        for e in reports:
            fid = payload(e).get("feedback_id")
            if isinstance(fid, str) and ID_OK.match(fid):
                ids.append(fid)
        shown = ", ".join(ids[:10]) + (" ..." if len(ids) > 10 else "")
        add(f"{len(reports)} x user report created (ids: {shown or 'n/a'})",
            "someone used Report a problem; read it in /admin, Feedback")

    if client_errs is None:
        add("client errors not readable", "gcloud logging read failed")
    else:
        fps = Counter()
        for e in client_errs:
            fp = payload(e).get("fingerprint")
            if isinstance(fp, str) and ID_OK.match(fp):
                fps[fp] += 1
        for fp, n in sorted(fps.items(), key=lambda kv: (-kv[1], kv[0])):
            add(f"{n} x client error {fp}", "frontend error; see /admin, Errors")

    paths = {}
    for c in configs or []:
        if isinstance(c, dict):
            cid = str(c.get("name", "")).rsplit("/", 1)[-1]
            paths[cid] = (c.get("httpCheck") or {}).get("path") or scrub(c.get("displayName", cid), 60)
    if uptime is None:
        add("uptime check failures not queryable",
            "gcloud monitoring read unavailable here (TODO: verify); see Cloud Monitoring, Uptime checks")
    else:
        fails = Counter()
        for s in uptime:
            cid = ((s.get("metric") or {}).get("labels") or {}).get("check_id", "")
            for pt in s.get("points") or []:
                if (pt.get("value") or {}).get("boolValue") is False:
                    fails[paths.get(cid, scrub(cid, 40) or "unknown check")] += 1
        for path, n in sorted(fails.items()):
            add(f"{n} failed uptime samples for {path}", "site or deep health check failing in some region")

    if not out:
        out.append(f"{when} | {source} | no problems | - | - | -")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hours", type=int, default=24)
    ap.add_argument("--now", help="ISO time (tests); default is the current time")
    for name in ("requests", "errors", "reports", "client-errors", "uptime", "configs"):
        ap.add_argument(f"--{name}", required=True)
    a = ap.parse_args()
    now = datetime.fromisoformat(a.now) if a.now else datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    lines = build_lines(now, a.hours, load(a.requests), load(a.errors), load(a.reports),
                        load(a.client_errors), load(a.uptime), load(a.configs))
    print("\n".join(lines))


if __name__ == "__main__":
    main()
