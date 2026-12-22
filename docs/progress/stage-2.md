# Stage 2 progress: deploy (2026-12-22)

Branch `cleanup/dec-2026`. The app is live:

- Frontend (Vercel, project `trailblaze-ai`, team `karthiks-projects-01d89a9d`): https://trailblaze-ai-theta.vercel.app
- Backend (Cloud Run `trailblaze-api`, `trailblaze-ai-518501` / `us-central1`): https://trailblaze-api-901026873073.us-central1.run.app
- Database: Atlas M0, database `trailblaze` (restored from the local dev DB)

Work followed the CLAUDE.md loop (implementer → verifier → manager review → commit). The manager ran the cloud steps directly, each with a read-back check. Full commands and measurements are in [docs/deployment.md](../deployment.md).

## Results

| Measure | Value |
|---|---|
| Image | `trailblaze-api:ce86b3a`, 186,153,380 bytes in Artifact Registry (about 178 MiB compressed; 771 MB on disk locally) |
| Cloud Run | 1 vCPU, 1Gi, concurrency 20, timeout 60 s, min 0, max 2 (revision and service), request-based billing, unauthenticated |
| Memory use | 0.06–0.29 of 1Gi (peak about 290 MB) |
| Cold start (end to end, first request after scale to zero) | 24.3 s to the first `/health` 200 after scale to zero (measured 2026-12-22 19:32 UTC): about 21.6 s from "Starting new instance" to uvicorn's "Started server process" (container start, image load, Python imports), then 2.4 s of app startup (index, MongoDB, graph). Requests right after: 0.14–0.20 s |
| Warm latency (backend direct, median of 5) | `/health` 0.14 s, `/api/trails?page_size=20` 0.17 s; via Vercel about 0.25 s |
| Chat latency | 7.4–8.6 s (OpenAI bound) |
| Atlas | 37,646 documents restored, 0 failed; all 11 collection counts match local; dump 3.7 MB gzip / 12.8 MB data (limit for this stage: 400 MB) |
| Estimated monthly cost | $0 within free tiers at hobby traffic (Cloud Build source bucket about $0.0005/month; OpenAI billed separately). Table in deployment.md |

## Steps and commits

| Step | What was done | Commit / check |
|---|---|---|
| S2-1 Pin dependencies | `requirements-deploy.txt` pinned `==` to the tested `.venv` (15 packages). `python-dateutil` dropped: not in `.venv`, not imported. Image rebuilt, `pip check` clean, tests re-run | `ce86b3a`, verifier SHIP 7/7 |
| S2-2 Clean dev DB | Local `trailblaze`: deleted 403 `sessions`, 638 `chat_history`, 42 `itineraries` (all test traffic: users `test_user`/`e2e_tester`/`anonymous`, repeated test queries, all itineraries "Test Weekend Hike"). Backups: `backups/mongo-trailblaze-2026-12-22-pre-stage2-{sessions,chat_history,itineraries}.archive.gz` | data only |
| S2-3 Secrets | `OPENAI_API_KEY`, `NPS_API_KEY`, `ORS_API_KEY`, `MONGO_URI` (from `ATLAS_MONGO_URI`) piped from `.env` straight into `gcloud secrets create --data-file=-`; values never printed (checked by byte count only) | read-back: 4 secrets, non-empty |
| S2-4 Atlas | `mongodump`/`mongorestore` inside the local mongo container; URI from Secret Manager over stdin into a `--config` process substitution (never on a command line) | counts match (table below) |
| S2-5 Cloud Run | Artifact Registry repo `trailblaze`; runtime SA `trailblaze-run` with `secretAccessor` on the 4 secrets only; Cloud Build (2 min 16 s); deploy; service-level `--max 2` (a new service got max 3) | `/health` 200, 5,714 vectors |
| S2-6 Vercel + CORS | New project via CLI; `NEXT_PUBLIC_API_BASE_URL` = Cloud Run URL (production); `vercel.json` `{"framework":"nextjs"}` after the first deploy failed ("No Output Directory named public"); `CORS_ORIGINS` = the two production aliases | `5648a0e` (vercel.json, .gitignore) |
| S2-7 Live smoke | Verifier, read-only | SHIP (table below) |
| S2-8 Push, PR, CI, merge | PR #1 https://github.com/karthik-al1uri/TrailBlaze-AI/pull/1 | CI green on GitHub (first run): push run 51145083347 and PR run 51145094270, python + frontend jobs. Merged with a merge commit after the final CI run (hash in context-summary.md and `git log main`) |

## Verifier tables

**S2-1 pin dependencies (SHIP 7/7).** Pins equal `.venv` `pip freeze`; clean install of `requirements-dev.txt` in a fresh venv, `pip check` clean; image builds (771 MB / 175 MB), image `pip freeze` equals pins; without a key `/health` is 503 with only the expected "missing OPENAI_API_KEY" log line, `/api/trails` 200; offline tests 126 + 58 passed; dev DB unchanged.

**S2-4 Atlas counts (manager check, then re-run with the documented command).**

| Collection | Local | Atlas |
|---|---|---|
| trails | 5,714 | 5,714 |
| trail_locations | 5,222 | 5,222 |
| trail_geometry | 1,432 | 1,432 |
| trail_centroids | 22,956 | 22,956 |
| trailheads | 2,000 | 2,000 |
| reviews | 284 | 284 |
| conditions | 38 | 38 |
| trail_photos, itineraries, sessions, chat_history | 0 | 0 |

**S2-7 live smoke test (SHIP).**

| Check | Result |
|---|---|
| Backend `/health` | 200 in 0.16 s: healthy, mongo ok, 5,714 vectors, graph true |
| Trail list through Vercel rewrite | 200 in 0.23 s |
| COTREX Mesa Trail `cotrex:28996873` by id / geometry | 200 / 200 (11 paths, 204 points) |
| USFS Mother Lode `usfs:n-mother-lode-trail` by id | 200 |
| USFS route | 502 "Route service unavailable" (upstream USFS returns 500; graceful) |
| Chat "easy hikes near Boulder with views" | 200 in 8.6 s, Wonderland Lake Trail, then Boulder Valley Ranch; live pipeline, quality check passed |
| Chat "trails near Leadville" | 200 in 7.8 s, Mother Lode Trail (11.7 mi), then Glacier Creek/Skinner Hut |
| Weather chat (Estes Park) | 200 in 7.4 s, `weather_context` populated; `/api/weather` 200 in 0.35 s |
| Frontend `/` in headless Chrome | renders, no page or console errors |
| Logs | no tracebacks; only 5xx is the USFS 502 |
| Config | ingress all, `allUsers` invoker, max 2, cpu-throttling true, no min, secrets via Secret Manager, CORS set |
| CORS | allowed origin gets ACAO; other origins do not (preflight 400) |

## Open issues

Status after Stage 2.5 in brackets.

1. **Spend cap `trailblaze-run-cap` not confirmed.** The project has no alert policies or quota preferences. Reading budgets needs the Billing Budget API, which is not enabled, and enabling it was not pre-approved. TODO: verify in Console > Billing > Budgets & alerts. [Still open]
2. **Cold start 24.3 s.** The first request after scale to zero waited about 21.6 s before the Python process was up (imports of langchain/faiss/numpy/openai) plus 2.4 s app startup. [Improved in 2.5: lazy AI stack, 7.2 s (measured 2026-12-22 21:16 UTC, revision 00003), see below. `--min-instances 1` remains an owner decision.]
3. **No response compression.** `/api/trails/featured` left Cloud Run as 2.67 MB. [Resolved in 2.5: GZipMiddleware, 198,019 B.]
4. **USFS routes** returned 502 while the USFS service was down. [Resolved upstream: on 2026-12-22 about 21:20 UTC `/api/geometry?ids=usfs:n-mother-lode-trail` returned 200 with coordinates.] USFS ids are still the fallback `usfs:n-<slug>` form, and the USFS re-run of `add_trail_ids` plus an index rebuild (stage-1.md) is now possible. OSM backfill is still open.
5. **Artifact Registry images accumulate.** [Resolved in 2.5: cleanup policy keeps the 2 most recent images.]
6. **The new Vercel project is not connected to GitHub.** Deploys are by CLI (`vercel deploy --prod` from `frontend/nextjs-app`). Connecting the repo (root directory `frontend/nextjs-app`) would deploy on push to `main`; owner choice. Note: the **old** Vercel project (another Vercel team, behind https://trail-blaze-ai.vercel.app) *is* connected to this repo. It built a preview for PR #1 and will likely build production when `main` changes. That project was not touched. [Still open]
7. **Old resources untouched:** the AWS ECS resources and `AWS_*` GitHub secrets, and the old Vercel project behind https://trail-blaze-ai.vercel.app (not in this team). Shutting them down is a manual owner step. [Still open]
8. **No rate limiting or auth** on the public API. [Rate limiting resolved in 2.5 (per-IP and global daily cap); there is still no auth.]
9. **Atlas network access list** not inspected (Cloud Run and this machine could both connect). TODO: verify it uses a dedicated `readWrite`-on-`trailblaze` user; if the list is `0.0.0.0/0`, the password is the only protection. [Still open]
10. Cloud Build created `gs://trailblaze-ai-518501_cloudbuild` (US multi-region, 21 MB). It is outside the free tier at about $0.0005/month. [Still open]

New in 2.5:

11. **TrailDetail fires `/api/trails/narrate` twice per trail open** (effect deps `[tref, weather]`). Wasteful: it uses the automatic-call bucket and OpenAI credit.
12. **Per-IP limits are best-effort for direct callers.** Vercel overwrites the client IP headers, but anyone calling the Cloud Run URL directly can forge them. The global cap is the hard bound. A Vercel-set secret header (documented Vercel pattern) would fix it; it needs a new secret.
13. **A failed AI init is sticky.** It stays failed (`/health` 503) until the instance restarts; scale to zero bounds this.
14. **Per-minute limits are per instance** (in memory, max 2 instances), so best-effort.
15. **The AI warm-up only runs while a request holds CPU** (request-based billing). After a cold start `/health` and the trail list answer in about 7 s, but the AI stays "loading" until the first chat, which then takes about 20 s instead of 8 s. Follow-up (needs a redeploy): a no-LLM `/api/warmup` route that awaits `ensure_ai_ready()`, called by the frontend when the page or chat panel opens.
16. **CPU-heavy first chat can add a second instance.** After the 20 s first chat, autoscaling started a second instance (21:17:23 UTC) and the next request landed there cold. Bounded by max 2 (TODO: verify the autoscaling reason).

## Not pre-approved, not done

No min-instances > 0, no paid tiers, no cloud deletions, no AWS changes, no Billing Budget API, no Mapbox token, no Vercel git connection.

## Stage 2.5: hardening (2026-12-22)

Branch `hardening/stage-2.5` (3 commits, local, not pushed). Same loop as Stage 2. Cloud Run was redeployed once (revision `trailblaze-api-00003-mkt`, image `trailblaze-api:dbd469a`, Cloud Build 1 min 16 s, 20:58 UTC) and Vercel once (production, build 28 s, alias https://trailblaze-ai-theta.vercel.app). New env vars on Cloud Run: `LLM_DAILY_CAP=1000`, `RATE_LIMIT_PER_MINUTE=10`, `RATE_LIMIT_PER_DAY=100`, `RATE_LIMIT_AUTO_PER_MINUTE=30`, `RATE_LIMIT_AUTO_PER_DAY=300`. Other settings unchanged (min 0, max 2 at service and revision, request-based CPU, 1Gi).

### Results

| Measure | Before (Stage 2) | After (2.5) |
|---|---|---|
| `/api/trails/featured` from Cloud Run | 2,671,716 B | 198,019 B gzip (local and live, Cloud Run direct); `/health` (125 B) not compressed |
| Uncached `/featured` calls per free GiB of egress | about 400 calls | about 5,400 calls (TODO: verify free-tier figure) |
| Cold start on Cloud Run | 24.3 s (21.6 s to "Started server process" + 2.4 s app) and 21.5 s (18.2 s + 2.9 s), image `ce86b3a` | 7.2 s (measured 2026-12-22 21:16 UTC, revision 00003) (5.9 s from "Starting new instance" to "Started server process", then 0.8 s app startup; the trail list answered 0.32 s later) |
| First chat after a cold start | n/a | 20.0 s for the first chat after the cold start: about 12 s finishing the AI warm-up (CPU is only allocated during requests) plus a normal ~8 s chat; live pipeline, no warm-up warnings in the logs |
| Local import of `backend.app.main` | 0.73 s | 0.26 s |
| Local first 200 on `/health` and `/api/trails` | 0.75 s | 0.38 s |
| `docker run` to first 200 | 1.1–1.3 s | 0.67 s |
| Rate limiting | none | per-IP buckets plus global daily cap (below) |
| Backend tests | 58 | 87 (60 after gzip, 78 after rate limits, 87 after warm-up) |
| Offline tests, CI mode (`-m "not live"`; 3 live tests deselected) | ai + data_engineering 126, backend 58 | ai + data_engineering 126, backend 87 |
| Frontend | build ok | lint 0 errors / 22 warnings, build ok |
| Warm latency (median of 5) | `/health` 0.14 s, `/api/trails?page_size=20` 0.17 s, via Vercel 0.25 s | `/health` 0.15 s, `/api/trails?page_size=20` 0.21 s, via Vercel 0.27 s (unchanged) |

### Steps and commits

| Step | What was done | Commit / check |
|---|---|---|
| T1 gzip | `GZipMiddleware(minimum_size=1000)`, wraps CORS. 2 new tests | `2e459bb`, verifier SHIP 5/5 |
| T2 rate limits | `backend/app/services/rate_limit.py`. Two per-IP buckets: "assistant" (`POST /api/chat`, `POST /api/itineraries/generate`) 10/min and 100/day; "auto" (`POST /api/trails/narrate`, `GET /api/trails/similar/{ref}`, fired automatically when a trail opens) 30/min and 300/day. Global daily cap `LLM_DAILY_CAP` (default 1000) over both groups. 429 with a friendly message in the chat panel, itinerary builder and trail narrative. 18 tests | `a8db847`, verifier SHIP after 1 FIX round (separate buckets for the automatic trail-open calls; WARNING log on rejection) |
| T3 lazy AI stack | Importing `backend.app.main` no longer loads langchain, langgraph, openai, faiss or numpy. Lifespan connects MongoDB, then starts AI init as a background task (not awaited). Chat and similar wait up to 45 s for the warm-up instead of using the mock. Dockerfile precompiles bytecode. 9 tests | `dbd469a`, verifier SHIP |
| T4 Artifact Registry policy | Cleanup policy on repo `trailblaze`, applied (not a dry run) | cloud only; read back |
| T5 redeploy and live smoke | Cloud Build, Cloud Run revision 00003 with the new env vars, Vercel production deploy, live smoke | Verifier SHIP 10/10 (table below) |

### Rate limits

| Group | Routes | Per minute | Per day |
|---|---|---|---|
| assistant | `POST /api/chat`, `POST /api/itineraries/generate` | 10 | 100 |
| auto | `POST /api/trails/narrate`, `GET /api/trails/similar/{ref}` | 30 | 300 |
| global | both groups together | | 1000 (`LLM_DAILY_CAP`) |

- Minute windows are in memory per instance (best-effort; max 2 instances). Daily counts are in MongoDB, collection `rate_limits`, one document per UTC day (`_id` `llm:YYYY-MM-DD`, `total`, `ips.<group>.<sha256(ip)[:16]>`), atomic `$inc`, undone on rejection, no index. The limiter fails open if MongoDB errors.
- Client IP: `x-vercel-forwarded-for`, then `x-real-ip`, then the first `x-forwarded-for`, then the socket. Vercel overwrites these for external rewrites (per Vercel docs; TODO: verify). Direct callers of the Cloud Run URL can forge them, so per-IP limits are best-effort and the global cap is the hard bound. Raw IPs are never stored or logged.
- 429 body: `{"detail": <friendly message>, "limit": "minute"|"day"|"global"}` plus `Retry-After`. Rejections are logged at WARNING.
- Settings: `RATE_LIMIT_ENABLED` (default true; only `false` disables), `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_PER_DAY`, `RATE_LIMIT_AUTO_PER_MINUTE`, `RATE_LIMIT_AUTO_PER_DAY`, `LLM_DAILY_CAP`.
- Frontend: other chat errors now say "Sorry, I couldn't reach TrailBlaze right now. Please try again in a moment." (the old "port 8000" text is gone).

### Lazy start and `/health`

`/health` returns 200 "healthy"; 200 "starting" with `index.state` "loading" while the AI loads; 503 "degraded" if MongoDB is down or the AI init failed (`index.error` is the exception type only).

On Cloud Run with request-based billing, CPU is only allocated while a request is handled, so the background warm-up only progresses during requests. Right after the deploy `/health` showed "starting" (state loading). The first chat after a cold start completes the warm-up (20.0 s for the first chat after the cold start: about 12 s finishing the AI warm-up (CPU is only allocated during requests) plus a normal ~8 s chat; live pipeline, no warm-up warnings in the logs). A failed init stays failed until the instance restarts.

### Artifact Registry cleanup policy

Repo `trailblaze`, applied with `--no-dry-run`:

```json
[{"name":"keep-2-most-recent","action":{"type":"Keep"},"mostRecentVersions":{"keepCount":2}},
 {"name":"delete-all-others","action":{"type":"Delete"},"condition":{"tagState":"any"}}]
```

```bash
gcloud artifacts repositories set-cleanup-policies trailblaze --location=us-central1 --policy=policy.json --no-dry-run
```

Keep overrides Delete, so the live image and one rollback image stay. Cleanup runs periodically (TODO: verify timing).

`~/tb-stage2/` was left as is (owner instruction).

### Stage 2.5 live smoke test (revision 00003, verifier SHIP 10/10)

| Check | Result |
|---|---|
| `/health` | Cold: 200 "starting" (index.state "loading"). After the first chats: "healthy", 5,714 vectors, graph true |
| Trail list via Vercel | 200 in 0.59 s |
| COTREX Mesa Trail / USFS Mother Lode by id | 200 / 200 |
| Routes | COTREX 11 paths; USFS geometry now returns 200 with coordinates (the USFS service is back up) |
| Chats via Vercel (live pipeline, quality check passed) | Boulder 6.3 s (Wonderland Lake Trail first), Leadville 6.9 s (Mother Lode Trail first), Estes Park weather 6.6 s with `weather_context` |
| Compression | backend and Vercel: 198,019 B gzip for `/api/trails/featured` (identity 2,671,716 B) |
| Rate limit | 31 quick `/similar` calls with `x-real-ip: 198.51.100.23` sent directly: 30 × 200, then 429 `limit: "minute"` with the friendly message and `Retry-After`. The same spoofed header via Vercel returned 200 (Vercel overrides it). Log line `rate_limited limit=minute group=auto key=bfeb… via=x-real-ip`; no raw IP in the logs. The verifier's own chats were not blocked |
| Frontend | deployed bundle has the new error text and the 429 handling; `/` loads in headless Chrome with no page errors |
| Config | revision 00003, image `dbd469a`, min 0, max 2 (service and revision), request-based CPU, 1Gi, rate-limit env vars, CORS unchanged; Artifact Registry policies present, images `dbd469a` and `ce86b3a` |
| Logs since 21:00 UTC | no errors, tracebacks, 5xx, init failures or warm-up timeouts |

Evidence for the cold-start fix: at 20:09 UTC, before the redeploy, a real browser request to `/api/trails/featured` returned 500 "The request was aborted after waiting too long for an available instance" while revision 00002 was cold-starting.

