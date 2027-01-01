#!/usr/bin/env bash
# READ-ONLY problem report from Cloud Logging and Cloud Monitoring. Appends one block to
# <repo root>/report.log (git-ignored; override with REPORT_LOG=path), one line per group:
#   time MT | source | what failed | likely cause | fix or status | commit
# Status is always "OPEN (auto)"; change it by hand when fixed.
#
#   scripts/monitoring/pull_report.sh              # last 24 h
#   scripts/monitoring/pull_report.sh --hours 6
#   DRY_RUN=1 scripts/monitoring/pull_report.sh    # print the gcloud commands, run nothing
#
# Only `gcloud logging read`, `gcloud monitoring ... list` style reads run; nothing is created,
# changed or deleted anywhere, and the only write is appending to the local file. Parsing and
# redaction are in pull_report.py (no emails, uids, tokens or message bodies are printed).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$HERE/common.sh"

HOURS=24
while [ $# -gt 0 ]; do
  case "$1" in
    --hours) HOURS="${2:?--hours needs a number}"; shift 2 ;;
    *) echo "usage: pull_report.sh [--hours N]" >&2; exit 2 ;;
  esac
done
case "$HOURS" in ''|*[!0-9]*) echo "--hours must be a whole number" >&2; exit 2 ;; esac

PY="${PYTHON:-python3}"
ROOT="$(git -C "$HERE" rev-parse --show-toplevel 2>/dev/null || (cd "$HERE/../.." && pwd))"
REPORT_LOG="${REPORT_LOG:-$ROOT/report.log}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

BASE='resource.type="cloud_run_revision" AND resource.labels.service_name="'"$SERVICE"'"'
F_REQ="$BASE"' AND jsonPayload.event="request" AND jsonPayload.status>=500'
F_ERR="$BASE"' AND (jsonPayload.event="unhandled_exception" OR jsonPayload."@type"="type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent")'
F_REP="$BASE"' AND jsonPayload.event="user_report_created"'
F_CLI="$BASE"' AND jsonPayload.event="client_error_reported"'

NOW_UTC="$(date -u +%Y-%m-%dT%H:%M:%S+00:00)"
START_UTC="$(date -u -v-"${HOURS}"H +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "-${HOURS} hours" +%Y-%m-%dT%H:%M:%SZ)"
END_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

logread() {  # outfile, filter. A failed read leaves "null" so the report says "not readable".
  local out="$1" filter="$2"
  if [ "$DRY_RUN" = "1" ]; then
    printf "DRY-RUN: gcloud logging read '%s' --project %s --freshness=%sh --limit=5000 --format=json > %s\n" \
      "$filter" "$PROJECT" "$HOURS" "$(basename "$out")"
    echo '[]' > "$out"; return
  fi
  gcloud logging read "$filter" --project "$PROJECT" --freshness="${HOURS}h" --limit=5000 \
    --format=json > "$out" 2>/dev/null || echo 'null' > "$out"
}
monread() {  # outfile, then the gcloud monitoring arguments
  local out="$1"; shift
  if [ "$DRY_RUN" = "1" ]; then
    printf 'DRY-RUN: %s %s --project %s --format=json > %s\n' "$GCLOUD_MON" "$*" "$PROJECT" "$(basename "$out")"
    echo '[]' > "$out"; return
  fi
  # shellcheck disable=SC2086
  $GCLOUD_MON "$@" --project "$PROJECT" --format=json > "$out" 2>/dev/null || echo 'null' > "$out"
}

logread "$TMP/requests.json" "$F_REQ"
logread "$TMP/errors.json" "$F_ERR"
logread "$TMP/reports.json" "$F_REP"
logread "$TMP/client.json" "$F_CLI"
# Uptime: check_passed time series (false = a region failed) and the check names/paths.
# TODO: verify that `time-series list` exists in the installed gcloud; if not, the report says
# "not queryable".
monread "$TMP/uptime.json" time-series list \
  --filter='metric.type="monitoring.googleapis.com/uptime_check/check_passed"' \
  --interval-start-time="$START_UTC" --interval-end-time="$END_UTC"
monread "$TMP/configs.json" uptime list-configs

REPORT="$("$PY" -I "$HERE/pull_report.py" --hours "$HOURS" --now "$NOW_UTC" \
  --requests "$TMP/requests.json" --errors "$TMP/errors.json" --reports "$TMP/reports.json" \
  --client-errors "$TMP/client.json" --uptime "$TMP/uptime.json" --configs "$TMP/configs.json")"
printf '%s\n' "$REPORT"

if [ "$DRY_RUN" = "1" ]; then
  echo "DRY-RUN: would append the lines above to $REPORT_LOG"
else
  printf '\n%s\n' "$REPORT" >> "$REPORT_LOG"
  echo "appended to $REPORT_LOG"
fi
