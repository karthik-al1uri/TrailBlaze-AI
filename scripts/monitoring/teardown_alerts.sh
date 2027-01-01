#!/usr/bin/env bash
# Removes what setup_alerts.sh created (deep-health policy and uptime check) and, if an earlier
# setup created them, the retired 5xx / AI-failure / user-report policies and log-based metrics.
# Each is looked up by display name; missing ones are skipped. It never touches the existing
# /health uptime check and its alert, the notification channel or Error Reporting.
#
#   scripts/monitoring/teardown_alerts.sh            # delete (asks for confirmation)
#   DRY_RUN=1 scripts/monitoring/teardown_alerts.sh  # print only, no gcloud calls
#   YES=1 scripts/monitoring/teardown_alerts.sh      # skip the confirmation
#
# COST: deleting is free and stops the alert-condition charge (TODO: verify Cloud Monitoring
# pricing for alert conditions and uptime checks).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$HERE/common.sh"

if [ "$DRY_RUN" != "1" ] && [ "${YES:-0}" != "1" ]; then
  printf 'Delete the deep-health policy and uptime check, and any retired policies/metrics, in %s? [y/N] ' "$PROJECT"
  read -r answer
  [ "$answer" = "y" ] || { echo "cancelled"; exit 0; }
fi

for name in "$POLICY_DEEP" "$POLICY_5XX" "$POLICY_AI" "$POLICY_REPORTS"; do
  if [ "$DRY_RUN" = "1" ]; then
    run $GCLOUD_MON policies delete "<id of \"$name\">" --project "$PROJECT" --quiet
    continue
  fi
  id="$($GCLOUD_MON policies list --project "$PROJECT" \
    --filter="displayName=\"$name\"" --format='value(name)')"
  if [ -n "$id" ]; then
    run $GCLOUD_MON policies delete "$id" --project "$PROJECT" --quiet
  else
    echo "policy \"$name\" not found: skipped"
  fi
done

# The uptime check goes after the policy that watches it.
if [ "$DRY_RUN" = "1" ]; then
  run $GCLOUD_MON uptime delete "<id of \"$UPTIME_DEEP\">" --project "$PROJECT" --quiet
else
  id="$($GCLOUD_MON uptime list-configs --project "$PROJECT" \
    --filter="displayName=\"$UPTIME_DEEP\"" --format='value(name)' | head -n 1)"
  if [ -n "$id" ]; then
    run $GCLOUD_MON uptime delete "${id##*/}" --project "$PROJECT" --quiet
  else
    echo "uptime check \"$UPTIME_DEEP\" not found: skipped"
  fi
fi

for metric in "$METRIC_5XX" "$METRIC_AI" "$METRIC_REPORTS"; do
  if [ "$DRY_RUN" != "1" ] && ! gcloud logging metrics describe "$metric" --project "$PROJECT" >/dev/null 2>&1; then
    echo "metric $metric not found: skipped"
    continue
  fi
  run gcloud logging metrics delete "$metric" --project "$PROJECT" --quiet
done
echo "done."
