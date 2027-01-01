# Monitoring as code

Scripts that create the Stage 4.8 log-based metrics and alert policies. The runbook (what each
alert means, rollback, fire drill) is in [docs/monitoring.md](../../docs/monitoring.md).

| Script | What it does |
|---|---|
| `setup_alerts.sh` | Creates the uptime check on `/api/health/deep` and the alert policy `TrailBlaze: deep health failing`. Idempotent: looks each up by display name and skips it if it exists. Prints (never changes) the existing `/health` uptime check and alert. |
| `teardown_alerts.sh` | Deletes the deep-health policy and check, and the retired 5xx / AI-failure / user-report policies and log-based metrics if an older setup created them (asks first; `YES=1` skips the question). |
| `pull_report.sh` (+ `pull_report.py`) | READ-ONLY. Appends a block for the last 24 h (`--hours N`) to `<repo root>/report.log` (`REPORT_LOG=path` to change). |
| `common.sh` | Names and settings shared by the scripts (sourced). |

Owner decision: email ONLY for site down (existing `/health` check and alert) and deep health
failing. 5xx, AI failures, user reports and client errors are in `/admin`, Health and in
`pull_report.sh`.

`DRY_RUN=1` prints every command and the policy JSON and calls no gcloud at all. Other settings:
`PROJECT` (default `trailblaze-ai-518501`), `SERVICE` (default `trailblaze-api`), `API_HOST`,
`EXISTING_UPTIME_MATCH` (display-name text used to find the existing `/health` objects, default
`health`), `GCLOUD_MON` (default `gcloud monitoring`; use `gcloud alpha monitoring` on an old gcloud;
TODO: verify which one the installed gcloud has, and the `uptime create` flags).

## What gets created

| Object | Settings |
|---|---|
| Uptime check `TrailBlaze: deep health` | HTTPS GET `https://trailblaze-api-901026873073.us-central1.run.app/api/health/deep`, expects 200, every 5 min, regions usa-oregon, usa-iowa, usa-virginia, timeout 10 s |
| Alert policy `TrailBlaze: deep health failing` | `check_passed` false in 2 or more regions (`REDUCE_COUNT_FALSE` > 1, 5 min alignment); emails the existing channel, looked up with type `email` (one is never created) |

## pull_report.sh

```bash
scripts/monitoring/pull_report.sh              # last 24 h, appends to report.log
scripts/monitoring/pull_report.sh --hours 6
DRY_RUN=1 scripts/monitoring/pull_report.sh    # print the gcloud commands only
```

Only `gcloud logging read` and Monitoring list reads run. Lines look like
`2027-01-01 ~14:00 MT | pull_report (last 24 h) | 3 x 503 on /api/chat | ... | OPEN (auto) | -`.
Emails, uids, tokens and message bodies are never printed (tested in
`backend/tests/test_monitoring_scripts.py`). Uptime failures need `gcloud monitoring time-series list`;
if the installed gcloud lacks it the report says "not queryable" (TODO: verify).

## Cost

2 alert conditions in total (the existing `/health` one and the deep-health one). WORKFLOW.md gives
$0.10 per condition per month, so about $0.20/month; TODO: verify Cloud Monitoring pricing for alert
conditions and uptime checks. The owner's cap for all of Stage 4.8 is $1/month. `teardown_alerts.sh`
stops all of it.

## Error Reporting emails (console step)

Backend exceptions are logged as Error Reporting events (see `unhandled_exception_handler`), so
Error Reporting groups them for free. Under the owner's email decision, Error Reporting email stays
OFF; this optional console step is only for if that changes (no gcloud command found, TODO: verify):

1. Console, Error Reporting (project `trailblaze-ai-518501`), the bell/"Configure Notifications".
2. Pick the existing email notification channel.
3. Enable "New error" (an error group seen for the first time) and, if wanted, "Reopened error".
4. Save.

## After deploying the backend

1. Set `BUILD_ID` (for example the short git SHA) and `LOG_UID_SALT` (a long random string, kept
   out of git) on the Cloud Run service: `gcloud run services update trailblaze-api --region us-central1 --update-env-vars BUILD_ID=<sha>,LOG_UID_SALT=<random>`.
   Optionally `EXPECTED_INDEX_VECTORS=<count>` for the deep health check.
2. Run `DRY_RUN=1 scripts/monitoring/setup_alerts.sh`, read it, then `scripts/monitoring/setup_alerts.sh`.
3. Run the fire drill in docs/monitoring.md.
