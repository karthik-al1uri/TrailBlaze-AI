#!/usr/bin/env bash
# Removes what setup_alerts.sh created: the 3 alert policies and the 3 log-based metrics.
# It does not touch the uptime check, its alert, the notification channel or Error Reporting.
#
#   scripts/monitoring/teardown_alerts.sh            # delete (asks for confirmation)
#   DRY_RUN=1 scripts/monitoring/teardown_alerts.sh  # print only, no gcloud calls
#   YES=1 scripts/monitoring/teardown_alerts.sh      # skip the confirmation
#
# COST: deleting is free and stops the alert-condition charge (about $0.30/month, TODO: verify
# on the Cloud Monitoring pricing page; the owner's cap for Stage 4.8 is $1/month).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=common.sh
. "$HERE/common.sh"

if [ "$DRY_RUN" != "1" ] && [ "${YES:-0}" != "1" ]; then
  printf 'Delete 3 policies and 3 log-based metrics in %s? [y/N] ' "$PROJECT"
  read -r answer
  [ "$answer" = "y" ] || { echo "cancelled"; exit 0; }
fi

for name in "$POLICY_5XX" "$POLICY_AI" "$POLICY_REPORTS"; do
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

for metric in "$METRIC_5XX" "$METRIC_AI" "$METRIC_REPORTS"; do
  if [ "$DRY_RUN" != "1" ] && ! gcloud logging metrics describe "$metric" --project "$PROJECT" >/dev/null 2>&1; then
    echo "metric $metric not found: skipped"
    continue
  fi
  run gcloud logging metrics delete "$metric" --project "$PROJECT" --quiet
done
echo "done."
