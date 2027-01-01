# Shared settings for setup_alerts.sh and teardown_alerts.sh (sourced, not run).
PROJECT="${PROJECT:-trailblaze-ai-518501}"
SERVICE="${SERVICE:-trailblaze-api}"
DRY_RUN="${DRY_RUN:-0}"   # 1 = print what would run; calls no gcloud at all

# Log-based metric names and alert policy display names (idempotency keys).
METRIC_5XX="http_5xx"
METRIC_AI="ai_failures"
METRIC_REPORTS="user_reports"
POLICY_5XX="TrailBlaze: 5xx spike"
POLICY_AI="TrailBlaze: AI failure spike"
POLICY_REPORTS="TrailBlaze: new user report"

# GA `gcloud monitoring ...`; set GCLOUD_MON="gcloud alpha monitoring" on an older gcloud.
# TODO: verify which is available on the Manager's gcloud version.
GCLOUD_MON="${GCLOUD_MON:-gcloud monitoring}"

run() {  # run a command, or just print it in dry-run mode
  if [ "$DRY_RUN" = "1" ]; then printf 'DRY-RUN: %s\n' "$*"; else "$@"; fi
}
