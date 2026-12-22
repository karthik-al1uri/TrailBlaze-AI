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
4. **USFS routes** returned 502 while the USFS service was down. [Resolved upstream: on 2026-12-22 about 21:20 UTC `/api/geometry?ids=usfs:n-mother-lode-trail` returned 200 with coordinates.] USFS ids were still the fallback `usfs:n-<slug>` form. [Resolved in 2.6: USFS re-run, OSM backfill and index rebuild done; 11 OSM trails still have no coordinates.]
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
15. **The AI warm-up only runs while a request holds CPU** (request-based billing). [Addressed in 2.6 with `/api/warmup`; first-chat numbers 8.3 s (meets the < 12 s target; the page-load /api/warmup finished the warm-up in 8.6 s while the user was typing) / 24.8 s (misses the target: about 5.5 s container start + 11.2 s warm-up + 9 s chat on one cold instance; only min-instances > 0 or faster imports would fix this).] Stage 2.5 finding: after a cold start `/health` and the trail list answered in about 7 s, but the AI stayed "loading" until the first chat, which then took about 20 s.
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

## Stage 2.6: wrap-up (2026-12-22)

Branch `wrapup/stage-2.6` from `main` `b731e87` (Stage 2.5 merged via PR #2, CI green), 4 commits. Cloud Run revision `trailblaze-api-00004-tl6` (22:36:33 UTC), image `trailblaze-api:80fdcc5` (Cloud Build 1 min 35 s), Vercel production deployment `trailblaze-mk0fea0wt...` (build 32 s) aliased to https://trailblaze-ai-theta.vercel.app.

### Results

| Measure | Before | After (2.6) |
|---|---|---|
| Backend tests (CI mode) | 87 | 96 passed |
| ai + data_engineering tests (CI mode) | 126 | 127 passed, 3 live deselected |
| Frontend | lint 0 errors / 22 warnings, build ok | same |
| `trail_locations` | 5,222 (own_paths 1,432, name_centroid 3,790) | 5,703 (99.8% of 5,714; own_paths 5,678, name_centroid 25) |
| `trail_geometry` | 1,432 | 5,678 (cotrex 1,272, NPS 160, USFS 3,242, OSM 1,004) |
| OSM trails with coordinates | no stored routes, 491 without coordinates (stage-1.md) | 1,029 of 1,040 (1,004 stored routes) |
| USFS ids | `usfs:n-<slug>` | trail-number ids (1,467 plain `usfs:<NO>`, 1,775 with a suffix or slug such as `usfs:0298.A`, `usfs:1-cascade-creek`) |
| Reviews with `trail_id` | 94 (190 without) | 94 (190 without, unchanged) |
| Conditions with `trail_id` | 20 (18 without) | 20 (18 without, unchanged) |
| Itinerary entries with `trail_id` | 3 | 3 |
| Dangling `trail_id`s | not checked | 0 |
| FAISS index | 5,714 vectors, `usfs:n-` ids | 5,714 vectors, 0 `usfs:n-` ids (rebuilt once) |
| Local DB size | | 98.5 MB data (92.3 MB `trail_geometry`), 47.6 MB storage |
| Warm-up timing | n/a | locally: imports 0.43 s, total 0.49 s. Cloud Run (request in flight): imports 3.9–9.9 s, embeddings 0.3–0.5 s, FAISS 0.9–1.6 s, total 5.8–11.2 s |

### Steps and commits

| Step | What was done | Commit / check |
|---|---|---|
| S1 Test DB isolation | Backend tests had written 131 sessions, 250 chat rows and 3 itineraries into the dev DB `trailblaze`, because the root `.env` sets `TEST_MONGO_DB_NAME=trailblaze`. `backend/conftest.py` now defaults to `trailblaze_test` (auto-seeded from the CI seed when empty) and refuses a test DB name not ending in `_test` or `_ci` unless `TRAILBLAZE_TESTS_ALLOW_DEV_DB=1`. The junk in the dev DB was left (not synced to Atlas; cleaning it was not pre-approved) | `f092c41` |
| S2 `/api/warmup` | `GET /api/warmup` awaits `ai_service.ensure_ai_ready(timeout=25)` and returns `{state, ready, waited_ms[, error]}` with `Cache-Control: no-store`. No LLM call, no DB access, not rate limited. The frontend calls it once on page load (cached promise, fire-and-forget, 30 s client abort). The chat panel shows "Waking up the assistant..." only if a chat is sent while it is pending. Timing is logged at WARNING: `ai_warmup_timing imports=... embeddings=... faiss=... graph=... total=...` | `15013c2`, verifier SHIP |
| S3 USFS re-run and aliases | `add_trail_ids --sources usfs` fetched 6,579 USFS records in 15 pages (no retries). All 3,242 USFS trails changed id. Every changed id is kept in `legacy_trail_ids` (new non-unique index). Lookups by id (by-id, geometry, gpx, reviews, conditions, seasonal, search, photos) fall back to the alias; `/api/trails/by-id` reports `resolved_from`; the frontend rewrites old ids in favorites and deep links | `62be91a`, verifier SHIP |
| S4 OSM backfill and index rebuild | `--sources osm` succeeded on the first try (Overpass up). FAISS index rebuilt once. Backups: `backups/mongo-trailblaze-2026-12-22-pre-stage2.6-usfs.archive.gz`, `backups/ai-index-2026-12-22-pre-stage2.6/` | `80fdcc5`, verifier S2b FIX (one doc row), fixed by the manager, then SHIP |
| S5 Atlas re-sync, deploy, smoke | See below | cloud only |

GREYROCK: `usfs:n-greyrock` is now `usfs:946` (GREYROCK MEADOWS is `usfs:947`). Its coordinates now come from its own route (40.705983, -105.294865) and the route is stored. Its manager field says "Rio Grande NF" although the route is near Fort Collins (TODO: verify; likely a source-data manager issue).

### Atlas re-sync (2026-12-22)

Atlas was backed up first: `backups/atlas-trailblaze-2026-12-22-pre-stage2.6-resync.archive.gz` (12 collections). Atlas `reviews` and `conditions` matched local, so there was no visitor data to lose. Only the 7 reference collections were restored, with `--drop`. `sessions`, `chat_history`, `itineraries`, `rate_limits` and `trail_photos` were left untouched. The dump was 32 MB compressed.

The first restore failed with an Atlas connection-handshake timeout after 3,000 documents. Because of `--drop`, the collections were partly restored for about 2.5 min (22:33:07 to 22:35:41 UTC). The retry with `--numParallelCollections=1 --numInsertionWorkersPerCollection=1` restored 42,373 documents with 0 failures. Counts and indexes matched local (trails: `_id`, `trail_id` unique, `legacy_trail_ids`). The safer command is in [deployment.md](../deployment.md) section 5.

| Collection | Local | Atlas |
|---|---|---|
| trails | 5,714 | 5,714 |
| trail_locations | 5,703 | 5,703 |
| trail_geometry | 5,678 | 5,678 |
| trail_centroids | 22,956 | 22,956 |
| trailheads | 2,000 | 2,000 |
| reviews | 284 | 284 |
| conditions | 38 | 38 |

The seven counts sum to 42,373, equal to the restored document count.

### First chat after idle (target under 12 s)

Measured through Vercel, simulating the frontend (page load fires `/api/warmup`). Stage 2.5 baseline: 20.0 s for the first chat after a cold start.

| Scenario | First chat |
|---|---|
| A: chat 15 s after page load | 8.3 s (meets the < 12 s target; the page-load /api/warmup finished the warm-up in 8.6 s while the user was typing) |
| B: chat 2 s after page load | 24.8 s (misses the target: about 5.5 s container start + 11.2 s warm-up + 9 s chat on one cold instance; only min-instances > 0 or faster imports would fix this) |
| Cold start (first `/health` after scale to zero) | instance start to "Application startup complete" 2.4 s (A) and 6.3 s (B); the first request (/api/warmup) took 8.6 s (A) and 17.8 s (B) end to end |

### Live smoke test

Verifier SHIP 10/10 (revision 00004, 2026-12-22 about 23:30 UTC).

| Check | Result |
|---|---|
| `/health`, `/api/warmup` | cold: "starting", then `/api/warmup` 200 `ready: true` (waited 7.1 s), then healthy with 5,714 vectors; 12 rapid warm-up calls never 429; `Cache-Control: no-store` |
| USFS ids and aliases | `by-id/usfs:946` = GREYROCK; `by-id/usfs:n-greyrock` → `usfs:946` with `resolved_from`; geometry by new id, old id and `names=GREYROCK` all return the stored route; GPX valid; search finds `usfs:946`; unknown id 404 |
| COTREX / OSM | Mesa Trail 11 paths; OSM `osm:6145533` (Storm Pass Trail) has coordinates and a 23-point route |
| Chats via Vercel (live pipeline, quality check passed) | Leadville 6.5 s: MOTHER LODE TRAIL `usfs:176.2A` (11.7 mi), MT LINCOLN `usfs:1522`, MT DEMOCRAT `usfs:1521` (all resolve); Boulder 14.2 s: Wonderland Lake Trail first; Estes Park weather 8.0 s with `weather_context` |
| Frontend | `/` issues exactly one `/api/warmup` (browser and Cloud Run logs agree), no JS errors; `/?trail=usfs:n-greyrock` is rewritten to `usfs:946` and renders GREYROCK |
| Gzip / rate limit | `/featured` 202,556 B gzip (2,880,040 B identity, 5,611 trails); 31st `/similar` call from one IP → 429 |
| Config | revision 00004-tl6, image `80fdcc5`, min 0, max 2, request-based CPU, env and CORS unchanged |
| Logs since 22:36 UTC | no 5xx, no tracebacks |

Warm-up timings on Cloud Run (`ai_warmup_timing`): 5.8 s, 11.2 s and 7.5 s when a request was in flight. One line right after the deploy (22:39) shows 197.8 s: the deploy-time instance warmed up with no request in flight, so it had almost no CPU. No user was waiting, and a request would have given it CPU.

Notes from the smoke test (not blocking): the Leadville answer text shows "Distance: 0.1 miles" and "Elevation Gain: None ft" for Mother Lode Trail (USFS length/elevation data quality); `/api/trails?source=` is ignored by the list route; NPS ids are still `nps:n-<slug>` (NPS has no trail-level id); the frontend has no favicon.

### Open issues after Stage 2.6

Resolved in 2.6: USFS ids and routes (stage-1 open issue 2), OSM backfill (stage-1 open issue 1, except 11 OSM trails without coordinates), first chat after idle partly resolved: 8.3 s when the chat comes 15 s after page load (meets the < 12 s target), 24.8 s when it comes 2 s after a cold page load (misses it).

Still open:

1. Spend cap `trailblaze-run-cap` not confirmed (item 1 above).
2. Old Vercel project and AWS resources untouched (items 6 and 7 above). Atlas network list not inspected (item 9).
3. `TrailDetail` fires `/api/trails/narrate` twice per open (item 11).
4. Per-IP limits are best-effort for direct callers; per-minute limits are per instance; a failed AI init is sticky (items 12 to 14).
5. **Owner action: the root `.env` still has `TEST_MONGO_DB_NAME=trailblaze`.** Change it to `trailblaze_test` or delete the line. Until then a plain `pytest backend/tests` stops with a clear message.
6. GREYROCK manager field says "Rio Grande NF" (TODO: verify; likely source data).
7. 190 reviews and 18 conditions have no `trail_id` (the name matches no trail; pre-existing).
8. The dev DB still holds test junk (131 sessions, 250 chat rows, 3 itineraries). It was not synced to Atlas.
9. `/tmp/resync` (32 MB dump) is left inside the local mongo container because removal was blocked by a safety check. Owner can run `docker exec trailblaze-mongo-1 rm -r /tmp/resync`.
10. 11 OSM trails still have no coordinates.
