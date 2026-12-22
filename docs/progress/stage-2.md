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

1. **Spend cap `trailblaze-run-cap` not confirmed.** The project has no alert policies or quota preferences. Reading budgets needs the Billing Budget API, which is not enabled, and enabling it was not pre-approved. TODO: verify in Console > Billing > Budgets & alerts.
2. **Cold start 24.3 s.** The first request after scale to zero waits about 21.6 s before the Python process is up (container start, image load, imports of langchain/faiss/numpy/openai) plus 2.4 s app startup. A user's first page load after idle shows an empty map for that long. Options: lazy-import the AI stack, a smaller image, or `--min-instances 1` (costs money; owner decision). Not addressed this stage.
3. **No response compression.** `/api/trails/featured` leaves Cloud Run as 2.67 MB uncompressed (Vercel re-compresses it to 203 KB for browsers). That uses about 400 calls of the 1 GiB/month free egress (TODO: verify free-tier figure). Fix: FastAPI `GZipMiddleware` (small code change and redeploy).
4. **USFS routes** return 502 until the USFS service recovers (open since Stage 1). OSM backfill is still open too (see stage-1.md).
5. **Artifact Registry images accumulate** (about 0.18 GB each; free tier 0.5 GB). A cleanup policy (keep the last 2) deletes cloud resources, so it needs owner OK.
6. **The new Vercel project is not connected to GitHub.** Deploys are by CLI (`vercel deploy --prod` from `frontend/nextjs-app`). Connecting the repo (root directory `frontend/nextjs-app`) would deploy on push to `main`; owner choice. Note: the **old** Vercel project (another Vercel team, behind https://trail-blaze-ai.vercel.app) *is* connected to this repo. It built a preview for PR #1 and will likely build production when `main` changes. That project was not touched.
7. **Old resources untouched:** the AWS ECS resources and `AWS_*` GitHub secrets, and the old Vercel project behind https://trail-blaze-ai.vercel.app (not in this team). Shutting them down is a manual owner step.
8. **No rate limiting or auth** on the public API; every chat spends OpenAI credit. `max-instances 2` caps Cloud Run cost but not OpenAI spend.
9. **Atlas network access list** not inspected (Cloud Run and this machine could both connect). TODO: verify it uses a dedicated `readWrite`-on-`trailblaze` user; if the list is `0.0.0.0/0`, the password is the only protection.
10. Cloud Build created `gs://trailblaze-ai-518501_cloudbuild` (US multi-region, 21 MB). It is outside the free tier at about $0.0005/month.

## Not pre-approved, not done

No min-instances > 0, no paid tiers, no cloud deletions, no AWS changes, no Billing Budget API, no Artifact Registry cleanup policy, no Mapbox token, no Vercel git connection.
