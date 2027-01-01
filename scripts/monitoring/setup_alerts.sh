#!/usr/bin/env bash
# Stage 4.8 follow-up: the only email alerts for TrailBlaze. Idempotent: every object is looked
# up by display name and skipped when it already exists. Safe to re-run.
#
#   scripts/monitoring/setup_alerts.sh            # create what is missing
#   DRY_RUN=1 scripts/monitoring/setup_alerts.sh  # print the plan and the policy JSON, no gcloud calls
#
# Owner decision: email ONLY for (1) site down (the existing /health uptime check and its alert,
# left untouched here) and (2) deep health failing (created here). 5xx spikes, AI failures, user
# reports and client errors are NOT emailed: they show in /admin, Health, and in
# scripts/monitoring/pull_report.sh. The earlier 5xx / AI-failure / user-report policies and
# log-based metrics are no longer created; teardown_alerts.sh deletes them if they exist.
#
# Needs: gcloud logged in, project trailblaze-ai-518501 (override with PROJECT=...), and the
# existing email notification channel (looked up by type "email"; a new one is never created).
#
# COST: 2 alert conditions in total (the existing /health alert plus the deep-health one).
# Cloud Monitoring charges per alert condition per month (WORKFLOW.md uses $0.10 each, so about
# $0.20/month; TODO: verify Cloud Monitoring pricing for alert conditions and uptime checks).
# Uptime checks: the first checks may be free, a 5-minute check from 3+ regions is about
# 26k executions a month (TODO: verify the uptime check pricing). Cap for Stage 4.8: $1/month.
#
# Error Reporting emails (new error group) are NOT created here and stay off (see README.md).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$HERE/common.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# --- APIs (free) ----------------------------------------------------------------------------
run gcloud services enable monitoring.googleapis.com --project "$PROJECT"

# --- Existing /health uptime check and alert: detect by display name, print, never change ----
echo "existing uptime checks and alert policies matching \"$EXISTING_UPTIME_MATCH\" (left as they are):"
if [ "$DRY_RUN" = "1" ]; then
  echo "DRY-RUN: $GCLOUD_MON uptime list-configs --project $PROJECT (display names matching \"$EXISTING_UPTIME_MATCH\")"
  echo "DRY-RUN: $GCLOUD_MON policies list --project $PROJECT (display names matching \"$EXISTING_UPTIME_MATCH\")"
else
  $GCLOUD_MON uptime list-configs --project "$PROJECT" --format='value(displayName,name)' \
    | grep -i -- "$EXISTING_UPTIME_MATCH" | grep -v -F -- "$UPTIME_DEEP" || echo "  (no existing uptime check found by name)"
  $GCLOUD_MON policies list --project "$PROJECT" --format='value(displayName,name)' \
    | grep -i -- "$EXISTING_UPTIME_MATCH" | grep -v -F -- "$POLICY_DEEP" || echo "  (no existing alert policy found by name)"
fi

# --- Uptime check on /api/health/deep ---------------------------------------------------------
# HTTP GET over https, expects 200, every 5 minutes, from 3 regions, 10 s timeout.
# TODO: verify `gcloud monitoring uptime create` flags on the installed gcloud
# (regions: usa-oregon, usa-iowa, usa-virginia, europe, south-america, asia-pacific).
CHECK_ID=""
if [ "$DRY_RUN" != "1" ]; then
  CHECK_ID="$($GCLOUD_MON uptime list-configs --project "$PROJECT" \
    --filter="displayName=\"$UPTIME_DEEP\"" --format='value(name)' | head -n 1)"
  CHECK_ID="${CHECK_ID##*/}"
fi
if [ -n "$CHECK_ID" ]; then
  echo "uptime check \"$UPTIME_DEEP\" exists: skipped"
else
  run $GCLOUD_MON uptime create "$UPTIME_DEEP" --project "$PROJECT" \
    --resource-type=uptime-url \
    --resource-labels="host=$API_HOST,project_id=$PROJECT" \
    --protocol=https --path="$DEEP_PATH" --port=443 \
    --request-method=get --status-codes=200 --period=5 --timeout=10 \
    --regions=usa-oregon,usa-iowa,usa-virginia
  if [ "$DRY_RUN" = "1" ]; then
    CHECK_ID="DEEP_CHECK_ID"
  else
    CHECK_ID="$($GCLOUD_MON uptime list-configs --project "$PROJECT" \
      --filter="displayName=\"$UPTIME_DEEP\"" --format='value(name)' | head -n 1)"
    CHECK_ID="${CHECK_ID##*/}"
  fi
fi

# --- Notification channel (existing email channel, never created here) -----------------------
if [ "$DRY_RUN" = "1" ]; then
  CHANNEL="projects/$PROJECT/notificationChannels/EXISTING_EMAIL_CHANNEL_ID"
else
  # `channels list` is only in the gcloud beta component (not installed here), so reuse the email
  # channel of the existing /health alert policy. CHANNEL can also be passed in the environment.
  CHANNEL="${CHANNEL:-$($GCLOUD_MON policies list --project "$PROJECT" \
    --filter='displayName="trailblaze-api /health is failing"' --format='value(notificationChannels[0])' | head -n 1)}"
  if [ -z "$CHANNEL" ]; then
    echo "No email notification channel found in $PROJECT. Create one in the console first." >&2
    exit 1
  fi
fi
echo "using notification channel: $CHANNEL"

# --- Alert policy: deep health failing in 2+ regions ------------------------------------------
# check_passed is a boolean per region; REDUCE_COUNT_FALSE counts the regions that fail.
cat > "$TMP/deep.json" <<JSON
{
  "displayName": "$POLICY_DEEP",
  "combiner": "OR",
  "enabled": true,
  "notificationChannels": ["$CHANNEL"],
  "alertStrategy": {"autoClose": "1800s"},
  "documentation": {"mimeType": "text/markdown", "content": "GET $DEEP_PATH failed from 2 or more regions. Check which part fails (database, index, search, model_config). Runbook: docs/monitoring.md"},
  "conditions": [{
    "displayName": "deep health check failing in 2+ regions",
    "conditionThreshold": {
      "filter": "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND metric.label.check_id=\"$CHECK_ID\" AND resource.type=\"uptime_url\"",
      "aggregations": [{
        "alignmentPeriod": "300s",
        "perSeriesAligner": "ALIGN_NEXT_OLDER",
        "crossSeriesReducer": "REDUCE_COUNT_FALSE",
        "groupByFields": ["resource.label.*"]
      }],
      "comparison": "COMPARISON_GT",
      "thresholdValue": 1,
      "duration": "0s",
      "trigger": {"count": 1}
    }
  }]
}
JSON

if [ "$DRY_RUN" = "1" ]; then
  echo "DRY-RUN: policy JSON for \"$POLICY_DEEP\":"; cat "$TMP/deep.json"
else
  existing="$($GCLOUD_MON policies list --project "$PROJECT" \
    --filter="displayName=\"$POLICY_DEEP\"" --format='value(name)')"
  if [ -n "$existing" ]; then
    echo "policy \"$POLICY_DEEP\" exists: skipped"
    echo "done."
    exit 0
  fi
fi
run $GCLOUD_MON policies create --project "$PROJECT" --policy-from-file "$TMP/deep.json"

echo "done. Only site down (/health) and deep health failing send email; everything else is in /admin, Health and scripts/monitoring/pull_report.sh."
