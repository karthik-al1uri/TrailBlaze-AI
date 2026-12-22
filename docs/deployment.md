# TrailBlaze AI: Deployment

Target: backend on Google Cloud Run, database on MongoDB Atlas (M0), frontend on Vercel. Every command below is written to be copied as is; none of them has been run (TODO: verify on first deployment). Items marked **TODO: verify** could not be confirmed from the repository.

**State on 2026-12-22:** the frontend is hosted on Vercel at https://trail-blaze-ai.vercel.app. `/api/*` returned 502 when last checked (2026-12-19) because the old AWS ECS backend is gone (its files are in git history: `git show 26a7b29^:.github/workflows/deploy-ecs.yml`). The AWS resources and `AWS_*` GitHub secrets were not touched by the cleanup; shutting them down is a manual step (TODO: verify their state).

## 1. Overview and prerequisites

```
Browser -> Vercel (Next.js) --rewrite /api/*--> Cloud Run (FastAPI + FAISS) --> Atlas M0 (trailblaze db)
                                                           \--> OpenAI, OpenRouteService, NPS APIs
```

You need:

- `gcloud` CLI, logged in (`gcloud auth login`), with billing enabled on project `trailblaze-ai-518501`.
- Docker (only for the local-build variant) and `git`.
- `mongodump`/`mongorestore` (MongoDB Database Tools) on the machine that runs the restore.
- An Atlas account and a Vercel account.

**Costs and approval.** Cloud Run (scale to zero), Secret Manager (a few secrets), Artifact Registry (one ~777 MB image, small storage fee) and Cloud Build (free tier minutes) are low cost but not free. Per CLAUDE.md, no paid cloud action is run without the owner's OK. Settings that cost money (`--min-instances 1`, VPC connector, Cloud NAT) are called out below.

```bash
export PROJECT=trailblaze-ai-518501
export REGION=us-central1
export SERVICE=trailblaze-backend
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

Repeat for `OPENAI_API_KEY`, `ORS_API_KEY`, `NPS_API_KEY` (replace the name in the prompt and in `secrets create`). Never use `--data-file=/path` pointing at the repo `.env`, and never paste values into commands. Create `MONGO_URI` once Atlas exists (section 5), then run the IAM loop above.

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
gcloud builds submit . --tag "$IMAGE"
```

**Option B: local Docker.** On Apple Silicon the image must be `linux/amd64` or Cloud Run will fail to start it:

```bash
gcloud auth configure-docker "${REGION}-docker.pkg.dev"
docker build --platform linux/amd64 -t "$IMAGE" .
docker push "$IMAGE"
```

Local check before pushing (measured 2026-12-22, native build): see "Local container check" below.

### Local container check (2026-12-22)

`docker build -t trailblaze-backend:local .` took about 29 s (warm base image). Image: 777 MB on disk, 176 MB content size. Run on the compose network (`--network trailblaze_default`, `MONGO_URI=mongodb://mongo:27017`, `PORT=8080`): `/health` returned 200 about 1.5 s after `docker run` with `{"mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}`. `POST /api/chat` "trails near Leadville" returned 200 in about 8 s. The process runs as `appuser` (uid 10001). `/health` returns 503 with status `degraded` when MongoDB is unreachable or the index is not loaded. The index and graph load only when `OPENAI_API_KEY` is set (they need an OpenAI client), so a container started without the key reports `"index":{"loaded":false}` and 503.

## 4. Deploy to Cloud Run

Do section 5 (Atlas) first so `MONGO_URI` exists. `CORS_ORIGINS` is comma-separated; at first deploy use the current Vercel domain and update it in section 6 if you get a new one.

```bash
gcloud run deploy "$SERVICE" \
  --image "$IMAGE" \
  --region "$REGION" \
  --service-account "${SA}@${PROJECT}.iam.gserviceaccount.com" \
  --port 8080 \
  --memory 1Gi \
  --cpu 1 \
  --concurrency 20 \
  --min-instances 0 \
  --max-instances 2 \
  --timeout 60 \
  --allow-unauthenticated \
  --set-env-vars "MONGO_DB_NAME=trailblaze,CORS_ORIGINS=https://trail-blaze-ai.vercel.app" \
  --set-secrets "MONGO_URI=MONGO_URI:latest,OPENAI_API_KEY=OPENAI_API_KEY:latest,ORS_API_KEY=ORS_API_KEY:latest,NPS_API_KEY=NPS_API_KEY:latest"
```

Why these values:

- `--memory 1Gi`: the process loads the 35 MB FAISS index plus a 2.2 MB docstore, the LangGraph pipeline and Python libraries. Memory use was not measured (TODO: verify with `docker stats` or Cloud Run metrics); 512Mi may be enough, 1Gi leaves headroom. Do not go below 512Mi.
- `--concurrency 20`: chat requests spend most of their time waiting on OpenAI (about 8 s for one measured chat), so one instance can overlap several. Not load-tested (TODO: verify).
- `--min-instances 0`: scale to zero costs nothing idle, but the first request after idle pays a cold start (about 1.5 s to a healthy `/health` locally, more on Cloud Run for image pull). `--min-instances 1` removes it and costs money continuously; owner decision.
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

1. Atlas: cluster `trailblaze-m0` (M0 free tier).
2. Database Access: create a user with a long random password and the `readWrite` role on database `trailblaze` only.
3. Connection string form: `mongodb+srv://<user>:<password>@<cluster-host>/?retryWrites=true&w=majority`, with `<cluster-host>` copied from the Atlas "Connect" dialog (TODO: verify). Store it as the `MONGO_URI` secret (section 2). The backend reads the database name from `MONGO_DB_NAME`.

### Preferred: dump the local db and restore into Atlas

Collections the backend reads and writes (found by grep in `backend/` and `ai/`): `trails`, `trail_locations`, `trail_geometry`, `trail_centroids`, `trailheads`, `reviews`, `conditions`, `trail_photos`, `itineraries`, plus `sessions` and `chat_history`. The last two are test and chat junk locally (403 and 638 documents); the app recreates them on first use, so do not copy them.

Local sizes (read-only `collStats` on the local `trailblaze` db, 2026-12-22):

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

Estimate: about 13.5 MB of data, about 13 MB on disk including indexes (storage plus index size from `collStats`), and less in the compressed dump. This is far below the M0 limit of 512 MB.

Dump from the local container (no local `mongodump` install needed), to a gzip archive on the host. The archive goes in your home directory, outside the repo, so it cannot be committed:

```bash
docker exec trailblaze-mongo-1 mongodump --db trailblaze \
  --excludeCollection sessions --excludeCollection chat_history \
  --archive --gzip > "$HOME/trailblaze-dump.archive.gz"
```

Restore into Atlas. Read the URI with a hidden prompt into a shell variable, so the password is never typed on the command line or saved in shell history (it is still passed to `mongorestore` as `--uri`, see the note below). The local `itineraries` collection also holds a few itineraries created by local test runs; review or drop them first if you don't want them in Atlas.

```bash
read -rs -p "Atlas MONGO_URI: " ATLAS_URI && echo
mongorestore --uri "$ATLAS_URI" --gzip --archive="$HOME/trailblaze-dump.archive.gz" \
  --nsInclude 'trailblaze.trails' \
  --nsInclude 'trailblaze.trail_locations' \
  --nsInclude 'trailblaze.trail_geometry' \
  --nsInclude 'trailblaze.trail_centroids' \
  --nsInclude 'trailblaze.trailheads' \
  --nsInclude 'trailblaze.reviews' \
  --nsInclude 'trailblaze.conditions' \
  --nsInclude 'trailblaze.trail_photos' \
  --nsInclude 'trailblaze.itineraries'
unset ATLAS_URI
```

(The URI still appears briefly in the process list while `mongorestore` runs; run this on a machine you trust. TODO: verify that `mongorestore` is happy with an `mongodb+srv` URI plus `--archive`; it is documented to be.) This command writes to a remote database and needs the owner's OK. When done, `rm "$HOME/trailblaze-dump.archive.gz"`.

Verify counts (expect `trails` 5,714; `trail_locations` 5,222; `trail_geometry` 1,432; `trail_centroids` 22,956; `trailheads` 2,000):

```bash
mongosh "$ATLAS_URI" --quiet --eval 'db.getSiblingDB("trailblaze").getCollectionNames().forEach(n => print(n, db.getSiblingDB("trailblaze")[n].countDocuments()))'
```

(Set `ATLAS_URI` again with the prompt above if you unset it. TODO: verify `mongosh` is installed.) Then `/health` and the chat test in section 4 are the end-to-end check.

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

The M0 tier does not support VPC peering or Private Link. Recommendation: the owner decides. For a free hobby deployment, `0.0.0.0/0` with a strong dedicated user is the pragmatic choice; choose the static IP if the data or budget justifies it. Whichever you pick, also allow your own IP temporarily for the restore.

## 6. Frontend on Vercel and the CORS round trip

1. Vercel project (existing `trail-blaze-ai`): Settings > General > Root Directory = `frontend/nextjs-app`. There is no Vercel config file in the repo (TODO: verify the current root directory, build settings and whether pushes to `main` deploy automatically).
2. Environment variables (Settings > Environment Variables, Production and Preview):
   - `NEXT_PUBLIC_API_BASE_URL` = the Cloud Run URL (`echo "$URL"`), no trailing slash. `frontend/nextjs-app/next.config.ts` rewrites `/api/:path*` to `${NEXT_PUBLIC_API_BASE_URL}/api/:path*`; without it the rewrite falls back to `http://localhost:8000`. It is read at build time, so **redeploy** after changing it.
   - Optional: `NEXT_PUBLIC_MAPBOX_TOKEN` for the trail map (`src/components/TrailMap.tsx`).
3. Redeploy the frontend (Vercel dashboard > Deployments > Redeploy, or push to the connected branch).
4. Set the backend `CORS_ORIGINS` to the Vercel domain(s), comma-separated, and redeploy the backend. The deployed frontend calls the backend through the Vercel rewrite (server-side), so CORS is only needed for direct browser calls to the Cloud Run URL, but set it anyway:

```bash
gcloud run services update "$SERVICE" --region "$REGION" \
  --update-env-vars "^@^CORS_ORIGINS=https://trail-blaze-ai.vercel.app,https://<your-preview-or-custom-domain>"
```

The `^@^` prefix changes the list delimiter to `@` so the comma inside the value is not split. Replace the placeholder (TODO: verify the exact domains).

5. Check: open https://trail-blaze-ai.vercel.app, and `curl -s https://trail-blaze-ai.vercel.app/api/trails/featured` should return JSON, not 502.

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

- USFS and OSM data are still pending in the production data set; see [progress/stage-1.md](progress/stage-1.md) (written by the manager; the file does not exist yet).
- Python dependencies in `requirements-deploy.txt` are pinned with `==` (top-level packages only; transitive dependencies still resolve at build time).
- The image is 777 MB (176 MB content size), mostly Python packages and the FAISS index; the first cold start on a new instance includes the image pull.
- No rate limiting or authentication on the public API; every chat spends OpenAI credit.
- Atlas M0 limits: 512 MB storage, shared CPU, limited connections and throughput.
