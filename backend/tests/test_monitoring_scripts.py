"""Alerts as code: shell syntax, and the dry run prints the agreed metrics and thresholds."""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

DIR = Path(__file__).resolve().parents[2] / "scripts" / "monitoring"
SCRIPTS = ["common.sh", "setup_alerts.sh", "teardown_alerts.sh", "pull_report.sh"]


@pytest.mark.parametrize("name", SCRIPTS)
def test_bash_syntax(name):
    assert subprocess.run(["bash", "-n", str(DIR / name)]).returncode == 0


def _dry(name):
    env = {**os.environ, "DRY_RUN": "1"}
    out = subprocess.run(["bash", str(DIR / name)], env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return out.stdout


def test_setup_dry_run_only_deep_health_and_uptime_objects():
    out = _dry("setup_alerts.sh")
    assert "gcloud logging metrics" not in out
    for retired in ("5xx spike", "AI failure spike", "new user report", "http_5xx", "ai_failures",
                    "user_reports"):
        assert retired not in out
    # uptime check: GET https /api/health/deep, 200, every 5 min, 3+ regions, 10 s timeout
    create = [l for l in out.splitlines() if "uptime create" in l]
    assert len(create) == 1
    line = create[0]
    assert "host=trailblaze-api-901026873073.us-central1.run.app" in line
    assert "--protocol=https" in line and "--path=/api/health/deep" in line
    assert "--request-method=get" in line and "--status-codes=200" in line
    assert "--period=5" in line and "--timeout=10" in line
    regions = re.search(r"--regions=(\S+)", line).group(1).split(",")
    assert len(regions) >= 3
    blocks = re.findall(r"^\{\n.*?^\}$", out, flags=re.S | re.M)
    assert len(blocks) == 1
    pol = json.loads(blocks[0])
    assert pol["displayName"] == "TrailBlaze: deep health failing"
    cond = pol["conditions"][0]["conditionThreshold"]
    assert "check_passed" in cond["filter"]
    assert cond["aggregations"][0]["crossSeriesReducer"] == "REDUCE_COUNT_FALSE"
    assert cond["comparison"] == "COMPARISON_GT" and cond["thresholdValue"] == 1  # 2+ regions
    assert "notificationChannels/" in out and "channels create" not in out
    assert "policies delete" not in out and "uptime delete" not in out


def test_setup_checks_for_existing_before_creating():
    text = (DIR / "setup_alerts.sh").read_text()
    assert "policies list" in text and "list-configs" in text and "skipped" in text


def test_teardown_dry_run_handles_new_and_removed_objects():
    out = _dry("teardown_alerts.sh")
    for name in ("deep health failing", "5xx spike", "AI failure spike", "new user report"):
        assert f'<id of "TrailBlaze: {name}">' in out
    assert out.count("policies delete") == 4 and out.count("uptime delete") == 1
    assert out.count("metrics delete") == 3
    assert 'uptime delete <id of "TrailBlaze: deep health">' in out


def test_pull_report_dry_run_is_read_only(tmp_path):
    log = tmp_path / "report.log"
    env = {**os.environ, "DRY_RUN": "1", "REPORT_LOG": str(log)}
    out = subprocess.run(["bash", str(DIR / "pull_report.sh"), "--hours", "6"], env=env,
                         capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    assert "--freshness=6h" in out.stdout and "no problems" in out.stdout
    assert not log.exists()
    cmds = [l for l in out.stdout.splitlines() if l.startswith("DRY-RUN: gcloud")]
    assert cmds and all(("logging read" in l or "time-series list" in l or "list-configs" in l)
                        for l in cmds)
    text = (DIR / "pull_report.sh").read_text()
    for write in (" create ", " delete ", " update ", " patch "):
        assert write not in text.replace("appended", "")


def _canned(path, data):
    path.write_text(json.dumps(data))
    return str(path)


def _run_parser(tmp_path, **sources):
    files = {}
    for name in ("requests", "errors", "reports", "client-errors", "uptime", "configs"):
        files[name] = _canned(tmp_path / f"{name}.json", sources.get(name, []))
    args = [sys.executable, "-I", str(DIR / "pull_report.py"), "--now", "2027-01-01T21:00:00+00:00"]
    for k, v in files.items():
        args += [f"--{k}", v]
    out = subprocess.run(args, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return out.stdout


def test_pull_report_no_problems(tmp_path):
    out = _run_parser(tmp_path)
    assert out.strip() == "2027-01-01 ~14:00 MT | pull_report (last 24 h) | no problems | - | - | -"


def test_pull_report_groups_and_never_leaks(tmp_path):
    secret_uid = "uid-SECRET-123456"
    req = lambda route, status, uid_hash="abcd1234abcd1234": {  # noqa: E731
        "jsonPayload": {"event": "request", "route": route, "status": status,
                        "uid_hash": uid_hash, "uid": secret_uid, "request_id": "r1"}}
    data = dict(
        requests=[req("/api/trails/{trail_id}", 500), req("/api/trails/{trail_id}", 500),
                  req("/api/chat", 503), req("/api/chat", 503), req("/api/chat", 503),
                  req("/api/chat", 200)],
        errors=[
            {"jsonPayload": {"event": "unhandled_exception",
                             "message": "Traceback (most recent call last):\n  File x\n"
                                        "ValueError: bad input from alice@example.com token "
                                        "eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop.sig"}},
            {"jsonPayload": {"event": "unhandled_exception",
                             "message": "Traceback (most recent call last):\n  File y\n"
                                        "ValueError: bad input from bob@example.com token "
                                        "eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop.sig"}},
        ],
        reports=[{"jsonPayload": {"event": "user_report_created", "feedback_id": "abc123",
                                  "kind": "report_problem", "message": "my email is me@x.com BODYTEXT"}}],
        **{"client-errors": [{"jsonPayload": {"event": "client_error_reported", "fingerprint": "f00d",
                                              "message": "BODYTEXT2"}}] * 2},
        uptime=[{"metric": {"labels": {"check_id": "c1"}},
                 "points": [{"value": {"boolValue": False}}, {"value": {"boolValue": True}},
                            {"value": {"boolValue": False}}]}],
        configs=[{"name": "projects/p/uptimeCheckConfigs/c1", "httpCheck": {"path": "/api/health/deep"}}],
    )
    out = _run_parser(tmp_path, **data)
    assert "2 x 500 on /api/trails/{trail_id}" in out
    assert "3 x 503 on /api/chat" in out and "3 x AI failure" in out
    assert "2 x unhandled exception: ValueError: bad input from [email] token [redacted]" in out
    assert "1 x user report created (ids: abc123)" in out
    assert "2 x client error f00d" in out
    assert "2 failed uptime samples for /api/health/deep" in out
    assert out.count("OPEN (auto)") == len(out.strip().splitlines())
    for line in out.strip().splitlines():
        assert line.startswith("2027-01-01 ~14:00 MT | ") and len(line.split(" | ")) == 6
    for banned in ("@", secret_uid, "abcd1234abcd1234", "BODYTEXT", "BODYTEXT2", "eyJ", "alice", "bob"):
        assert banned not in out


def test_pull_report_unreadable_sources_are_said_so(tmp_path):
    files = {n: str(tmp_path / f"{n}.json") for n in
             ("requests", "errors", "reports", "client-errors", "uptime", "configs")}
    for f in files.values():
        Path(f).write_text("null")
    args = [sys.executable, "-I", str(DIR / "pull_report.py")]
    for k, v in files.items():
        args += [f"--{k}", v]
    out = subprocess.run(args, capture_output=True, text=True).stdout
    assert "request log not readable" in out and "uptime check failures not queryable" in out
    assert "no problems" not in out
