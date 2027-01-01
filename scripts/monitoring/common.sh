# Shared settings for setup_alerts.sh and teardown_alerts.sh (sourced, not run).
PROJECT="${PROJECT:-trailblaze-ai-518501}"
SERVICE="${SERVICE:-trailblaze-api}"
DRY_RUN="${DRY_RUN:-0}"   # 1 = print what would run; calls no gcloud at all

# Deep-health objects created by setup_alerts.sh (display names are the idempotency keys).
API_HOST="${API_HOST:-trailblaze-api-901026873073.us-central1.run.app}"
DEEP_PATH="/api/health/deep"
UPTIME_DEEP="TrailBlaze: deep health"
POLICY_DEEP="TrailBlaze: deep health failing"
# The existing /health uptime check and its alert are never created, changed or deleted here;
# they are only listed by display name containing this text (case-insensitive).
EXISTING_UPTIME_MATCH="${EXISTING_UPTIME_MATCH:-health}"

# REMOVED from setup (owner decision, Jan 2027: email only for site down and deep health).
# Kept here only so teardown can delete them if an earlier setup created them.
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
