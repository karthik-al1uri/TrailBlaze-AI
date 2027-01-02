# TrailBlaze AI: Deployment

Target: backend on Google Cloud Run, database on MongoDB Atlas (M0), frontend on Vercel. The commands below were run for the deployment on 2026-12-22, with the deviations noted in each section. Items marked **TODO: verify** could not be confirmed.

**Which code is live.** Production is Cloud Run revision `trailblaze-api-00006-4dd`, serving `main` at `d8a1fb9` (Stage 3 and Stage 4: the 503 `assistant_unavailable` response, `POST /api/feedback` and `POST /api/client-errors`, accounts and admin routes). Revision 00004 (Stage 2.6) is history: where this file says "revision 00004" it describes the state before Stage 3 (TODO: verify each such note against the live service). The Stage 3.5 search-first Explore is frontend-only and is live only once its branch is merged and deployed. To see which revision is live now, run this instead of trusting this paragraph:

```bash
gcloud run services describe trailblaze-api --region us-central1 --project trailblaze-ai-518501 --format='value(status.latestReadyRevisionName,status.traffic)'
```

**State on 2026-12-22:** the app is live. Frontend: https://trailblaze-ai-theta.vercel.app (new Vercel project `trailblaze-ai`). Backend: https://trailblaze-api-901026873073.us-central1.run.app (Cloud Run service `trailblaze-api`). The old AWS ECS backend is gone (its files are in git history: `git show 26a7b29^:.github/workflows/deploy-ecs.yml`). The `AWS_*` GitHub secrets were deleted on 2026-12-22; shutting down any remaining AWS resources is a manual step (TODO: verify their state). The old Vercel project behind https://trail-blaze-ai.vercel.app is in another Vercel team; its GitHub access to this repo was removed on 2026-12-23, so it no longer builds from this repo, but it still serves an old frontend build until it is deleted (owner step).

## Live deployment (2026-12-22)

| Item | Value |
|---|---|
| Frontend URL | https://trailblaze-ai-theta.vercel.app (alias: https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app) |
| Backend URL | https://trailblaze-api-901026873073.us-central1.run.app |
| GCP project / region | `trailblaze-ai-518501` / `us-central1` |
| Revision / image | As of 2026-12-22: `trailblaze-api-00004-tl6` (since replaced by 00006-4dd; see the top of this file) (deployed 2026-12-22 22:36:33 UTC, Stage 2.6), image `us-central1-docker.pkg.dev/trailblaze-ai-518501/trailblaze/trailblaze-api:80fdcc5`, built with Cloud Build in 1 min 35 s. Earlier: revision 00003 (`dbd469a`, 1 min 16 s), revision 00002 (`ce86b3a`, 2 min 16 s) |
| Image size | `ce86b3a`: 186,153,380 bytes in Artifact Registry (about 178 MiB compressed). `dbd469a`: 186,483,398 bytes (about 178 MiB). `80fdcc5`: 186,475,846 bytes. The cleanup policy keeps the 2 newest, so `ce86b3a` is deleted on its next run |
| Runtime service account | `trailblaze-run` (secretAccessor on the 4 secrets) |
| Cloud Run settings | 1 vCPU, 1Gi, concurrency 20, timeout 60 s, min instances 0, max 2 (revision and service level), request-based billing (`--cpu-throttling`), startup CPU boost on (default), unauthenticated, ingress all |
| Memory use | 0.06 to 0.29 of 1Gi (peak about 290 MB) in Cloud Monitoring during the smoke test |
| Cold start before (image `ce86b3a`, revision 00002) | 24.3 s to the first `/health` 200 after scale to zero (2026-12-22 19:32 UTC): 21.6 s to uvicorn's "Started server process" (container start, image load, Python imports) + 2.4 s app startup. A second run: 21.5 s (18.2 s + 2.9 s). Requests right after: 0.14–0.20 s |
| Cold start after (image `dbd469a`, revision 00003) | 7.2 s (measured 2026-12-22 21:16 UTC, revision 00003) (5.9 s from "Starting new instance" to "Started server process", then 0.8 s app startup; the trail list answered 0.32 s later). The AI stack loads lazily; the first chat after a cold start completes the warm-up: 20.0 s for the first chat after the cold start: about 12 s finishing the AI warm-up (CPU is only allocated during requests) plus a normal ~8 s chat; live pipeline, no warm-up warnings in the logs |
| Response size | `/api/trails/featured`: 2,671,716 B identity, 198,019 B gzip (local and live on Cloud Run direct). Responses under 1000 B (`/health`, 125 B) are not compressed |
| Uvicorn startup | 2.4–3 s from "Waiting for application startup" to ready (Cloud Run logs) |
| Warm latency (backend direct, median of 5) | Revision 00002: `/health` 0.14 s, `/api/trails?page_size=20` 0.17 s, via Vercel about 0.25 s. Revision 00003: 0.15 s, 0.21 s, 0.27 s (unchanged) |
| First chat after idle (Stage 2.6, through Vercel; target under 12 s) | Chat 15 s after page load: 8.3 s (meets the < 12 s target; the page-load /api/warmup finished the warm-up in 8.6 s while the user was typing). Chat 2 s after page load: 24.8 s (misses the target: about 5.5 s container start + 11.2 s warm-up + 9 s chat on one cold instance; only min-instances > 0 or faster imports would fix this). Cold start: instance start to "Application startup complete" 2.4 s (A) and 6.3 s (B); the first request (/api/warmup) took 8.6 s (A) and 17.8 s (B) end to end. Stage 2.5 baseline: 20.0 s. Cloud Run warm-up timing (`ai_warmup_timing` log line): imports 3.9–9.9 s, embeddings 0.3–0.5 s, FAISS 0.9–1.6 s, total 5.8–11.2 s (locally 0.49 s) |
| Chat latency | 7.4 to 8.6 s per request (OpenAI bound); `/api/weather` 0.35 s |
| Atlas | M0 cluster, database `trailblaze`; 37,646 documents restored on 2026-12-22, then the 7 reference collections re-synced in Stage 2.6 (42,373 documents; section 5) |

Stage 2.6 live smoke (revision 00004): all 10 checks passed.

Smoke test (live, 2026-12-22, on revision 00002; the later runs on revisions 00003 and 00004 passed all 10 checks):

| Check | Result |
|---|---|
| `/health` | 200, healthy, mongo ok, 5,714 vectors, graph true |
| Trail list through the Vercel rewrite (`page_size` param) | 200 |
| COTREX Mesa Trail `cotrex:28996873`: by id, geometry | 200, 200 (11 paths, 204 points) |
| USFS Mother Lode `usfs:n-mother-lode-trail`: by id | 200 |
| USFS route for that trail | 502 "Route service unavailable": the upstream USFS service is still down; the backend fails gracefully |
| Chat "easy hikes near Boulder with views" | 200 in 8.6 s (Wonderland Lake Trail first, then Boulder Valley Ranch) |
| Chat "trails near Leadville" | 200 in 7.8 s (Mother Lode Trail 11.7 mi first, then Glacier Creek and Skinner Hut) |
| Chat about weather in Estes Park | 200 in 7.4 s, `weather_context` populated |
| CORS | allowed origin gets `access-control-allow-origin`; other origins do not (preflight 400) |

Estimated monthly cost at hobby traffic: $0 within the free tiers. Free-tier figures are from Google's published pages (TODO: verify current numbers).

| Service | Free tier | Our use |
|---|---|---|
| Cloud Run (request-based) | 180,000 vCPU-s, 360,000 GiB-s, 2M requests per month | A chat uses about 8 vCPU-s and 8 GiB-s, so roughly 20,000 chats per month before charges |
| Cloud Run internet egress | 1 GiB per month from North America (TODO: verify) | `/api/trails/featured` is 198 KB gzip per call (was 2.67 MB), about 5,400 uncached calls per GiB |
| Artifact Registry | 0.5 GB | One image is about 0.18 GB. A cleanup policy keeps the 2 most recent images (section 2), so about 0.36 GB at most |
| Cloud Build | 2,500 build-minutes per month | About 2.3 min per build |
| Secret Manager | 6 active versions, 10,000 access operations per month | 4 versions |
| Cloud Build source bucket `gs://trailblaze-ai-518501_cloudbuild` (US multi-region) | not free tier | 21 MB, about $0.0005 per month |
| Atlas M0 | free | |
| Vercel Hobby | free | |
| OpenAI | billed by OpenAI, not Google | per chat |

`--min-instances` stays 0 (owner decision); 1 would cost money continuously. The owner reports a spend cap named `trailblaze-run-cap`. It could not be confirmed from the CLI because the Billing Budget API is not enabled on the project (enabling it was not pre-approved). TODO: verify in Console > Billing > Budgets & alerts.

## 1. Overview and prerequisites

```
Browser -> Vercel (Next.js) --rewrite /api/*--> Cloud Run (FastAPI + FAISS) --> Atlas M0 (trailblaze db)
                                                           \--> OpenAI, OpenRouteService, NPS APIs
```

You need:

- `gcloud` CLI, logged in (`gcloud auth login`), with billing enabled on project `trailblaze-ai-518501`.
- Docker (only for the local-build variant) and `git`.
- The local MongoDB container (`trailblaze-mongo-1`); its `mongodump`, `mongorestore` and `mongosh` do the Atlas restore, so nothing needs installing on the host.
- An Atlas account and a Vercel account, and the `vercel` CLI for the frontend deploy.

**Costs and approval.** Cloud Run (scale to zero), Secret Manager (a few secrets), Artifact Registry (one ~178 MiB image) and Cloud Build (free tier minutes) fit in the free tiers at hobby traffic (see "Live deployment" above for the table). Per CLAUDE.md, no paid cloud action is run without the owner's OK. Settings that cost money (`--min-instances 1`, VPC connector, Cloud NAT) are called out below.

```bash
export PROJECT=trailblaze-ai-518501
export REGION=us-central1
export SERVICE=trailblaze-api
export REPO=trailblaze
export SA=trailblaze-run
gcloud config set project "$PROJECT"
gcloud config set run/region "$REGION"
```

## 2. One-time GCP setup

Enable APIs:

```bash
gcloud services enable run.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudbuild.googleapis.com
```

Artifact Registry Docker repository:

```bash
gcloud artifacts repositories create "$REPO" \
  --repository-format=docker --location="$REGION" \
  --description="TrailBlaze backend images"
```

Cleanup policy (applied 2026-12-22, not a dry run). Keep overrides Delete, so the live image and one rollback image stay; cleanup runs periodically (TODO: verify timing). Save as `policy.json`:

```json
[{"name":"keep-2-most-recent","action":{"type":"Keep"},"mostRecentVersions":{"keepCount":2}},
 {"name":"delete-all-others","action":{"type":"Delete"},"condition":{"tagState":"any"}}]
```

```bash
gcloud artifacts repositories set-cleanup-policies "$REPO" --location="$REGION" \
  --policy=policy.json --no-dry-run
```

Runtime service account (least privilege: it only reads secrets):

```bash
gcloud iam service-accounts create "$SA" --display-name="TrailBlaze Cloud Run runtime"

for S in MONGO_URI OPENAI_API_KEY ORS_API_KEY NPS_API_KEY; do
  gcloud secrets add-iam-policy-binding "$S" \
    --member="serviceAccount:${SA}@${PROJECT}.iam.gserviceaccount.com" \
    --role="roles/secretmanager.secretAccessor"
done
```

Run the binding loop after the secrets exist (next step). To grant on the whole project instead: `gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:${SA}@${PROJECT}.iam.gserviceaccount.com" --role="roles/secretmanager.secretAccessor"` (broader; prefer per-secret).

### Create the secrets

Backend variables read in code (`backend/app/config.py`, `backend/app/routes/nps.py`): `MONGO_URI`, `MONGO_DB_NAME`, `OPENAI_API_KEY`, `CHAT_PROVIDER`, `CHAT_MODEL`, `CHAT_FALLBACK_PROVIDER`, `CHAT_FALLBACK_MODEL`, `CHAT_FALLBACK_TIMEOUT_S`, `OPENAI_CHAT_MODEL` (legacy), `OPENAI_EMBEDDING_MODEL`, `ORS_API_KEY`, `NPS_API_KEY`, `CORS_ORIGINS`, `DEBUG`, plus the rate-limit settings `RATE_LIMIT_ENABLED`, `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_PER_DAY`, `RATE_LIMIT_AUTO_PER_MINUTE`, `RATE_LIMIT_AUTO_PER_DAY`, `LLM_DAILY_CAP`, `LLM_AUTO_DAILY_CAP`, `RATE_LIMIT_MAX_INSTANCES`, `AI_PIPELINE_WORKERS`, `CLIENT_ERRORS_PER_MINUTE`, `CLIENT_ERRORS_PER_DAY`, `FEEDBACK_PER_MINUTE`, `FEEDBACK_PER_DAY` (the last four are Stage 3, not on revision 00004; see "Rate limits" in section 4). Accounts add `FIREBASE_PROJECT_ID`, `ADMIN_EMAILS`, `USER_AI_DAILY_QUOTA` and `SHOW_SAMPLE_REVIEWS` (see "Accounts" in section 4). None of them is a secret, so they are plain env vars, not Secret Manager entries.

- Secret Manager: `MONGO_URI` (the Atlas connection string), `OPENAI_API_KEY`, `ORS_API_KEY`, `NPS_API_KEY`, `PROXY_SHARED_SECRET` (a random value, for example `openssl rand -base64 32`; mount it with `--set-secrets ...,PROXY_SHARED_SECRET=PROXY_SHARED_SECRET:latest` and grant the service account access like the others). The same value goes into Vercel as an encrypted server-side variable (`printf '%s' "$SECRET" | vercel env add PROXY_SHARED_SECRET production --scope "$SCOPE"`, and for preview; never `NEXT_PUBLIC_*`), then redeploy the frontend. Set it on both sides in the same release.
- Plain environment variables: `MONGO_DB_NAME=trailblaze`, `CORS_ORIGINS=<Vercel URL(s)>`. `CHAT_PROVIDER` (default `openai`), `CHAT_MODEL` (default `gpt-6-luna`), the optional fallback (`CHAT_FALLBACK_PROVIDER`, `CHAT_FALLBACK_MODEL`, `CHAT_FALLBACK_TIMEOUT_S`; off unless `CHAT_FALLBACK_MODEL` is set), `OPENAI_EMBEDDING_MODEL` (default `text-embedding-3-small`) and `DEBUG` (default `false`) can stay at their defaults. Do not change the embedding model: the committed index uses 1536-dim `text-embedding-3-small` vectors.
- Emergency rollback of the chat model until Jan 13, 2027: set `CHAT_MODEL=gpt-4o-mini` on Cloud Run (one variable, no code change). OpenAI shuts gpt-4o-mini down on Jan 14, 2027, so the rollback stops working after that.

Safe pattern: the value is typed at a hidden prompt, goes through a pipe, and never appears in the command line, so it stays out of shell history and `ps`:

```bash
read -rs -p "MONGO_URI: " V && echo
printf '%s' "$V" | gcloud secrets create MONGO_URI --replication-policy=automatic --data-file=-
unset V
```

The value must have no trailing newline: `printf '%s'` adds none, but `echo` does. Repeat for `OPENAI_API_KEY`, `ORS_API_KEY`, `NPS_API_KEY` (replace the name in the prompt and in `secrets create`). Never use `--data-file=/path` pointing at the repo `.env`, and never paste values into commands. Create `MONGO_URI` once Atlas exists (section 5), then run the IAM loop above.

## 3. Build and push the image

The `Dockerfile` at the repo root is Cloud Run-ready: it listens on `$PORT` (default 8080), runs as non-root `appuser` (uid 10001) and includes `ai/index/` (the FAISS index). `.gcloudignore` keeps local files out of Cloud Build uploads. Use an immutable tag, the git SHA:

```bash
cd /Users/genjishimada49/Documents/Projects/TrailBlaze-AI
export TAG=$(git rev-parse --short HEAD)
export IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/${REPO}/${SERVICE}:${TAG}"
```

Commit first: the tag only identifies the image if the working tree is clean (`git status`).

**Option A: Cloud Build (recommended; builds linux/amd64, works on Apple Silicon)**

```bash
gcloud builds submit . --tag "$IMAGE" --region="$REGION"
```

This took 2 min 16 s on 2026-12-22 for the tag `ce86b3a`, and 1 min 16 s for `dbd469a` (Stage 2.5).

**Option B: local Docker.** On Apple Silicon the image must be `linux/amd64` or Cloud Run will fail to start it:

```bash
gcloud auth configure-docker "${REGION}-docker.pkg.dev"
docker build --platform linux/amd64 -t "$IMAGE" .
docker push "$IMAGE"
```

Local check before pushing (measured 2026-12-22, native build): see "Local container check" below.

### Local container check (2026-12-22)

`docker build -t trailblaze-backend:local .` took about 29 s (warm base image). Image after pinning the deploy dependencies: 771 MB on disk, 175 MB content size (Artifact Registry shows 186,153,380 bytes, about 178 MiB compressed). Run on the compose network (`--network trailblaze_default`, `MONGO_URI=mongodb://mongo:27017`, `PORT=8080`): `/health` returned 200 about 1.5 s after `docker run` with `{"mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}`. `POST /api/chat` "trails near Leadville" returned 200 in about 8 s. The process runs as `appuser` (uid 10001). Since Stage 2.5 (`dbd469a`) the AI stack loads in the background; see "`/health` states" in section 4. The index and graph load only when `OPENAI_API_KEY` is set (they need an OpenAI client), so a container started without the key reports a failed init and 503. Stage 2.5 local measurements: first 200 on `/health` and `/api/trails` 0.38 s (was 0.75 s); `docker run` to first 200 0.67 s (was 1.1–1.3 s); import of `backend.app.main` 0.26 s (was 0.73 s).

## 4. Deploy to Cloud Run

Do section 5 (Atlas) first so `MONGO_URI` exists. `CORS_ORIGINS` is comma-separated; at first deploy use the Vercel domains (the Vercel URLs are known after section 6, so update them there if they change).

```bash
gcloud run deploy "$SERVICE" \
  --image "$IMAGE" \
  --region "$REGION" \
  --service-account "${SA}@${PROJECT}.iam.gserviceaccount.com" \
  --port 8080 \
  --memory 1Gi \
  --cpu 1 \
  --cpu-throttling \
  --concurrency 20 \
  --min-instances 0 \
  --max-instances 2 \
  --timeout 60 \
  --allow-unauthenticated \
  --set-env-vars "^@^MONGO_DB_NAME=trailblaze@CORS_ORIGINS=https://trailblaze-ai-theta.vercel.app,https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app@LLM_DAILY_CAP=1000@RATE_LIMIT_PER_MINUTE=10@RATE_LIMIT_PER_DAY=100@RATE_LIMIT_AUTO_PER_MINUTE=30@RATE_LIMIT_AUTO_PER_DAY=300@LLM_AUTO_DAILY_CAP=300@RATE_LIMIT_MAX_INSTANCES=2" \
  --set-secrets "MONGO_URI=MONGO_URI:latest,OPENAI_API_KEY=OPENAI_API_KEY:latest,ORS_API_KEY=ORS_API_KEY:latest,NPS_API_KEY=NPS_API_KEY:latest,PROXY_SHARED_SECRET=PROXY_SHARED_SECRET:latest"

# service-level instance cap (see the note below)
gcloud run services update "$SERVICE" --region "$REGION" --max 2
```

(The `^@^` prefix changes the env var list delimiter to `@`, so the comma inside `CORS_ORIGINS` is not split. TODO: verify this exact `--set-env-vars` form; the 2026-12-22 deploys used the same CORS values; the rate-limit variables were added with the Stage 2.5 revision 00003.)

**Service-level max instances.** `--max-instances 2` is a per-revision setting. A new service still got a service-level maximum of 3 (annotation `run.googleapis.com/maxScale`). The `services update ... --max 2` step fixes it and does not create a new revision. Check it after a first deploy.

Why these values:

- `--memory 1Gi`: the process loads the 35 MB FAISS index plus a 2.2 MB docstore, the LangGraph pipeline and Python libraries. Cloud Monitoring showed memory utilization of 0.06 to 0.29 of 1Gi (peak about 290 MB) during the smoke test, so 1Gi has headroom. 512Mi would probably fit but was not tested (TODO: verify). Do not go below 512Mi.
- `--cpu-throttling`: request-based billing; CPU is only allocated while a request is being handled.
- `--concurrency 20`: chat requests spend most of their time waiting on OpenAI (about 8 s for one measured chat), so one instance can overlap several. Not load-tested (TODO: verify).
- `--min-instances 0`: scale to zero costs nothing idle, but the first request after idle pays a cold start (about 1.5 s to a healthy `/health` locally; about 3 s uvicorn startup on Cloud Run; end to end 24.3 s and 21.5 s on revision 00002; after Stage 2.5 see the Live deployment table). `--min-instances 1` removes it and costs money continuously; owner decision.
- `--max-instances 2`: caps cost and Atlas M0 connections.
- `--timeout 60`: chat answers take around 8 s; 60 s leaves room for slow OpenAI calls.
- `--allow-unauthenticated`: the Vercel rewrite calls the service without a Google identity token, so it must be public. Abuse protection is the rate limits below plus sign-in for the AI routes (the backend checks the Firebase ID token itself; Cloud Run IAM is not involved).
- The `:latest` secret version is resolved when the revision starts; see section 7 for updating secrets.

Verify (the service URL is printed by the deploy, or fetch it):

```bash
export URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')

curl -s -i "$URL/health"
# expect: HTTP 200, status "healthy", mongo ok, index loaded (5,630 vectors with the Stage 4.5a index), graph true
# 200 "starting" (index.state "loading"): the AI stack is still warming up, see below
# 503 "degraded": MongoDB is unreachable (Atlas network access, wrong MONGO_URI) or the AI init failed

curl -s -i "$URL/api/trails/featured"
# POST /api/chat now needs a Firebase ID token for a user with AI access (401 without a token, 403 ai_not_enabled
# without access), so test it from the signed-in app rather than with curl.
```

### Accounts

Sign-in is Firebase Auth (Google provider only). The backend verifies each Firebase ID token against Google's public certificates, so it needs no service account, secret or extra IAM role for this. Add these environment variables to the Cloud Run service (they create a new revision):

| Variable | Value |
|---|---|
| `FIREBASE_PROJECT_ID` | the Firebase project id (the token audience and issuer are checked against it; the code has a default, set it explicitly) |
| `ADMIN_EMAILS` | comma-separated Google emails allowed into `/admin`, for example `you@example.com` (the token's email must be verified) |
| `USER_AI_DAILY_QUOTA` | optional; AI requests per user per UTC day (default 30) |
| `SHOW_SAMPLE_REVIEWS` | leave unset in production (default `false` hides seeded sample reviews) |

```bash
gcloud run services update "$SERVICE" --region "$REGION" \
  --update-env-vars "FIREBASE_PROJECT_ID=your-firebase-project-id,ADMIN_EMAILS=you@example.com"
```

(TODO: verify this exact command; use the `^@^` delimiter form from above if `ADMIN_EMAILS` holds more than one address, because it contains a comma.)

Per-user quota: the `user_quota` collection holds one document per user per UTC day. It is checked after the per-IP limits below and the global cap, so all three apply to `POST /api/chat` and `POST /api/itineraries/generate`. A user over quota gets 429 with `limit: "user"`; the quota resets at midnight UTC.

### `/health` states

The AI stack (langchain, langgraph, openai, faiss, numpy) loads lazily. The lifespan connects MongoDB, then starts the AI init as a background task that is not awaited.

| Response | Meaning |
|---|---|
| 200 `healthy` | MongoDB ok, index and graph loaded (`index.vectors` is the number of vectors in the loaded index: 5,630 for the current index) |
| 200 `starting`, `index.state` `loading` | AI init still running; chat and similar wait up to 45 s for it before answering 503 `assistant_unavailable` |
| 503 `degraded` | MongoDB is down, or the AI init failed (`index.error` is the exception type only). While degraded, chat, narrate, similar and itinerary generation answer 503 `{"reason": "assistant_unavailable"}` (Stage 3; revision 00004 answers the old canned reply) |

With request-based billing, Cloud Run gives CPU only while a request is handled, so the background warm-up only progresses during requests. Right after a deploy or cold start `/health` can show `starting`. The first chat after a cold start completes the warm-up (20.0 s for the first chat after the cold start: about 12 s finishing the AI warm-up (CPU is only allocated during requests) plus a normal ~8 s chat; live pipeline, no warm-up warnings in the logs). A failed init stays failed until the instance restarts (scale to zero bounds this).

`GET /api/health/deep` (used by the uptime check and the smoke test, see [monitoring.md](monitoring.md)) adds checks for the database, the index and a sample search. The index check passes when the loaded index has vectors, its vector count equals its document count, and the count equals the expected number. The expected number is the environment variable `EXPECTED_INDEX_VECTORS` when it is set to a whole number, else the index's own document count (`expected_from` in the response says which). **Set `EXPECTED_INDEX_VECTORS` to the vector count of the index you deploy (5,630 for the index committed on 2027-01-01, the value `index.faiss` reports as `ntotal`) and update it whenever the index is rebuilt.** Then a deploy that carries an old index (5,714 vectors) or a truncated one turns the deep check red instead of passing silently. Without the variable the check can not tell an old index from a new one. Set it as a plain variable: `gcloud run services update trailblaze-api --region us-central1 --update-env-vars EXPECTED_INDEX_VECTORS=5630`, the same form as the `LLM_DAILY_CAP` command below.

### `/api/warmup`

`GET /api/warmup` awaits `ai_service.ensure_ai_ready(timeout=25)` and returns `{state, ready, waited_ms}` (plus `error` on failure) with `Cache-Control: no-store`. It makes no LLM call, touches no database and is not rate limited. The frontend calls it once on page load (fire-and-forget, cached promise, 30 s client abort), so the request holds CPU while the AI stack loads. The chat panel shows "Waking up the assistant..." only if a chat is sent while it is pending. The warm-up timing is logged at WARNING: `ai_warmup_timing imports=... embeddings=... faiss=... graph=... total=...` (locally imports 0.43 s, total 0.49 s; Cloud Run, with a request in flight: imports 3.9–9.9 s, embeddings 0.3–0.5 s, FAISS 0.9–1.6 s, total 5.8–11.2 s).

### Rate limits

Code: `backend/app/services/rate_limit.py`. Two per-IP buckets plus a global daily cap:

| Group | Routes | Per minute | Per day |
|---|---|---|---|
| assistant | `POST /api/chat`, `POST /api/itineraries/generate` | 10 | 100 |
| auto | `POST /api/trails/narrate`, `GET /api/trails/similar/{ref}` (fired automatically when a trail opens) | 30 | 300 |
| client_errors (Stage 3) | `POST /api/client-errors` (the frontend error log) | 20 | 200 |
| feedback (Stage 3) | `POST /api/feedback` ("Report a problem") | 5 | 20 |
| global (assistant and auto groups) | | | 1000 |

| Setting | Default | Live value |
|---|---|---|
| `RATE_LIMIT_ENABLED` | true (only `false` disables) | unset |
| `RATE_LIMIT_PER_MINUTE` / `RATE_LIMIT_PER_DAY` | 10 / 100 | 10 / 100 |
| `RATE_LIMIT_AUTO_PER_MINUTE` / `RATE_LIMIT_AUTO_PER_DAY` | 30 / 300 | 30 / 300 |
| `LLM_DAILY_CAP` | 1000 | 1000 |
| `LLM_AUTO_DAILY_CAP` | 300 (signed-out narrate/similar only; counted in `LLM_DAILY_CAP` too) | not set |
| `RATE_LIMIT_MAX_INSTANCES` | 2 | not set |
| `PROXY_SHARED_SECRET` | empty (off) | not set |
| `USER_AI_DAILY_QUOTA` | 30 (per user, per UTC day) | not set on revision 00004 |
| `CLIENT_ERRORS_PER_MINUTE` / `CLIENT_ERRORS_PER_DAY` | 20 / 200 | not on revision 00004 |
| `FEEDBACK_PER_MINUTE` / `FEEDBACK_PER_DAY` | 5 / 20 | not on revision 00004 |

- Minute windows are in memory per instance (best-effort, max 2 instances). Daily counts are in MongoDB, collection `rate_limits`: one small document per (UTC day, group, client) (`_id` `llm:YYYY-MM-DD:<group>:<sha256(ip)[:16]>`, `count`, `expires_at`) plus one totals document per day (`_id` `llm_total:YYYY-MM-DD`, `total`, `auto_total`, `expires_at`), atomic `$inc` with only the counters returned, undone on rejection. The feedback and client-errors groups use `<group>:YYYY-MM-DD:<key>` documents the same way. On first start the backend creates one TTL index on this collection only: `rate_limits_expires_ttl` on `expires_at` (`expireAfterSeconds: 0`); documents are deleted about 1 to 2 days after their day ends. Old-format `llm:YYYY-MM-DD` documents are ignored (delete them by hand if you like). If MongoDB errors, the limiter does not let everything through: each process counts in memory with the caps divided by `RATE_LIMIT_MAX_INSTANCES` (default 2) and logs a WARNING "using per-process counters".
- The signed-out "auto" calls also have their own daily total `LLM_AUTO_DAILY_CAP` (default 300; 429 body `limit: "auto_global"`). Signed-in callers of narrate/similar are counted only in `total` and their own bucket, so anonymous traffic can not block them.
- Client IP, `PROXY_SHARED_SECRET` unset (dev, CI): `x-vercel-forwarded-for`, then `x-real-ip`, then the first `x-forwarded-for`, then the socket. With `PROXY_SHARED_SECRET` set: `x-vercel-forwarded-for` only when the request carries `x-tb-proxy` equal to the secret (the Vercel middleware adds it to `/api/*`); otherwise the rightmost `x-forwarded-for` entry (TODO: verify on Cloud Run that Google's front end appends the real client there) or the socket. Direct callers of the Cloud Run URL can no longer forge the IP, but the secret must be the same on both sides. The global caps are the hard bound. Raw IPs are never stored or logged.
- A rejection returns 429 with `Retry-After` and body `{"detail": "<friendly message>", "limit": "minute"|"day"|"auto_global"|"global"}`, and logs a WARNING. The frontend shows the message in the chat panel, the itinerary builder and the trail narrative.

Change a limit (creates a new revision):

```bash
gcloud run services update trailblaze-api --region us-central1 --update-env-vars LLM_DAILY_CAP=2000
```

Request body (`backend/app/models/chat.py`): `query` (1 to 1000 chars, required), `session_id` (optional string), `language` (`"en"` or `"es"`, default `"en"`). The response has `answer`, `route`, `trails_referenced`, `weather_context`, `session_id`, `quality_check`. On revision 00004, an answer that names "Royal Arch Trail" is the old canned fallback: the live pipeline failed; check the logs (section 7). From Stage 3 on, a failed pipeline returns HTTP 503 `{"detail": "The assistant is unavailable right now. Please try again in a minute.", "reason": "assistant_unavailable"}` (also from narrate, similar and itineraries/generate) and the app shows a notice with Retry.

## 5. Atlas data load

The committed FAISS index (5,630 vectors since 2027-01-01; it was 5,714 until Stage 4.5a) was built from the **local** database (`trails`, `trail_locations`, `trail_geometry`, `trail_centroids` and, since Stage 4.5a, `trail_metrics`; trail ids from `add_trail_ids`). Atlas must hold the same data, or retrieved `trail_id`s will not match the database. The index leaves out the 84 trails without a believable Colorado location; the other 5,630 are in both. See [Stage 4.5a data release](#stage-45a-data-release).

### Create the cluster and user

An M0 cluster already existed for this project, so none was created on 2026-12-22. For a new setup:

1. Atlas: an M0 (free tier) cluster.
2. Database Access: create a user with a long random password and the `readWrite` role on database `trailblaze` only.
3. Connection string form: `mongodb+srv://<user>:<password>@<cluster-host>/?retryWrites=true&w=majority`, with `<cluster-host>` copied from the Atlas "Connect" dialog (TODO: verify). Store it as the `MONGO_URI` secret (section 2). The backend reads the database name from `MONGO_DB_NAME`.

### Preferred: dump the local db and restore into Atlas

> **Initial seed only (2026-12-22). Never re-run this on production:** it restores every collection, including `reviews` and `conditions`, which now hold real user data. For later data changes use [Re-sync Atlas after a local data change](#re-sync-atlas-after-a-local-data-change-stage-26).

Collections the backend reads and writes (found by grep in `backend/` and `ai/`): `trails`, `trail_locations`, `trail_geometry`, `trail_centroids`, `trailheads`, `reviews`, `conditions`, `trail_photos`, `itineraries`, plus `sessions` and `chat_history`. The last two are test and chat junk locally (403 and 638 documents), and the local `itineraries` held test itineraries (42). The app recreates them on first use, so they must be empty in the dump. On 2026-12-22 the local test `sessions`, `chat_history` and `itineraries` were deleted first, so those collections restored empty.

Local sizes (read-only `collStats` on the local `trailblaze` db, 2026-12-22, before that deletion):

| Collection | Documents | Data size |
|---|---|---|
| trails | 5,714 | 2.7 MB |
| trail_geometry | 1,432 | 7.4 MB |
| trail_centroids | 22,956 | 1.8 MB |
| trail_locations | 5,222 | 0.9 MB |
| trailheads | 2,000 | 0.6 MB |
| reviews | 284 | 0.1 MB |
| itineraries | 42 | 16 KB |
| conditions | 38 | 6 KB |
| trail_photos | 0 | 0 |

Estimate: about 13.5 MB of data, about 13 MB on disk including indexes (storage plus index size from `collStats`); the real dump was 12.8 MB of data, 3.7 MB gzip. This is far below the M0 limit of 512 MB.

Dump the whole `trailblaze` database from the local container (no local `mongodump` install needed; delete the local test `sessions`, `chat_history` and `itineraries` first):

```bash
docker exec trailblaze-mongo-1 mongodump --db trailblaze \
  --archive=/tmp/trailblaze.archive.gz --gzip
docker cp trailblaze-mongo-1:/tmp/trailblaze.archive.gz "$HOME/trailblaze-dump.archive.gz"
```

The dump was 3.7 MB gzip (12.8 MB of data). The host copy sits in your home directory, outside the repo, so it cannot be committed.

Restore into Atlas with the tools inside the same container (mongorestore 100.20.1; Atlas ran MongoDB 8.0). The URI is read from Secret Manager and piped into the container on stdin. It is read into a variable inside `bash` and handed to `mongorestore` through a config file on a process substitution, so it is never on a command line, in shell history or in `ps`:

```bash
docker cp "$HOME/trailblaze-dump.archive.gz" trailblaze-mongo-1:/tmp/restore.archive.gz

gcloud secrets versions access latest --secret=MONGO_URI | \
  docker exec -i trailblaze-mongo-1 bash -c '
    read -r U
    mongorestore --config <(printf "uri: \"%s\"\n" "$U") --gzip \
      --archive=/tmp/restore.archive.gz --nsInclude "trailblaze.*"
  '
```

This command writes to a remote database and needs the owner's OK. Result on 2026-12-22: 37,646 documents restored, 0 failed. When done, remove the archives: `rm "$HOME/trailblaze-dump.archive.gz"` and `docker exec trailblaze-mongo-1 rm /tmp/trailblaze.archive.gz /tmp/restore.archive.gz`.

Verify counts by running `mongosh` the same way (`--nodb`, connecting with the URI from the environment):

```bash
gcloud secrets versions access latest --secret=MONGO_URI | \
  docker exec -i trailblaze-mongo-1 bash -c '
    read -r U
    U="$U" mongosh --nodb --quiet --eval "
      const tb = new Mongo(process.env.U).getDB(\"trailblaze\");
      tb.getCollectionNames().sort().forEach(n => print(n, tb[n].countDocuments()))"
  '
```

(This exact command was run on 2026-12-22.) All 11 collections matched local:

| Collection | Atlas documents |
|---|---|
| trails | 5,714 |
| trail_locations | 5,222 |
| trail_geometry | 1,432 |
| trail_centroids | 22,956 |
| trailheads | 2,000 |
| reviews | 284 |
| conditions | 38 |
| trail_photos | 0 |
| itineraries | 0 |
| sessions | 0 |
| chat_history | 0 |

Then `/health` and the chat test in section 4 are the end-to-end check.

### Stage 4.5a data release

What changes in the data and what the deployer has to do. Nothing here has been run against Atlas (TODO: verify after the release; Atlas was not touched while this was written).

1. **New collections** (all computed locally by `python -m data_engineering.quality.run`, see [data-pipeline.md](data-pipeline.md#data-quality-batch-stage-45a)). Local sizes on 2027-01-01, while the elevation and photo batches were still running, so they will grow: `trail_metrics` 5,714 documents (4 MB data, 2 MB on disk), `trail_routes` 5,678 (95 MB data, 72 MB on disk), `trail_profiles` 2,836 (8 MB, 7 MB), `trail_photos_v2` 2,587 (34 MB, 18 MB). `narrate_cache` (3 hour TTL, filled by the backend on use) is live data: create nothing and do not restore it. `trail_geometry` alone takes 50 MB on disk locally and the four computed collections add about 99 MB (summed from the sizes above), so check the Atlas M0 limit (512 MB) with `db.stats()` before the restore (TODO: verify Atlas usage).
2. **Without the new collections the API still works**: a trail with no `trail_metrics` row behaves as before (listed length, no quality flags, old elevation profile), so the code can be deployed first. The trail summary cache (`narrate_cache`) and its TTL index are created by the backend on first use.
3. **Restore only the four new collections** (`trail_metrics`, `trail_routes`, `trail_profiles`, `trail_photos_v2`) with the rules in the next section (back up Atlas first; single-threaded flags). Stage 4.5a does not modify `trails`, `trail_locations`, `trail_geometry`, `trail_centroids` or `trailheads`: nothing in `git diff origin/main...HEAD -- data_engineering` writes to them (the quality step only reads them and writes the four new collections), and the local `trails`, `trail_geometry` and `trail_locations` counts (5,714, 5,678, 5,703) and the newest `trail_locations` timestamp (2026-12-22 22:23 UTC, before the 22:33 Stage 2.6 restore) match what Atlas got then. Do not restore `reviews` or `conditions`: production holds real user reviews and conditions that a restore would overwrite. Do this only after the batches have finished (the last run's coverage report is TODO: verify), then deploy the image that carries the matching index (5,630 vectors).
4. **Set `EXPECTED_INDEX_VECTORS=5630`** on the Cloud Run service (see `/health` states above).
5. **Re-run the photo step before Mapillary links expire.** Mapillary image URLs are signed and stop working about 4 weeks after the batch ran (the earliest expiry seen was 28 days after the batch). The API hides an expired photo, so nothing breaks, but the photo count drops. Re-run `python -m data_engineering.quality.run --steps photos` locally and re-sync `trail_photos_v2` within 4 weeks of each run. Re-run the photo step as well for the trails whose route changed after their photos were stored (the 52 trails with `clusters_dropped` > 0 in `trail_routes`): the API now drops a stored photo farther than 300 m from the current route at read time (NPS park-level photos excepted), so a stale photo is hidden, but the trail gets no replacement until the step runs again.
6. **The elevation step is not finished in one day.** OpenTopoData's free tier allows 1,000 calls a day and the batch stops at 950, so it completes over several days; re-run it daily and re-sync `trail_profiles` and `trail_metrics` at the end. Rebuild the index after it finishes so that computed gains are embedded (TODO: verify the final count).
7. **`/api/trails/featured` is smaller.** It leaves out the 84 excluded trails (5,630 are returned instead of 5,714) and omits quality fields that equal their defaults (about 2.32 MB raw and 223 KB gzipped, measured by the verifier on the dev DB; commit `5f3f109` measured 2.01 MB and 217 KB on an earlier state, and 2.39 MB and 241 KB before the trim). The older numbers in this file (198 KB gzip) describe the earlier payload.
8. **Deploy order**: back up Atlas, restore the four computed collections (and only those reference collections that changed; never `reviews` or `conditions`), deploy the backend (new image with the new index and `EXPECTED_INDEX_VECTORS`), check `/health` (5,630 vectors) and `/api/health/deep`, then deploy the frontend. The new frontend needs the new backend fields for the satellite mini-map, elevation scrub and photos but degrades when they are missing.

### Re-sync Atlas after a local data change (Stage 2.6)

Used on 2026-12-22 after the USFS re-run, the OSM backfill and the index rebuild. Rules:

1. **Back up Atlas first** (`mongodump` of the whole `trailblaze` db; the Stage 2.6 backup is `backups/atlas-trailblaze-2026-12-22-pre-stage2.6-resync.archive.gz`, 12 collections).
2. **Restore only the collections that changed**: `trails`, `trail_locations`, `trail_geometry`, `trail_centroids`, `trailheads` (only when they changed locally), plus the four computed collections `trail_metrics`, `trail_routes`, `trail_profiles` and `trail_photos_v2`. **Never restore `reviews` or `conditions`** (production has real user reviews and conditions; the Stage 2.6 restore that included them predates that) and keep the other live collections (`sessions`, `chat_history`, `itineraries`, `rate_limits`, `trail_photos`, `narrate_cache`) untouched.
3. Dump just those collections locally (`mongodump --db trailblaze --collection <name>` for each, or an archive with `--nsInclude`), then restore with `--drop` and **single-threaded flags**:

```bash
gcloud secrets versions access latest --secret=MONGO_URI | \
  docker exec -i trailblaze-mongo-1 bash -c '
    read -r U
    mongorestore --config <(printf "uri: \"%s\"\n" "$U") --gzip --drop \
      --archive=/tmp/resync/resync.archive.gz \
      --nsInclude "trailblaze.trails" --nsInclude "trailblaze.trail_locations" \
      --nsInclude "trailblaze.trail_geometry" --nsInclude "trailblaze.trail_centroids" \
      --nsInclude "trailblaze.trailheads" \
      --nsInclude "trailblaze.trail_metrics" --nsInclude "trailblaze.trail_routes" \
      --nsInclude "trailblaze.trail_profiles" --nsInclude "trailblaze.trail_photos_v2" \
      --numParallelCollections=1 --numInsertionWorkersPerCollection=1
  '
```

4. **`--drop` means a failed restore leaves collections partial until it is re-run.** On 2026-12-22 the first attempt (default parallelism) hit an Atlas connection-handshake timeout after 3,000 documents; the collections were partly restored for about 2.5 min (22:33:07 to 22:35:41 UTC). The retry with the single-threaded flags restored 42,373 documents with 0 failures. Run the restore right before a deploy, and re-run at once on any error.
5. **Verify counts and indexes** with the `mongosh` command above. Expected counts after a full re-sync (local, 2027-01-01): trails 5,714; trail_locations 5,703; trail_geometry 5,678; trail_centroids 22,956; trailheads 2,000; trail_metrics 5,714; trail_routes 5,678; trail_profiles 2,836 (grows while the elevation batch runs); trail_photos_v2 2,653 (grows while the photo batch runs). `reviews` and `conditions` keep whatever Atlas holds. The Stage 2.6 result matched local for the first five (and for reviews 284, conditions 38, which are no longer restored). Indexes on `trails`: `_id`, `trail_id` (unique), `legacy_trail_ids` (non-unique).
6. Deploy the matching image (the index in the image must match the data) about a minute after the re-sync (revision 00004 at 22:36:33 UTC). The 32 MB dump is left at `/tmp/resync` inside the local mongo container (a safety check blocked removal); the owner can run `docker exec trailblaze-mongo-1 rm -r /tmp/resync`.

Stage 2.6 note: the local dev DB still holds test junk from before the test-DB isolation fix (131 sessions, 250 chat rows, 3 itineraries). It is not synced to Atlas because only the reference collections are restored.

### Alternative: rebuild the data in Atlas

Use this only if you want Atlas fresher than the local data. It calls the source APIs, and the index then no longer matches until it is rebuilt.

1. Loaders: `python -m data_engineering.load_all --sources usfs,osm,nps --allow-remote` with `MONGO_URI` set to the Atlas URI in the environment (`data_engineering/load_all.py`; the guard in `data_engineering/connectors/mongo_guard.py` refuses a non-local host without `--allow-remote`). COTREX is not covered by `load_all` (TODO: verify how the COTREX data is loaded; see [data-pipeline.md](data-pipeline.md)).
2. The migration `python -m data_engineering.migrations.add_trail_ids` has **no** `--allow-remote` option on purpose and refuses any non-local URI. For Atlas, run it on the local db, then dump/restore as above. So a fully remote rebuild is not possible; the dump/restore path is the supported one.
3. Rebuild the index with `python -m ai.rag.rebuild_index` (about 182k embedding tokens, costs OpenAI credit), commit the new `ai/index/`, and build a new image (section 3).

### Atlas network access

Cloud Run egress IPs are dynamic, so Atlas must accept connections from unknown addresses. Options:

| Option | Cost | Security |
|---|---|---|
| Atlas Network Access list `0.0.0.0/0` | free | Anyone on the internet can try to connect. Protection is only the database user's password (use a long random one, `readWrite` on `trailblaze` only) and TLS. |
| Serverless VPC Access connector + Cloud NAT with a reserved static IP, then allow only that IP in Atlas | paid (connector instances, NAT gateway, static IP; roughly tens of USD per month, TODO: verify current pricing) | Only the one IP can connect. |

The M0 tier does not support VPC peering or Private Link. Recommendation: the owner decides. For a free hobby deployment, `0.0.0.0/0` with a strong dedicated user is the pragmatic choice; choose the static IP if the data or budget justifies it. The restore ran from the local machine, so allow your own IP too if it is not already allowed. On 2026-12-22 the existing M0 cluster already accepted connections from Cloud Run (the backend connected). The exact Network Access list was not inspected (TODO: verify the Atlas Network Access list).

## 6. Frontend on Vercel and the CORS round trip

The frontend is deployed with the Vercel CLI from `frontend/nextjs-app`. The Vercel project is **not** connected to the GitHub repo, so a push does not deploy; run the deploy command again for each release. The old `trail-blaze-ai` project is not in the current Vercel team, so a new project `trailblaze-ai` was created under team `karthiks-projects-01d89a9d`.

```bash
cd frontend/nextjs-app
export SCOPE=karthiks-projects-01d89a9d
export URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')

vercel project add trailblaze-ai --scope "$SCOPE"
vercel link --yes --project trailblaze-ai --scope "$SCOPE"
printf '%s' "$URL" | vercel env add NEXT_PUBLIC_API_BASE_URL production --scope "$SCOPE"
vercel deploy --prod --yes --scope "$SCOPE"
```

Notes:

- `NEXT_PUBLIC_API_BASE_URL` is the Cloud Run URL, no trailing slash. `frontend/nextjs-app/next.config.ts` rewrites `/api/:path*` to `${NEXT_PUBLIC_API_BASE_URL}/api/:path*`; without it the rewrite falls back to `http://localhost:8000`. It is read at build time, so **redeploy** after changing it.
- The first deploy failed with "No Output Directory named public": a project created by the CLI has no framework preset. Fix: `frontend/nextjs-app/vercel.json` with `{"framework": "nextjs"}` (committed). The build then took 51 s.
- `vercel link` writes `.vercel/` (in the root `.gitignore`) and pulls a `.env.local` with a short-lived `VERCEL_OIDC_TOKEN` (covered by `.env.*` in `.gitignore`). CLI deploys do not need it; delete it.
- The frontend reads no other environment variable at build time except the `NEXT_PUBLIC_FIREBASE_*` values (below) and the optional `NEXT_PUBLIC_APP_VERSION` (shown in the Me tab). The Mapbox layer and `NEXT_PUBLIC_MAPBOX_TOKEN` were removed in Stage 3.
- Production URL: https://trailblaze-ai-theta.vercel.app. Alias: https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app.

Set the backend `CORS_ORIGINS` to the Vercel domains, comma-separated. The deployed frontend calls the backend through the Vercel rewrite (server-side), so CORS is only needed for direct browser calls to the Cloud Run URL, but set it anyway:

```bash
gcloud run services update "$SERVICE" --region "$REGION" \
  --update-env-vars "^@^CORS_ORIGINS=https://trailblaze-ai-theta.vercel.app,https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app"
```

The `^@^` prefix changes the list delimiter to `@` so the comma inside the value is not split. Check: `curl -s https://trailblaze-ai-theta.vercel.app/api/trails/featured` should return JSON, not 502.

**Firebase sign-in on Vercel.** Set the four public web config values for both Production and Preview (they are not secrets, but they are build-time values, so redeploy after changing them):

```bash
for NAME in NEXT_PUBLIC_FIREBASE_API_KEY NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN NEXT_PUBLIC_FIREBASE_PROJECT_ID NEXT_PUBLIC_FIREBASE_APP_ID; do
  vercel env add "$NAME" production --scope "$SCOPE"
  vercel env add "$NAME" preview --scope "$SCOPE"
done
```

(TODO: verify the exact `vercel env add` prompts for Preview.) In the Firebase console, Authentication > Settings > Authorized domains must include every domain that shows the sign-in popup: the production domain, `localhost`, and each Vercel preview URL (previews get a new URL per deploy and are added individually). A domain that is not listed fails at sign-in. Never set `NEXT_PUBLIC_E2E_AUTH` on Vercel: the test-only sign-in hook is compiled in only by `npm run build:e2e` and normal builds never contain it.

All variables are also listed in [setup.md](setup.md#3-environment-variables).

## 7. Operations

**Roll back** (point traffic at a previous revision; no rebuild):

```bash
gcloud run revisions list --service "$SERVICE" --region "$REGION"
gcloud run services update-traffic "$SERVICE" --region "$REGION" --to-revisions REVISION_NAME=100
# back to the newest revision:
gcloud run services update-traffic "$SERVICE" --region "$REGION" --to-latest
```

**Logs:**

```bash
gcloud run services logs read "$SERVICE" --region "$REGION" --limit 100
```

(Live tail needs the `beta` component: `gcloud beta run services logs tail "$SERVICE" --region "$REGION"`; TODO: verify.)

**Update a secret** (adds a new version; the running revision keeps the old value until a new revision starts):

```bash
read -rs -p "New value: " V && echo
printf '%s' "$V" | gcloud secrets versions add OPENAI_API_KEY --data-file=-
unset V
gcloud run services update "$SERVICE" --region "$REGION" --update-secrets OPENAI_API_KEY=OPENAI_API_KEY:latest
```

**Redeploy new code:** repeat section 3 with the new git SHA, then (Stage 2.5 did this once for Cloud Run and once with `vercel deploy --prod` for the frontend):

```bash
gcloud run deploy "$SERVICE" --region "$REGION" --image "$IMAGE"
```

Other settings (env vars, secrets, service account, scaling) are kept from the previous revision.

## 8. Backups

MongoDB Atlas Free (M0) clusters have no automatic backups. Atlas offers an optional paid daily-snapshot add-on for Free clusters that is in private preview (see [Atlas free cluster backup](https://www.mongodb.com/docs/atlas/backup/cloud-backup/free-cluster-backup/)); it is not enabled here. Treat the user data as the only data that cannot be rebuilt, and back it up by hand.

Reference data (`trails`, `trail_locations`, `trail_geometry`, `trail_centroids`, `trailheads`) is restorable from the pipeline or from a local dump, as described in section 5 and in [data-pipeline.md](data-pipeline.md). User data is not: `users`, `reviews`, `ai_feedback`, `ai_access_requests` (and `conditions`, `itineraries`, `feedback`).

Weekly manual steps:

1. Sign in to `/admin` as an admin, open **Export backup** and download the JSON. It contains `users`, `reviews`, `ai_feedback` and `ai_access_requests`, with names and emails. Store it privately (an encrypted disk or a private drive) and never commit it.
2. Optional, from a trusted machine with `mongodump` installed, a full dump of the app database:

```bash
mongodump --uri "$ATLAS_URI" --db trailblaze --out backups/$(date +%Y-%m-%d)
```

`ATLAS_URI` is the Atlas connection string (it holds a password: read it from your secret store, do not paste it into shared logs). Free clusters cannot dump the `admin` database, so dump only `trailblaze` as above. `backups/` is in `.gitignore`; keep it that way.

## 9. Known limits

- Resolved in Stage 2.6: USFS ids (trail-number ids; old `usfs:n-<slug>` ids resolve through `legacy_trail_ids`) and the OSM backfill. 11 of 1,040 OSM trails still have no coordinates.
- GREYROCK's manager was wrong in the source data; it is fixed in Stage 4.5a (Arapaho & Roosevelt NF, from the forest boundary polygons). 190 reviews and 18 conditions have no `trail_id` (name matches no trail).
- USFS routes are fetched on demand from the USFS service. They returned 502 while it was down (Stage 2) and work again as of 2026-12-22 21:20 UTC. If USFS goes down again, the backend returns 502 "Route service unavailable" gracefully.
- Resolved in Stage 2.5: response compression (gzip, 198 KB for `/featured`) and Artifact Registry image accumulation (cleanup policy keeps 2).
- Vercel is not connected to the GitHub repo, so pushes do not deploy (section 6).
- A new Cloud Run service got a service-level max of 3 even with `--max-instances 2`; fix in section 4.
- Python dependencies in `requirements-deploy.txt` are pinned with `==` (top-level packages only; transitive dependencies still resolve at build time).
- The image is 771 MB on disk (175 MB content size, about 178 MiB compressed in Artifact Registry), mostly Python packages and the FAISS index. Cold start before Stage 2.5: 24.3 s and 21.5 s; after the lazy AI stack: 7.2 s (measured 2026-12-22 21:16 UTC, revision 00003) (5.9 s from "Starting new instance" to "Started server process", then 0.8 s app startup; the trail list answered 0.32 s later). A smaller image could cut it further; `--min-instances 1` removes it but costs money.
- The Cloud Run service is public. Only the AI routes, reviews, condition reports and account routes require a Firebase sign-in (the AI routes also need approved AI access and a per-user daily quota); other reads are open. Rate limits exist (see "Rate limits") but per-IP limits are best-effort: with `PROXY_SHARED_SECRET` set on both Cloud Run and Vercel, the backend ignores forwarded-IP headers that do not come through the Vercel proxy (it uses the rightmost `x-forwarded-for` instead), but a direct caller still gets a per-IP bucket for their real address; the global daily caps (`LLM_DAILY_CAP`, `LLM_AUTO_DAILY_CAP`) are the hard bound on OpenAI spend.
- Per-minute limits are in memory per instance (max 2), so best-effort.
- A failed AI init stays failed until the instance restarts.
- Fixed in Stage 3: opening a trail calls `/api/trails/narrate` once (the old `TrailDetail` fired it twice). Revision 00004 is called by the old frontend that still did; the new frontend sends one narrate request per open (measured 2026-12-23: 1).
- The AI warm-up only gets CPU while a request is in flight (request-based billing), so the first chat after a cold start completes it (about 20 s instead of 8 s). Since Stage 2.6 the frontend calls `/api/warmup` on page load to hide this (numbers in the Live deployment table). After a CPU-heavy first chat, autoscaling may start the second instance, which is then cold too (max 2).
- Atlas M0 limits: 512 MB storage, shared CPU, limited connections and throughput.
