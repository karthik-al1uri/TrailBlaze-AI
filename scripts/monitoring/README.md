# Monitoring as code

Scripts that create the Stage 4.8 log-based metrics and alert policies. The runbook (what each
alert means, rollback, fire drill) is in [docs/monitoring.md](../../docs/monitoring.md).

| Script | What it does |
|---|---|
| `setup_alerts.sh` | Creates 3 log-based metrics and 3 email alert policies. Idempotent: looks each one up by name and skips it if it exists. |
| `teardown_alerts.sh` | Deletes exactly those 3 policies and 3 metrics (asks first; `YES=1` skips the question). |
| `common.sh` | Names and settings shared by both (sourced). |

`DRY_RUN=1` prints every command and the policy JSON and calls no gcloud at all. Other settings:
`PROJECT` (default `trailblaze-ai-518501`), `SERVICE` (default `trailblaze-api`), `GCLOUD_MON`
(default `gcloud monitoring`; use `gcloud alpha monitoring` on an old gcloud; TODO: verify which one the
installed gcloud has).

## What gets created

Log-based metrics (counters):

| Metric | Filter |
|---|---|
| `http_5xx` | `resource.type="cloud_run_revision" AND resource.labels.service_name="trailblaze-api" AND logName="projects/trailblaze-ai-518501/logs/run.googleapis.com%2Frequests" AND httpRequest.status>=500` |
| `ai_failures` | `resource.type="cloud_run_revision" AND resource.labels.service_name="trailblaze-api" AND jsonPayload.event="request" AND jsonPayload.route=("/api/chat" OR "/api/chat/stream") AND jsonPayload.status=503` |
| `user_reports` | `resource.type="cloud_run_revision" AND resource.labels.service_name="trailblaze-api" AND jsonPayload.event="user_report_created"` |

`ai_failures` is counted from the request log line the backend writes for every request
(`backend/app/logging_setup.py`), so `chat.py` needs no change: an assistant-unavailable answer is
already a 503 on the chat route.

Alert policies (all notify the existing email channel, looked up with type `email`; one is never created):

| Policy | Condition | Window |
|---|---|---|
| `TrailBlaze: 5xx spike` | `http_5xx` sum > 5 | 5 min |
| `TrailBlaze: AI failure spike` | `ai_failures` sum > 3 | 10 min |
| `TrailBlaze: new user report` | `user_reports` sum > 0 | 5 min |

The existing uptime check on `/health` and its alert are not touched. Not covered by policies here:
"deep health failing in 2+ regions" and "client error spike" (see docs/monitoring.md for the
optional ways to add them; the 6-hourly GitHub smoke test covers deep health).

## Cost

3 alert conditions. WORKFLOW.md gives $0.10 per condition per month, so about $0.30/month; the
Cloud Monitoring pricing page figure is TODO: verify. Log-based metric ingestion at this volume is
TODO: verify on the pricing page (expected cents or free). The owner's cap for all of Stage 4.8 is
$1/month. `teardown_alerts.sh` stops all of it.

## Error Reporting emails (console step)

Backend exceptions are logged as Error Reporting events (see `unhandled_exception_handler`), so
Error Reporting groups them for free. Email for new error groups is switched on in the console; I
found no gcloud command for Error Reporting notifications (TODO: verify):

1. Console, Error Reporting (project `trailblaze-ai-518501`), the bell/"Configure Notifications".
2. Pick the existing email notification channel.
3. Enable "New error" (an error group seen for the first time) and, if wanted, "Reopened error".
4. Save.

## After deploying the backend

1. Set `BUILD_ID` (for example the short git SHA) and `LOG_UID_SALT` (a long random string, kept
   out of git) on the Cloud Run service: `gcloud run services update trailblaze-api --region us-central1 --update-env-vars BUILD_ID=<sha>,LOG_UID_SALT=<random>`.
   Optionally `EXPECTED_INDEX_VECTORS=<count>` for the deep health check.
2. Run `DRY_RUN=1 scripts/monitoring/setup_alerts.sh`, read it, then `scripts/monitoring/setup_alerts.sh`.
3. Do the Error Reporting step above.
4. Run the fire drill in docs/monitoring.md.
