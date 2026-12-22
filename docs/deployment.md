# TrailBlaze AI: Deployment

Target: backend on Google Cloud Run, database on MongoDB Atlas (M0), frontend on Vercel. The commands below were run for the deployment on 2026-12-22, with the deviations noted in each section. Items marked **TODO: verify** could not be confirmed.

**State on 2026-12-22:** the app is live. Frontend: https://trailblaze-ai-theta.vercel.app (new Vercel project `trailblaze-ai`). Backend: https://trailblaze-api-901026873073.us-central1.run.app (Cloud Run service `trailblaze-api`). The old AWS ECS backend is gone (its files are in git history: `git show 26a7b29^:.github/workflows/deploy-ecs.yml`). The AWS resources and `AWS_*` GitHub secrets were not touched; shutting them down is a manual step (TODO: verify their state). The old Vercel project behind https://trail-blaze-ai.vercel.app is in another Vercel team and was not touched. It is still connected to this GitHub repo (it posts PR preview checks and builds production from `main`), and it still serves the old frontend; disconnecting or deleting it is an owner step.

## Live deployment (2026-12-22)

| Item | Value |
|---|---|
| Frontend URL | https://trailblaze-ai-theta.vercel.app (alias: https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app) |
| Backend URL | https://trailblaze-api-901026873073.us-central1.run.app |
| GCP project / region | `trailblaze-ai-518501` / `us-central1` |
| Image | `us-central1-docker.pkg.dev/trailblaze-ai-518501/trailblaze/trailblaze-api:ce86b3a`, built with Cloud Build in 2 min 16 s |
| Image size | 186,153,380 bytes in Artifact Registry (about 178 MiB compressed) |
| Runtime service account | `trailblaze-run` (secretAccessor on the 4 secrets) |
| Cloud Run settings | 1 vCPU, 1Gi, concurrency 20, timeout 60 s, min instances 0, max 2 (revision and service level), request-based billing (`--cpu-throttling`), startup CPU boost on (default), unauthenticated, ingress all |
| Memory use | 0.06 to 0.29 of 1Gi (peak about 290 MB) in Cloud Monitoring during the smoke test |
| Cold start (end to end) | 24.3 s to the first `/health` 200 after scale to zero (measured 2026-12-22 19:32 UTC): about 21.6 s from "Starting new instance" to uvicorn's "Started server process" (container start, image load, Python imports), then 2.4 s of app startup (index, MongoDB, graph). Requests right after: 0.14–0.20 s |
| Uvicorn startup | 2.4–3 s from "Waiting for application startup" to ready (Cloud Run logs) |
| Warm latency (backend direct, median of 5) | `/health` 0.14 s; `/api/trails?page_size=20` 0.17 s; via Vercel `/api/trails` about 0.25 s |
| Chat latency | 7.4 to 8.6 s per request (OpenAI bound); `/api/weather` 0.35 s |
| Atlas | M0 cluster, database `trailblaze`, 37,646 documents restored (section 5) |

Smoke test (live, 2026-12-22):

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
| Cloud Run internet egress | 1 GiB per month from North America (TODO: verify) | `/api/trails/featured` is 2.67 MB uncompressed, about 400 uncached calls (see section 8) |
| Artifact Registry | 0.5 GB | One image is about 0.18 GB. Old images pile up with each deploy. No cleanup policy is set (needs owner OK) |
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

Backend variables read in code (`backend/app/config.py`, `backend/app/routes/nps.py`): `MONGO_URI`, `MONGO_DB_NAME`, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `ORS_API_KEY`, `NPS_API_KEY`, `CORS_ORIGINS`, `DEBUG`.

- Secret Manager: `MONGO_URI` (the Atlas connection string), `OPENAI_API_KEY`, `ORS_API_KEY`, `NPS_API_KEY`.
- Plain environment variables: `MONGO_DB_NAME=trailblaze`, `CORS_ORIGINS=<Vercel URL(s)>`. `OPENAI_CHAT_MODEL` (default `gpt-4o-mini`), `OPENAI_EMBEDDING_MODEL` (default `text-embedding-3-small`) and `DEBUG` (default `false`) can stay at their defaults. Do not change the embedding model: the committed index uses 1536-dim `text-embedding-3-small` vectors.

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

This took 2 min 16 s on 2026-12-22 and produced the tag `ce86b3a`.

**Option B: local Docker.** On Apple Silicon the image must be `linux/amd64` or Cloud Run will fail to start it:

```bash
gcloud auth configure-docker "${REGION}-docker.pkg.dev"
docker build --platform linux/amd64 -t "$IMAGE" .
docker push "$IMAGE"
```

Local check before pushing (measured 2026-12-22, native build): see "Local container check" below.

### Local container check (2026-12-22)

`docker build -t trailblaze-backend:local .` took about 29 s (warm base image). Image after pinning the deploy dependencies: 771 MB on disk, 175 MB content size (Artifact Registry shows 186,153,380 bytes, about 178 MiB compressed). Run on the compose network (`--network trailblaze_default`, `MONGO_URI=mongodb://mongo:27017`, `PORT=8080`): `/health` returned 200 about 1.5 s after `docker run` with `{"mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}`. `POST /api/chat` "trails near Leadville" returned 200 in about 8 s. The process runs as `appuser` (uid 10001). `/health` returns 503 with status `degraded` when MongoDB is unreachable or the index is not loaded. The index and graph load only when `OPENAI_API_KEY` is set (they need an OpenAI client), so a container started without the key reports `"index":{"loaded":false}` and 503.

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
  --set-env-vars "^@^MONGO_DB_NAME=trailblaze@CORS_ORIGINS=https://trailblaze-ai-theta.vercel.app,https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app" \
  --set-secrets "MONGO_URI=MONGO_URI:latest,OPENAI_API_KEY=OPENAI_API_KEY:latest,ORS_API_KEY=ORS_API_KEY:latest,NPS_API_KEY=NPS_API_KEY:latest"

# service-level instance cap (see the note below)
gcloud run services update "$SERVICE" --region "$REGION" --max 2
```

(The `^@^` prefix changes the env var list delimiter to `@`, so the comma inside `CORS_ORIGINS` is not split. TODO: verify this exact `--set-env-vars` form; the 2026-12-22 deploy used the same CORS values.)

**Service-level max instances.** `--max-instances 2` is a per-revision setting. A new service still got a service-level maximum of 3 (annotation `run.googleapis.com/maxScale`). The `services update ... --max 2` step fixes it and does not create a new revision. Check it after a first deploy.

Why these values:

- `--memory 1Gi`: the process loads the 35 MB FAISS index plus a 2.2 MB docstore, the LangGraph pipeline and Python libraries. Cloud Monitoring showed memory utilization of 0.06 to 0.29 of 1Gi (peak about 290 MB) during the smoke test, so 1Gi has headroom. 512Mi would probably fit but was not tested (TODO: verify). Do not go below 512Mi.
- `--cpu-throttling`: request-based billing; CPU is only allocated while a request is being handled.
- `--concurrency 20`: chat requests spend most of their time waiting on OpenAI (about 8 s for one measured chat), so one instance can overlap several. Not load-tested (TODO: verify).
- `--min-instances 0`: scale to zero costs nothing idle, but the first request after idle pays a cold start (about 1.5 s to a healthy `/health` locally; about 3 s uvicorn startup on Cloud Run; end to end 24.3 s measured on 2026-12-22, see the Live deployment table). `--min-instances 1` removes it and costs money continuously; owner decision.
- `--max-instances 2`: caps cost and Atlas M0 connections.
- `--timeout 60`: chat answers take around 8 s; 60 s leaves room for slow OpenAI calls.
- `--allow-unauthenticated`: the Vercel rewrite calls the service without a Google identity token, so it must be public. Abuse protection (rate limits) is not implemented (TODO: verify).
- The `:latest` secret version is resolved when the revision starts; see section 7 for updating secrets.

Verify (the service URL is printed by the deploy, or fetch it):

```bash
export URL=$(gcloud run services describe "$SERVICE" --region "$REGION" --format='value(status.url)')

curl -s -i "$URL/health"
# expect: HTTP 200 {"mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}
# 503 "degraded" means MongoDB is unreachable (Atlas network access, wrong MONGO_URI) or the index did not load

curl -s -X POST "$URL/api/chat" \
  -H 'Content-Type: application/json' \
  -d '{"query":"Easy hikes near Leadville","language":"en"}'
```

Request body (`backend/app/models/chat.py`): `query` (1 to 1000 chars, required), `session_id` (optional string), `language` (`"en"` or `"es"`, default `"en"`). The response has `answer`, `route`, `trails_referenced`, `weather_context`, `session_id`, `quality_check`. If the answer looks like a canned "Royal Arch Trail" response, the live pipeline failed and the mock fallback answered; check the logs (section 7).

## 5. Atlas data load

The committed FAISS index (5,714 vectors) was built from the **local** database (`trails`, `trail_locations`, `trail_geometry`, `trail_centroids`; trail ids from `add_trail_ids`). Atlas must hold the same data, or retrieved `trail_id`s will not match the database.

### Create the cluster and user

An M0 cluster already existed for this project, so none was created on 2026-12-22. For a new setup:

1. Atlas: an M0 (free tier) cluster.
2. Database Access: create a user with a long random password and the `readWrite` role on database `trailblaze` only.
3. Connection string form: `mongodb+srv://<user>:<password>@<cluster-host>/?retryWrites=true&w=majority`, with `<cluster-host>` copied from the Atlas "Connect" dialog (TODO: verify). Store it as the `MONGO_URI` secret (section 2). The backend reads the database name from `MONGO_DB_NAME`.

### Preferred: dump the local db and restore into Atlas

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
- Optional: `NEXT_PUBLIC_MAPBOX_TOKEN` for the trail map (`src/components/TrailMap.tsx`). It is not set (optional).
- Production URL: https://trailblaze-ai-theta.vercel.app. Alias: https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app.

Set the backend `CORS_ORIGINS` to the Vercel domains, comma-separated. The deployed frontend calls the backend through the Vercel rewrite (server-side), so CORS is only needed for direct browser calls to the Cloud Run URL, but set it anyway:

```bash
gcloud run services update "$SERVICE" --region "$REGION" \
  --update-env-vars "^@^CORS_ORIGINS=https://trailblaze-ai-theta.vercel.app,https://trailblaze-ai-karthiks-projects-01d89a9d.vercel.app"
```

The `^@^` prefix changes the list delimiter to `@` so the comma inside the value is not split. Check: `curl -s https://trailblaze-ai-theta.vercel.app/api/trails/featured` should return JSON, not 502.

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

**Redeploy new code:** repeat section 3 with the new git SHA, then:

```bash
gcloud run deploy "$SERVICE" --region "$REGION" --image "$IMAGE"
```

Other settings (env vars, secrets, service account, scaling) are kept from the previous revision.

## 8. Known limits

- USFS and OSM data are still pending in the production data set; see [progress/stage-1.md](progress/stage-1.md).
- The USFS route endpoint returns 502 "Route service unavailable" while the upstream USFS service is down. The backend fails gracefully.
- The backend does not compress responses. `/api/trails/featured` is 2.67 MB uncompressed from Cloud Run (Vercel serves it to browsers brotli-compressed at 203 KB). Cloud Run's free egress is 1 GiB per month (TODO: verify), about 400 uncached `/featured` calls. Recommended follow-up: FastAPI `GZipMiddleware`.
- Artifact Registry keeps every pushed image (about 0.18 GB each; free tier 0.5 GB). Nothing deletes old ones, and no cleanup policy is set (needs owner OK).
- Vercel is not connected to the GitHub repo, so pushes do not deploy (section 6).
- A new Cloud Run service got a service-level max of 3 even with `--max-instances 2`; fix in section 4.
- Python dependencies in `requirements-deploy.txt` are pinned with `==` (top-level packages only; transitive dependencies still resolve at build time).
- The image is 771 MB on disk (175 MB content size, about 178 MiB compressed in Artifact Registry), mostly Python packages and the FAISS index. A cold start took 24.3 s end to end on 2026-12-22: about 21.6 s before uvicorn's "Started server process" (container start, image load, Python imports) and 2.4 s of app startup. Lazy imports of the AI stack or a smaller image could cut it; `--min-instances 1` removes it but costs money.
- No rate limiting or authentication on the public API; every chat spends OpenAI credit.
- Atlas M0 limits: 512 MB storage, shared CPU, limited connections and throughput.
