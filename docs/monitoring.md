# Monitoring and alerts runbook

What tells the owner that something is wrong, and what to do about it. Set up by
`scripts/monitoring/` (see its README for the exact filters and commands).

## What is watched

| Signal | Where it comes from | Emails the owner |
|---|---|---|
| Site or API down | Uptime check on `/health` (existing) | Yes (existing alert) |
| Broken flow on the live site | GitHub Actions `prod-smoke` (every 6 hours) | Yes, GitHub's failed-run email |
| 5xx spike | log-based metric `http_5xx` | Yes |
| AI failure spike | log-based metric `ai_failures` | Yes |
| Someone used "Report a problem" | log-based metric `user_reports` | Yes |
| New backend exception | Error Reporting (groups stack traces) | Yes, once notifications are on (console step) |
| Frontend errors | `/admin`, Errors and Health | No (look at it; see "Client errors") |

Logs are one JSON object per line (`severity`, `message`, and for requests `request_id`, `method`,
`route`, `status`, `latency_ms`, `build_id`, `uid_hash`). They never contain emails, names, tokens,
prompts, query strings or request bodies. `uid_hash` is a salted sha256 prefix of the Firebase uid
(salt: env `LOG_UID_SALT`). `build_id` is env `BUILD_ID`, else the Cloud Run revision, else the app
version.

Not stored anywhere in MongoDB (so "not recorded" in the admin Health section): assistant-unavailable
and quota outcomes, and AI latency. They are in the request log: status 503 on `/api/chat` means
the assistant was unavailable, 429 means a quota or rate limit, and `latency_ms` on `/api/chat`
gives latency.

## The alerts

### TrailBlaze: 5xx spike (more than 5 in 5 minutes)
The API answered with a server error more than 5 times. First checks:
1. `/api/health/deep`: which check fails (database, index, search, model_config)?
2. Error Reporting: is there a new group? Open it, read the stack trace.
3. Logs Explorer: `jsonPayload.event="request" AND jsonPayload.status>=500`, note `route` and `build_id`.
   If all errors began with a new `build_id`, roll back (below).

### TrailBlaze: AI failure spike (more than 3 in 10 minutes)
The chat routes answered 503 (assistant unavailable): the index or graph failed to load, or the
pipeline raised. First checks:
1. `/health`: `index.loaded`, `graph`, `index.state` ("failed" shows the error class).
2. Logs Explorer: `jsonPayload.route="/api/chat" AND jsonPayload.status=503`, and the
   "LangGraph pipeline error" entry next to it (stack trace).
3. OpenAI status and spend; model env names via `/api/health/deep` (`model_config`).
A cold start can cause a few 503s; repeated ones after a deploy mean roll back.

### TrailBlaze: new user report (above 0 in 5 minutes)
Someone sent a message. Read it in `/admin`, Feedback (the log line only has the id and kind).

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
   and (with notifications on) an email. One drill request will not trip the 5xx alert (needs more than 5).
2. Frontend error: `/admin`, Health, "Send test frontend error". Expect a row in Errors with
   "FIRE DRILL test frontend error" and a count in Health.
3. User report: Me, Report a problem, message "FIRE DRILL test report". Expect the
   `TrailBlaze: new user report` email within about 5 minutes.
4. Confirm each email arrived. Then delete the test rows: in MongoDB `feedback` (the FIRE DRILL
   message) and `client_errors` (message starting "FIRE DRILL"); mark the Error Reporting group resolved.

## Cost and changes

3 alert conditions (about $0.30/month at $0.10 each; TODO: verify on the Cloud Monitoring pricing
page), Error Reporting and the uptime check are free, GitHub Actions minutes for the smoke test are
within the free tier (about 120 runs a month of a couple of minutes each; TODO: verify). Cap for this
stage: $1/month. The earlier "$0.00" note on the uptime alert is wrong since Cloud Monitoring began
charging per condition: correct it wherever it is repeated.
To remove everything: `scripts/monitoring/teardown_alerts.sh`.

## Known stale text (not edited here)

`backend/app/routes/admin.py` line 1 says admin is decided by `ADMIN_UIDS`; it is `ADMIN_EMAILS`
(verified email). That file is owned by another stage; fix the docstring there.
