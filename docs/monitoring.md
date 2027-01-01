# Monitoring and alerts runbook

What tells the owner that something is wrong, and what to do about it. Set up by
`scripts/monitoring/` (see its README for the exact filters and commands).

## What is watched

Email goes to the owner for exactly two things: the site is down, or deep health is failing.
Everything else is read in `/admin`, Health (counts per hour) or with `scripts/monitoring/pull_report.sh`.

| Signal | Where it comes from | Emails the owner |
|---|---|---|
| Site or API down | Uptime check on `/health` (existing) and its alert | Yes |
| Deep health failing (database, index, search, model settings) | Uptime check on `/api/health/deep` every 5 min from 3 regions; policy `TrailBlaze: deep health failing` fires when 2 or more regions fail | Yes |
| Broken flow on the live site | GitHub Actions `prod-smoke` (every 6 hours) | Yes, GitHub's failed-run email |
| 5xx responses | `/admin`, Health (`http_5xx` per hour) and `pull_report.sh` | No |
| AI failures (chat answered 503) | `/admin`, Health (`ai_failures` per hour) and `pull_report.sh` | No |
| Someone used "Report a problem" | `/admin`, Feedback and Health; `pull_report.sh` (ids only) | No |
| Backend exceptions | Error Reporting in the console (email notifications stay off); `pull_report.sh` | No |
| Frontend errors | `/admin`, Errors and Health; `pull_report.sh` (fingerprints) | No |

The 5xx, AI-failure and user-report alert policies and their log-based metrics were removed
(owner decision, January 2027). `teardown_alerts.sh` deletes them if an older setup created them.

Logs are one JSON object per line (`severity`, `message`, and for requests `request_id`, `method`,
`route`, `status`, `latency_ms`, `build_id`, `uid_hash`). They never contain emails, names, tokens,
prompts, query strings or request bodies. `uid_hash` is a salted sha256 prefix of the Firebase uid
(salt: env `LOG_UID_SALT`). `build_id` is env `BUILD_ID`, else the Cloud Run revision, else the app
version.

Not stored in MongoDB (so "not recorded" in the admin Health section): quota outcomes and AI latency.
They are in the request log: 429 means a quota or rate limit, and `latency_ms` on `/api/chat` gives
latency. Assistant unavailable (503 on the chat routes) is counted per hour as `ai_failures`.

## Where problems show up

### Admin Health (`/admin`, Health)
Counts per hour for the last 24 hours: app (frontend) errors, server errors (5xx), AI failures, user
reports, AI calls and thumbs. 5xx and AI failures are counted by the request middleware
(`backend/app/logging_setup.py`) in the `health_hourly` collection: one document per UTC hour with
`http_5xx` and `ai_failures` (chat routes answered 503). It is written only when a response is 5xx (one
cheap upsert, fire and forget with a 1 s timeout; a failure writes one WARNING log and never affects the
request). It stores counts only, nothing personal, and is deleted after 30 days (TTL index).

First checks when 5xx or AI failures rise:
1. `/api/health/deep`: which check fails (database, index, search, model_config)?
2. Error Reporting: is there a new group? Open it, read the stack trace.
3. Logs Explorer: `jsonPayload.event="request" AND jsonPayload.status>=500`, note `route` and `build_id`.
   If all errors began with a new `build_id`, roll back (below).
4. AI failures: `/health` (`index.loaded`, `graph`, `index.state`), the "LangGraph pipeline error" entry
   next to the 503, OpenAI status and spend. A cold start can cause a few 503s; repeated ones after a
   deploy mean roll back.

### pull_report.sh (local report, read only)
`scripts/monitoring/pull_report.sh [--hours N]` reads Cloud Logging (and uptime samples from Cloud
Monitoring if the installed gcloud can) for the last 24 hours and appends a block to `report.log` in the
repo root (git-ignored), in the report.log format `time MT | source | what failed | likely cause | fix or
status | commit`, status `OPEN (auto)`, times in America/Denver. One line per group: 5xx by route
template and status, AI failures, unhandled exceptions by first line, user reports (ids only), client
errors by fingerprint, uptime check failures for `/health` and `/api/health/deep`. It prints
"no problems" when empty. It never prints tokens, emails, uids or message bodies. `DRY_RUN=1` prints the
gcloud commands and writes nothing. Edit the status by hand when something is fixed.

### Deep health (`GET /api/health/deep`)
200 when the database answers a query, the FAISS index is loaded with the expected vector count
(`EXPECTED_INDEX_VECTORS`, else the index's own document count), a sample search returns trails, and
the model settings are present (names only). The sample search reuses a vector stored in the index, so
it makes no paid embedding call. 503 lists which check failed. The smoke test calls it.

### Production smoke test failed (GitHub email)
Actions, "Production smoke": open the run, download the `prod-smoke-report` artifact (trace and
screenshot). It checks: home loads, search "Mesa" gives results, a trail opens, signed-out Ask AI shows
the sign-in prompt, `/privacy` loads, `/api/health` (same handler as `/health`) and
`/api/health/deep` return 200. If only the health calls fail, start with the backend; if only pages
fail, start with Vercel.

### Client errors
Reports are grouped by fingerprint (hash of message + first stack frame): a repeat increments `count`
and `last_seen` on one `client_errors` document instead of adding a row. `/admin`, Errors lists them
(newest first); the MongoDB document also holds `count`, `first_seen`, `build_id`, `tab`, `trail_id`,
`browser` and the last 10 actions (`breadcrumbs`: `tab:`, `trail:`, `search`, `api:<path> <status>`).
`/admin`, Health shows counts per hour. Reports are rate-limited (10 per page load, 20 per minute and
200 per day per visitor) and deleted 30 days after their last occurrence.

## Rollback

Frontend (Vercel): Vercel dashboard, project, Deployments, open the previous good production
deployment, "Promote to Production" (or "Instant Rollback"). No rebuild.

Backend (Cloud Run): list revisions, then send all traffic to the previous one:

```bash
gcloud run revisions list --service trailblaze-api --region us-central1
gcloud run services update-traffic trailblaze-api --to-revisions=PREV=100 --region us-central1
```

Replace `PREV` with the revision name. To go forward again use `--to-latest`. Check `/health` and
`/api/health/deep` afterwards, and that `build_id` in `/admin`, Health matches the revision.

## Reading Error Reporting

Console, Error Reporting. Each row is a group of the same exception (same stack trace), with a count,
first and last seen, affected versions (our `build_id`) and a sample with the full traceback. Click a
group for the samples; "Link to issue" or "Mute" controls it. A new group is what emails you; a group
that reappears after being resolved reopens. Request id: a sample's log entry carries `request_id`,
which is also the `X-Request-Id` response header, so a user's failing call can be found in Logs Explorer with
`jsonPayload.request_id="<id>"`.

## Fire drill (after each deploy of this stage, or when in doubt)

All test data is clearly marked; delete the rows afterwards.
1. Backend exception: as admin, `POST /api/admin/health/test-error` (for example with a fresh
   Firebase ID token: `curl -X POST -H "Authorization: Bearer $TOKEN" https://<api>/api/admin/health/test-error`).
   Expect a 500 with `reason: server_error`, a new Error Reporting group "FIRE DRILL test exception",
   one more `http_5xx` in `/admin`, Health for the current hour, and a line in `pull_report.sh` output
   ("unhandled exception: RuntimeError: FIRE DRILL ..."). No email (Error Reporting email is off).
2. Frontend error: `/admin`, Health, "Send test frontend error". Expect a row in Errors with
   "FIRE DRILL test frontend error", a count in Health and a `client error <fingerprint>` line in
   `pull_report.sh`.
3. User report: Me, Report a problem, message "FIRE DRILL test report". Expect it in `/admin`, Feedback,
   in the Health user reports count, and as `user report created (ids: ...)` in `pull_report.sh`.
4. Email path: email is only for site down and deep health. Check that the uptime check
   `TrailBlaze: deep health` is green in Cloud Monitoring, Uptime checks, and that the policy
   `TrailBlaze: deep health failing` is enabled and lists the email channel. A full test is
   optional: pause nothing in production; instead temporarily set `EXPECTED_INDEX_VECTORS` to a wrong
   number on a test revision with no traffic, or trust the policy JSON (TODO: verify by a real failure).
5. Delete the test rows: in MongoDB `feedback` (the FIRE DRILL message) and `client_errors` (message
   starting "FIRE DRILL"); mark the Error Reporting group resolved.

## Cost and changes

2 alert conditions in total: the existing `/health` one and `deep health failing` (about $0.20/month at
$0.10 each; TODO: verify Cloud Monitoring pricing for alert conditions and uptime checks). The new
uptime check runs every 5 minutes from 3 regions (TODO: verify uptime check pricing). Error Reporting is
free, GitHub Actions minutes for the smoke test are within the free tier (about 120 runs a month of a
couple of minutes each; TODO: verify). Cap for this stage: $1/month. The earlier "$0.00" note on the
uptime alert is wrong since Cloud Monitoring began charging per condition: correct it wherever it is
repeated.
To remove everything: `scripts/monitoring/teardown_alerts.sh`.

## Known stale text (not edited here)

`backend/app/routes/admin.py` line 1 says admin is decided by `ADMIN_UIDS`; it is `ADMIN_EMAILS`
(verified email). That file is owned by another stage; fix the docstring there.
