# TrailBlaze AI: Setup

How to install, configure, run and test TrailBlaze AI locally. For how the system works, see [architecture.md](architecture.md); for cloud deployment, see [deployment.md](deployment.md).

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Python | 3.11 | The Docker image uses `python:3.11-slim`; the December 2026 checks used Python 3.11. |
| Node.js | tested with 26.13 | `package.json` sets no `engines` field. Earlier docs said 18+ (TODO: verify the minimum). |
| MongoDB | Atlas, or local via `docker compose up -d --wait` | The backend will not start without a reachable MongoDB. The tests always use the local one. |
| Docker | with Compose | For the local MongoDB in `docker-compose.yml`. |
| OpenAI API key | | Needed for chat, the AI trail preview, itineraries and index rebuilds. Without it the AI routes answer HTTP 503 (`assistant_unavailable`) and the app shows "The assistant is unavailable right now"; browsing, maps and search still work. |

## 1. Get the code

```bash
git clone https://github.com/karthik-al1uri/TrailBlaze-AI.git
cd TrailBlaze-AI
```

All commands below run from the repository root unless noted.

## 2. Python environment

```bash
python3.11 -m venv .venv
source .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -r ai/requirements.txt -r backend/requirements.txt
```

`scripts/start.sh` activates `.venv` (or `venv`) automatically if it exists.

### Python dependencies

There are four requirements files. The two per-package files give minimum versions only; the deploy file is pinned:

| File | Used for | Notes |
|---|---|---|
| `ai/requirements.txt` | AI pipeline and its tests | LangChain, LangGraph, FAISS, OpenAI, pytest |
| `backend/requirements.txt` | FastAPI backend and its tests | FastAPI, Uvicorn, Motor/PyMongo, httpx, pytest-asyncio |
| `requirements-deploy.txt` | Docker image (`Dockerfile`) | union of the above minus test tools; top-level packages pinned with `==` (transitive dependencies still resolve at install time) |
| `requirements-dev.txt` | CI and local test runs | the deploy file plus `pytest` and `pytest-asyncio` |

Checked on 2026-12-19: installing `ai/` + `backend/` requirements together, or `requirements-deploy.txt` alone, gives no conflicts (`pip check` passes) and every shared package resolves to the same version.

Checked on 2026-12-21: a fresh virtual environment with only `requirements-deploy.txt` (plus `pytest` and `pytest-asyncio`) passes `pip check` and all of `backend/tests` and `ai/tests`, and contains no PyTorch.

## 3. Environment variables

There is exactly one env file: `.env` in the repository root. There is no template. Create it with one `KEY=value` line per variable in the table below (leave optional keys empty or omit them). The backend (`backend/app/config.py`), the maintenance scripts, the tests (`TEST_*` only) and the Next.js app (`frontend/nextjs-app/next.config.ts`) all read it. A variable already set in the environment always wins over the file. `.gitignore` excludes `.env` and `.env.*`; never commit it.

| Variable | Required | Used by |
|---|---|---|
| `OPENAI_API_KEY` | yes for chat, previews, itineraries and index rebuilds; `scripts/start.sh` refuses to start without it | `backend/app/config.py`, LangChain/OpenAI clients, `routes/narrate.py`, `routes/itineraries.py`, `ai/rag/rebuild_index.py`, `ai/run_demo.py` |
| `MONGO_URI` | yes (local default `mongodb://127.0.0.1:27017`, from `docker-compose.yml`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `data_engineering/connectors/mongo_loader.py`, `data_engineering/pipeline/sentiment_analyzer.py` |
| `ATLAS_MONGO_URI` | no; not read by code yet (kept for the Cloud Run deploy) | nothing |
| `ANTHROPIC_API_KEY` | no; not read by code yet | nothing |
| `MONGO_DB_NAME` | no (default `trailblaze`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py` |
| `CHAT_PROVIDER` | no (`openai` default, or `gemini`; needs `GEMINI_API_KEY`) | `ai/llm_config.py` |
| `CHAT_MODEL` | no (default `gpt-6-luna` for openai). Rollback until Jan 13, 2027: `CHAT_MODEL=gpt-4o-mini` (OpenAI shuts gpt-4o-mini down on Jan 14, 2027) | `ai/llm_config.py`, used by `ai/langgraph/agents.py`, `routes/narrate.py`, `routes/itineraries.py` |
| `OPENAI_CHAT_MODEL` | no; legacy fallback, read only when `CHAT_MODEL` is unset and the provider is openai | `ai/llm_config.py` |
| `CHAT_FALLBACK_PROVIDER`, `CHAT_FALLBACK_MODEL`, `CHAT_FALLBACK_TIMEOUT_S` | no; automatic fallback model, off unless `CHAT_FALLBACK_MODEL` is set (provider defaults to `openai`, timeout to 6 s) | `ai/llm_config.py` |
| `OPENAI_EMBEDDING_MODEL` | no (default `text-embedding-3-small`; must match the model used to build `ai/index/`) | `backend/app/services/ai_service.py`, `ai/rag/rebuild_index.py`, `ai/vector_store/faiss_store.py` |
| `NPS_API_KEY` | no (without it the park alerts endpoint returns an error message, and the photo batch skips NPS photos) | `backend/app/routes/nps.py`, `data_engineering/quality/photos_step.py` |
| `MAPILLARY_TOKEN` | no (read-only token; without it the photo batch skips Mapillary images) | `data_engineering/quality/photos_step.py` only |
| `ORS_API_KEY` | no (without it a circle approximation is used for drive time) | `backend/app/routes/isochrone.py` |
| `UNSPLASH_ACCESS_KEY` | no (legacy photo cache; the Stage 4.5a photo batch does not use it) | `backend/scripts/cache_trail_photos.py` only |
| `EXPECTED_INDEX_VECTORS` | no (whole number; the vector count the deep health check expects, default: the index's own document count; set it in production, see [deployment.md](deployment.md#health-states)) | `backend/app/routes/health.py` (`/api/health/deep`) |
| `CORS_ORIGINS` | no (default `http://localhost:3000`, comma-separated) | `backend/app/config.py` |
| `DEBUG` | no (default `false`) | `backend/app/config.py` |
| `NEXT_PUBLIC_API_BASE_URL` | no (default `http://localhost:8000`) | `frontend/nextjs-app/next.config.ts` (`/api/*` rewrite) |
| `NEXT_PUBLIC_APP_VERSION` | no (default: package version plus the short git SHA; shown in the Me tab and sent with error reports) | `frontend/nextjs-app/next.config.ts` |
| `RATE_LIMIT_ENABLED` | no (default `true`; only `false` disables the limits) | `backend/app/services/rate_limit.py` |
| `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_PER_DAY` | no (default 10 and 100 per IP) for `POST /api/chat` and `POST /api/itineraries/generate` | `backend/app/config.py` |
| `RATE_LIMIT_AUTO_PER_MINUTE`, `RATE_LIMIT_AUTO_PER_DAY` | no (default 30 and 300 per IP) for `POST /api/trails/narrate` and `GET /api/trails/similar/{ref}` | `backend/app/config.py` |
| `LLM_DAILY_CAP` | no (default 1000 AI requests per UTC day, all clients together) | `backend/app/config.py` |
| `LLM_AUTO_DAILY_CAP` | no (default 300 signed-out narrate/similar requests per UTC day; also counted in `LLM_DAILY_CAP`; signed-in callers are not counted or refused by it) | `backend/app/config.py` |
| `RATE_LIMIT_MAX_INSTANCES` | no (default 2, the Cloud Run max instances). While MongoDB is failing, each process enforces the daily caps divided by this number | `backend/app/config.py` |
| `PROXY_SHARED_SECRET` | no (default empty). Same value on the backend and on the Vercel project (server env). When set, the backend trusts `x-vercel-forwarded-for` only on requests that carry `x-tb-proxy` with this value (added by `frontend/nextjs-app/src/middleware.ts`), and otherwise uses the rightmost `x-forwarded-for`. Leave empty in dev and CI | `backend/app/config.py`, `backend/app/services/rate_limit.py`, `frontend/nextjs-app/src/middleware.ts` |
| `AI_PIPELINE_WORKERS` | no (default 16 threads for non-streamed chat runs; about the Cloud Run concurrency of 20) | `backend/app/services/ai_service.py` |
| `CLIENT_ERRORS_PER_MINUTE`, `CLIENT_ERRORS_PER_DAY` | no (default 20 and 200 per IP) for `POST /api/client-errors` | `backend/app/config.py` |
| `FEEDBACK_PER_MINUTE`, `FEEDBACK_PER_DAY` | no (default 5 and 20 per IP) for `POST /api/feedback` | `backend/app/config.py` |
| `FIREBASE_PROJECT_ID` | no (the code has a default project id; set it to your own Firebase project). Used to verify ID tokens (audience and issuer) | `backend/app/config.py`, `backend/app/services/auth.py` |
| `ADMIN_EMAILS` | no (default empty, so nobody is an admin). Comma-separated, case-insensitive Google emails allowed into `/admin`; the token must also have a verified email | `backend/app/config.py` |
| `USER_AI_DAILY_QUOTA` | no (default 30 AI requests per user per UTC day, for Ask AI and the itinerary builder) | `backend/app/config.py` |
| `SHOW_SAMPLE_REVIEWS` | no (default `false`; `true` also shows seeded sample reviews, for development only) | `backend/app/config.py` |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, `NEXT_PUBLIC_FIREBASE_APP_ID` | needed for sign-in (the public web config of your Firebase web app; not secrets). Without them the sign-in button cannot work | `frontend/nextjs-app/src/lib/firebaseClient.ts` (read from the root `.env` locally) |
| `TEST_MONGO_URI` | no (default `mongodb://127.0.0.1:27017`; must be localhost) | `backend/conftest.py` |
| `TEST_MONGO_DB_NAME` | no (default `trailblaze_test`) | `backend/conftest.py` |


### Sign-in (Firebase) for local development

Accounts use Firebase Auth with the Google provider only. In the Firebase console, enable the Google sign-in provider, register a web app, and copy its public web config into the four `NEXT_PUBLIC_FIREBASE_*` variables. Under Authentication > Settings > Authorized domains, make sure `localhost` is listed (and every other domain that shows the sign-in popup: the production domain, and each Vercel preview URL, which is added individually). The backend needs no credentials for this: it checks ID tokens against Google's public certificates, so only `FIREBASE_PROJECT_ID` matters. To open `/admin`, put your own Google email in `ADMIN_EMAILS` (for example `ADMIN_EMAILS=you@example.com`); to use Ask AI, request AI access in the app and approve it yourself in `/admin` under Access requests (or Users).

## 4. Frontend dependencies

```bash
cd frontend/nextjs-app
npm ci          # installs exactly what package-lock.json lists
cd ../..
```

`npm audit` reports 0 vulnerabilities (checked 2026-12-23; the `next` upgrade in commit `8e0b2c3` fixed the 6 reported on 2026-12-19).

## 5. FAISS index

The index is committed in `ai/index/` (`index.faiss`, 35 MB, and `index.pkl`, 2.4 MB), so a fresh clone can run chat without rebuilding. Check it:

```bash
python -c "import faiss; print(faiss.read_index('ai/index/index.faiss').ntotal)"   # 5630
```

To rebuild it from the `trails` collection (needs `MONGO_URI` and `OPENAI_API_KEY`; makes embedding API calls for every trail):

```bash
python -m ai.rag.rebuild_index                 # full rebuild
python -m ai.rag.rebuild_index --source NPS    # embed one source and merge into the existing index
```

It prints, among other lines: `Loading trails from MongoDB...`, `Generating embeddings in batches of 100...`, `Saving index to ai/index/...`, a per-source breakdown, and `FAISS rebuild complete. AI chat now covers all N trails.`

The rebuild applies the data-quality corrections from `trail_metrics` (managers, regions, mapped lengths, computed elevation gain) and leaves out trails without a believable Colorado location, so run the data-quality batch first (below); `--dry-run` shows what would change without embedding calls. The committed index has 5,630 vectors (the 5,714 trails minus 84 excluded), built on 2027-01-01. After a rebuild, set `EXPECTED_INDEX_VECTORS` in production to the new vector count.

## 6. Optional data scripts

These write to MongoDB. Details are in [data-pipeline.md](data-pipeline.md).

```bash
python -m backend.scripts.cache_trail_centroids         # trail_centroids from COTREX (map pins, nearby)
python -m backend.scripts.cache_trail_photos --dry-run  # legacy: preview; drop --dry-run to cache Unsplash photos
python -m backend.scripts.cache_wildlife_alerts         # bear/lion/moose alerts on map pins (--max-trails N)
python -m backend.scripts.seed_reviews                  # sample reviews
python -m backend.scripts.seed_conditions               # sample condition reports
```

The Stage 4.5a data-quality batch (cleaned routes, mapped lengths, computed elevation gain, bad-data flags, photos) is one command. It needs network access to OpenTopoData, Wikimedia, Mapillary (`MAPILLARY_TOKEN`) and NPS (`NPS_API_KEY`), writes only new collections, and can be stopped and re-run:

```bash
python -m data_engineering.quality.run --steps geometry,lengths,bad_data,elevation,photos   # any subset
```

The elevation step stops at its daily budget (950 OpenTopoData calls), so the full run takes several days. Mapillary photo links expire after about 4 weeks: re-run `--steps photos` before then. Details are in [data-pipeline.md](data-pipeline.md#data-quality-batch-stage-45a).

An earlier doc said the photo cache takes about 2 minutes (TODO: verify).

## 7. Start the app

### Quick start

```bash
bash scripts/start.sh
```

The script `cd`s to the repository root, checks that `.env` exists and sets `MONGO_URI` and `OPENAI_API_KEY`, activates `.venv`, **kills whatever is listening on ports 8000 and 3000**, starts the backend and frontend, waits for each to respond (30 s and 45 s), and writes logs to `logs/backend.log` and `logs/frontend.log`. Press `Ctrl+C` to stop both.

```bash
bash scripts/stop.sh    # stops whatever is listening on ports 8000 and 3000
```

### Manual start

```bash
# Backend (from the repository root)
source .venv/bin/activate
PYTHONPATH=. uvicorn backend.app.main:app --host 0.0.0.0 --port 8000

# Frontend (second terminal)
cd frontend/nextjs-app
npm run dev            # development server on :3000
# or, for what runs in production:
npm run build && npm run start
# for the e2e tests use `npm run build:e2e && npm run start` instead
```

Open http://localhost:3000. API docs (Swagger) are at http://localhost:8000/docs.

## 8. Check that it works

| Check | Command | Expected |
|---|---|---|
| Backend health | `curl http://localhost:8000/health` | HTTP 200 and `{"status":"healthy","app":"TrailBlaze AI","version":"0.1.0","mongo":"ok","index":{"loaded":true,"vectors":5630,"state":"ready"},"graph":true}`. `"status":"starting"` (still 200) while the AI stack loads; HTTP 503 `"degraded"` when MongoDB is down or the AI failed to start. |
| Frontend | open http://localhost:3000 | the Explore home (search box, quick chips, region cards, Featured trails) beside the Colorado map |
| Trail search | `curl "http://localhost:8000/api/trails/search/Bear?page_size=3"` | JSON with trails |
| Chat | open Ask AI and ask a question | an answer with trail chips; if the AI is down you get "The assistant is unavailable right now" with Retry (HTTP 503), never a made-up answer |
| API docs | open http://localhost:8000/docs | interactive OpenAPI page |

## 9. Run the tests

The backend tests read and write MongoDB, so they only ever use a **local** database: the one in `docker-compose.yml`. They take its address from the test-only setting `TEST_MONGO_URI` (default `mongodb://127.0.0.1:27017`), from the environment or the `TEST_*` keys of the root `.env`, and never from `MONGO_URI`. `backend/conftest.py` refuses any non-local host, and it ignores a `MONGO_URI` in your shell.

```bash
docker compose up -d --wait                 # local MongoDB 7.0 on 127.0.0.1:27017

# The test database (trailblaze_test) is seeded automatically on first run.
pytest ai/tests backend/tests data_engineering/tests
```

Optional settings: `TEST_MONGO_URI` (must point at localhost) and `TEST_MONGO_DB_NAME` (default `trailblaze_test`, also read from the root `.env`). The test database is seeded automatically from the CI seed when its `trails` collection is empty, so tests never write to the dev database `trailblaze`.

Database precedence: a `MONGO_DB_NAME` exported in the environment that ends in `_ci` or `_test` wins over anything in `.env`. If `TEST_MONGO_DB_NAME` is also exported and differs, the run fails. A `MONGO_DB_NAME` with any other name is ignored. A resolved name that does not end in `_test` or `_ci` (for example `trailblaze`) is refused unless `TRAILBLAZE_TESTS_ALLOW_DEV_DB=1` is exported; with that opt-in the database is used as is and not seeded.

### Offline runs (what CI uses)

Tests that call a live public API or OpenAI are marked `live` (`pytest.ini`). Every other backend test runs with a fake chat model, fake embeddings and fake weather/geocoding (`backend/conftest.py`), so no OpenAI key or internet is needed. Backend tests use a small seeded database instead of the full dataset:

```bash
export TRAILBLAZE_OFFLINE_TESTS=1   # block non-local network access in non-live tests
docker compose up -d --wait
python -m pytest ai/tests data_engineering/tests -m "not live" -q
MONGO_DB_NAME=trailblaze_ci python -m backend.tests.fixtures.seed_ci
MONGO_DB_NAME=trailblaze_ci python -m pytest backend/tests -m "not live" -q
```

`seed_ci` loads `backend/tests/fixtures/ci_seed.json` (31 real trails from COTREX, USFS, OSM and NPS, plus locations, trailheads, reviews and conditions). It refuses to run unless `MONGO_DB_NAME` ends in `_ci` or `_test` and the URI is local. With `TRAILBLAZE_OFFLINE_TESTS=1` (set by CI), any non-`live` test that connects to a non-local host fails with a clear error (`conftest.py` at the repo root). Run `pytest ... -m live` to exercise only the live tests (needs a valid `OPENAI_API_KEY` and internet).

Test counts (2026-12-23): 329 Python tests in total, 5 marked `live` (3 COTREX, 1 OpenAI chat, 1 guard check) and 324 offline (123 in `ai` + `data_engineering`, 201 in `backend`).

### End-to-end tests

The Playwright suite in `frontend/nextjs-app/e2e/` drives the real app in **system Google Chrome** (`channel: "chrome"`). It never downloads a browser: do not run `playwright install`; set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` if a tool tries. It runs every spec at two viewports (desktop 1440 x 900, mobile 390 x 844) and includes an axe-core sweep (0 critical and 0 serious violations on every screen, light and dark).

It needs the backend on :8000 and the e2e build of the frontend on :3000 (the specs use real trail data from the backend and mock the AI routes, weather, tiles and elevation, so no OpenAI call or public API is made):

```bash
docker compose up -d --wait
PYTHONPATH=. uvicorn backend.app.main:app --port 8000      # terminal 1, repository root
cd frontend/nextjs-app
npm run build:e2e && npm run start                          # terminal 2 (e2e build, see below)
npm run e2e          # terminal 3: every spec, both viewports (440 tests)
npm run e2e:ci       # the @ci subset that CI runs (330 tests)
npm run e2e:crawl    # opens 200 trails (fixed seed) on the desktop project, about 4 minutes, needs the full dev database
npm run shots        # screenshots; set SHOTS_DIR=<folder> (skipped without it)
```

- The signed-in and admin specs use a test-only sign-in hook. It is compiled in only by `npm run build:e2e` (which sets `NEXT_PUBLIC_E2E_AUTH=1`); the normal `npm run build` and Vercel builds never contain it. Build with `npm run build:e2e` before `npm run start` for e2e; a normal build leaves those specs without a way to sign in.
- `e2e/fixtures.ts` is imported by every spec: it answers `POST /api/client-errors` with 204 and `POST /api/feedback` with 201 before anything else, so no test writes error reports or feedback to the database.
- `e2e/mocks.ts` holds the shared mocks (narrate, similar, chat, elevation, weather, tiles). Point the suite at another server with `E2E_BASE_URL`.
- Without the full database, only the `@ci` subset is meant to pass; it also runs against the small seeded `trailblaze_ci` database that CI uses.
- Test and report output goes to `frontend/nextjs-app/test-results/` and `playwright-report/` (both git-ignored).

### CI

`.github/workflows/ci.yml` runs on every pull request and push (read-only token, no secrets, one run per ref). Job `python` starts a `mongo:7.0` service, installs `requirements-dev.txt` (Python 3.11), then runs the offline commands above: `ai` + `data_engineering` tests, `seed_ci`, and the `backend` tests against `trailblaze_ci`. Job `frontend` (Node 22, in `frontend/nextjs-app`) runs `npm ci`, `npm run lint`, a grep guard that fails on arbitrary `z-[...]` or `text-[...]` values in `src`, and `npm run build`. Job `e2e` seeds `trailblaze_ci`, starts the backend and the e2e build of the frontend (`npm run build:e2e`), and runs `npm run e2e:ci` in the preinstalled Google Chrome (the Playwright report is uploaded when it fails).

## Troubleshooting

| Problem | Fix |
|---|---|
| Frontend shows "Internal Server Error" or a blank page | stale Next.js cache: `cd frontend/nextjs-app && rm -rf .next node_modules/.cache && npm run dev` |
| Backend will not start | check `logs/backend.log`, or run `PYTHONPATH=. python -m uvicorn backend.app.main:app --port 8000` to see the error. Common causes: `MONGO_URI` missing or wrong, MongoDB unreachable, port 8000 in use (`bash scripts/stop.sh`). |
| Chat says "The assistant is unavailable right now" | the backend answered 503 `assistant_unavailable`: AI initialization failed, has not finished loading, or the pipeline raised an error. Check `curl localhost:8000/health` (`index`, `graph`), `OPENAI_API_KEY`, that `ai/index/` exists, and the backend log. |
| The map and list say "Can't reach TrailBlaze" | the frontend cannot reach the backend: start it (`bash scripts/start.sh`) and press Retry. |
| Chat finds nothing useful | rebuild the index: `python -m ai.rag.rebuild_index` |
| The Photos section of a trail is empty | most trails have no photo: only trails with a reusable photo near the route get one (117 of the 2,587 trails searched so far, TODO: verify after the batch finishes). To fill the cache run `python -m data_engineering.quality.run --steps photos` (needs network; `MAPILLARY_TOKEN` and `NPS_API_KEY` for those sources). Mapillary photos vanish about 4 weeks after the batch ran, so re-run it. The Overview always shows a satellite map of the route instead. |
| Drive-time filter says "Using distance approximation" | set `ORS_API_KEY` |
| NPS alerts missing | set `NPS_API_KEY` |
| Port conflict | `bash scripts/stop.sh`, then `bash scripts/start.sh` |
