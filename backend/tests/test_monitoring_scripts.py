"""Alerts as code: shell syntax, and the dry run prints the agreed metrics and thresholds."""

import json
import os
import re
import subprocess
from pathlib import Path

import pytest

DIR = Path(__file__).resolve().parents[2] / "scripts" / "monitoring"
SCRIPTS = ["common.sh", "setup_alerts.sh", "teardown_alerts.sh"]


@pytest.mark.parametrize("name", SCRIPTS)
def test_bash_syntax(name):
    assert subprocess.run(["bash", "-n", str(DIR / name)]).returncode == 0


def _dry(name):
    env = {**os.environ, "DRY_RUN": "1"}
    out = subprocess.run(["bash", str(DIR / name)], env=env, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return out.stdout


def test_setup_dry_run_policies_and_metrics():
    out = _dry("setup_alerts.sh")
    for metric in ("http_5xx", "ai_failures", "user_reports"):
        assert f"gcloud logging metrics create {metric} " in out
    assert "httpRequest.status>=500" in out
    assert 'jsonPayload.route=("/api/chat" OR "/api/chat/stream") AND jsonPayload.status=503' in out
    assert 'jsonPayload.event="user_report_created"' in out
    blocks = re.findall(r"^\{\n.*?^\}$", out, flags=re.S | re.M)
    policies = {json.loads(b)["displayName"]: json.loads(b) for b in blocks}
    got = {n: (p["conditions"][0]["conditionThreshold"]["thresholdValue"],
               p["conditions"][0]["conditionThreshold"]["aggregations"][0]["alignmentPeriod"])
           for n, p in policies.items()}
    assert got == {"TrailBlaze: 5xx spike": (5, "300s"),
                   "TrailBlaze: AI failure spike": (3, "600s"),
                   "TrailBlaze: new user report": (0, "300s")}
    assert "notificationChannels/" in out and "channels create" not in out


def test_setup_checks_for_existing_before_creating():
    text = (DIR / "setup_alerts.sh").read_text()
    assert "metrics describe" in text and "policies list" in text and "skipped" in text


def test_teardown_dry_run_deletes_everything_it_created():
    out = _dry("teardown_alerts.sh")
    assert out.count("policies delete") == 3 and out.count("metrics delete") == 3
