#!/usr/bin/env bash
# Stage 4.8: log-based metrics and email alert policies for TrailBlaze. Idempotent: every
# metric and policy is looked up by name and skipped when it already exists. Safe to re-run.
#
#   scripts/monitoring/setup_alerts.sh            # create what is missing
#   DRY_RUN=1 scripts/monitoring/setup_alerts.sh  # print the plan and the policy JSON, no gcloud calls
#
# Needs: gcloud logged in, project trailblaze-ai-518501 (override with PROJECT=...), and the
# existing email notification channel (looked up by type "email"; a new one is never created).
#
# COST: 3 alert conditions. Cloud Monitoring charges per alert condition per month
# ($0.10 each is the figure in WORKFLOW.md, so about $0.30/month; TODO: verify on the Cloud
# Monitoring pricing page) plus small time-series query charges for the policies.
# Log-based metrics count the log lines we already write; user-defined metric ingestion
# cost is TODO: verify on the pricing page (the volume here is a few samples per minute).
# The owner's cap for all of Stage 4.8 is $1/month.
#
# Error Reporting emails (new error group) are NOT created here: see README.md, they are
# set up in the console.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$HERE/common.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# --- APIs (free) ----------------------------------------------------------------------------
run gcloud services enable monitoring.googleapis.com logging.googleapis.com \
  clouderrorreporting.googleapis.com --project "$PROJECT"

# --- Log-based metrics ----------------------------------------------------------------------
# http_5xx: Cloud Run's own request log, status 500 and above.
FILTER_5XX='resource.type="cloud_run_revision" AND resource.labels.service_name="'"$SERVICE"'" AND logName="projects/'"$PROJECT"'/logs/run.googleapis.com%2Frequests" AND httpRequest.status>=500'
# ai_failures: our request line (backend/app/logging_setup.py) for the chat routes, status 503
# (assistant_unavailable). chat.py needs no change: the 503 is already in the request log.
FILTER_AI='resource.type="cloud_run_revision" AND resource.labels.service_name="'"$SERVICE"'" AND jsonPayload.event="request" AND jsonPayload.route=("/api/chat" OR "/api/chat/stream") AND jsonPayload.status=503'
# user_reports: the user_report_created line written by backend/app/routes/feedback.py.
FILTER_REPORTS='resource.type="cloud_run_revision" AND resource.labels.service_name="'"$SERVICE"'" AND jsonPayload.event="user_report_created"'

ensure_metric() {  # name, description, filter
  local name="$1" desc="$2" filter="$3"
  if [ "$DRY_RUN" != "1" ] && gcloud logging metrics describe "$name" --project "$PROJECT" >/dev/null 2>&1; then
    echo "metric $name exists: skipped"
    return
  fi
  run gcloud logging metrics create "$name" --project "$PROJECT" \
    --description "$desc" --log-filter "$filter"
}

ensure_metric "$METRIC_5XX" "TrailBlaze API responses with status >= 500" "$FILTER_5XX"
ensure_metric "$METRIC_AI" "TrailBlaze chat requests answered 503 (assistant unavailable)" "$FILTER_AI"
ensure_metric "$METRIC_REPORTS" "New Report a problem messages" "$FILTER_REPORTS"

# --- Notification channel (existing email channel, never created here) -----------------------
if [ "$DRY_RUN" = "1" ]; then
  CHANNEL="projects/$PROJECT/notificationChannels/EXISTING_EMAIL_CHANNEL_ID"
else
  CHANNEL="$($GCLOUD_MON channels list --project "$PROJECT" \
    --filter='type="email"' --format='value(name)' | head -n 1)"
  if [ -z "$CHANNEL" ]; then
    echo "No email notification channel found in $PROJECT. Create one in the console first." >&2
    exit 1
  fi
fi
echo "using notification channel: $CHANNEL"

# --- Alert policies ---------------------------------------------------------------------------
write_policy() {  # file, policy name, condition name, metric, window seconds, threshold, doc
  cat > "$1" <<JSON
{
  "displayName": "$2",
  "combiner": "OR",
  "enabled": true,
  "notificationChannels": ["$CHANNEL"],
  "alertStrategy": {"autoClose": "1800s"},
  "documentation": {"mimeType": "text/markdown", "content": "$7 Runbook: docs/monitoring.md"},
  "conditions": [{
    "displayName": "$3",
    "conditionThreshold": {
      "filter": "metric.type=\"logging.googleapis.com/user/$4\" AND resource.type=\"cloud_run_revision\"",
      "aggregations": [{
        "alignmentPeriod": "${5}s",
        "perSeriesAligner": "ALIGN_SUM",
        "crossSeriesReducer": "REDUCE_SUM"
      }],
      "comparison": "COMPARISON_GT",
      "thresholdValue": $6,
      "duration": "0s",
      "trigger": {"count": 1}
    }
  }]
}
JSON
}

ensure_policy() {  # policy name, file
  local name="$1" file="$2" existing=""
  if [ "$DRY_RUN" = "1" ]; then
    echo "DRY-RUN: policy JSON for \"$name\":"; cat "$file"
  else
    existing="$($GCLOUD_MON policies list --project "$PROJECT" \
      --filter="displayName=\"$name\"" --format='value(name)')"
    if [ -n "$existing" ]; then
      echo "policy \"$name\" exists: skipped"
      return
    fi
  fi
  run $GCLOUD_MON policies create --project "$PROJECT" --policy-from-file "$file"
}

# 5xx spike: more than 5 in 5 minutes.
write_policy "$TMP/5xx.json" "$POLICY_5XX" "http_5xx > 5 in 5 min" "$METRIC_5XX" 300 5 \
  "More than 5 responses with status 500 or above in 5 minutes."
# AI failure spike: more than 3 in 10 minutes.
write_policy "$TMP/ai.json" "$POLICY_AI" "ai_failures > 3 in 10 min" "$METRIC_AI" 600 3 \
  "More than 3 chat requests answered 503 (assistant unavailable) in 10 minutes."
# Any new user report: above 0 in 5 minutes.
write_policy "$TMP/reports.json" "$POLICY_REPORTS" "user_reports > 0 in 5 min" "$METRIC_REPORTS" 300 0 \
  "Someone sent Report a problem. Read it in admin, Feedback."

ensure_policy "$POLICY_5XX" "$TMP/5xx.json"
ensure_policy "$POLICY_AI" "$TMP/ai.json"
ensure_policy "$POLICY_REPORTS" "$TMP/reports.json"

echo "done. Next: turn on Error Reporting email notifications in the console (scripts/monitoring/README.md)."
