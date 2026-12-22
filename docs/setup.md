# TrailBlaze AI: Setup

How to install, configure, run and test TrailBlaze AI locally. For how the system works, see [architecture.md](architecture.md); for cloud deployment, see [deployment.md](deployment.md).

## Prerequisites

| Requirement | Version | Notes |
|---|---|---|
| Python | 3.11 | The Docker image uses `python:3.11-slim`; the December 2026 checks used Python 3.11. |
| Node.js | tested with 26.13 | `package.json` sets no `engines` field. Earlier docs said 18+ (TODO: verify the minimum). |
| MongoDB | Atlas, or local via `docker compose up -d --wait` | The backend will not start without a reachable MongoDB. The tests always use the local one. |
| Docker | with Compose | For the local MongoDB in `docker-compose.yml`. |
| OpenAI API key | | Needed for chat, the AI trail preview, itineraries and index rebuilds. Without it, chat returns a canned fallback answer. |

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

There are three requirements files, all with minimum versions only (nothing is pinned):

| File | Used for | Notes |
|---|---|---|
| `ai/requirements.txt` | AI pipeline and its tests | LangChain, LangGraph, FAISS, OpenAI, pytest |
| `backend/requirements.txt` | FastAPI backend and its tests | FastAPI, Uvicorn, Motor/PyMongo, httpx, pytest-asyncio |
| `requirements-deploy.txt` | Docker image (`Dockerfile`) | union of the above minus test tools |

Checked on 2026-12-19: installing `ai/` + `backend/` requirements together, or `requirements-deploy.txt` alone, gives no conflicts (`pip check` passes) and every shared package resolves to the same version. Known gaps:
- `data_engineering/pipeline/sentiment_analyzer.py` needs `transformers` (and a backend such as PyTorch), which no requirements file lists. Install it separately to run that script.

Checked on 2026-12-21: a fresh virtual environment with only `requirements-deploy.txt` (plus `pytest` and `pytest-asyncio`) passes `pip check` and all of `backend/tests` and `ai/tests`, and contains no PyTorch.

## 3. Environment variables

There is exactly one env file: `.env` in the repository root. There is no template. Create it with one `KEY=value` line per variable in the table below (leave optional keys empty or omit them). The backend (`backend/app/config.py`), the maintenance scripts, the tests (`TEST_*` only) and the Next.js app (`frontend/nextjs-app/next.config.ts`) all read it. A variable already set in the environment always wins over the file. `.gitignore` excludes `.env` and `.env.*`; never commit it.

| Variable | Required | Used by |
|---|---|---|
| `OPENAI_API_KEY` | yes for chat, previews, itineraries and index rebuilds; `scripts/start.sh` refuses to start without it | `backend/app/config.py`, LangChain/OpenAI clients, `routes/narrate.py`, `routes/itineraries.py`, `ai/rag/rebuild_index.py`, `ai/run_demo.py` |
| `MONGO_URI` | yes (local default `mongodb://127.0.0.1:27017`, from `docker-compose.yml`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `data_engineering/connectors/mongo_loader.py`, `data_engineering/pipeline/sentiment_analyzer.py` |
| `ATLAS_MONGO_URI` | no; not read by code yet (kept for the Cloud Run deploy) | nothing |
| `ANTHROPIC_API_KEY` | no; not read by code yet | nothing |
| `MONGO_DB_NAME` | no (default `trailblaze`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `sentiment_analyzer.py` |
| `OPENAI_CHAT_MODEL` | no (default `gpt-4o-mini`) | `ai/langgraph/agents.py`, `routes/narrate.py`, `routes/itineraries.py` |
| `OPENAI_EMBEDDING_MODEL` | no (default `text-embedding-3-small`; must match the model used to build `ai/index/`) | `backend/app/services/ai_service.py`, `ai/rag/rebuild_index.py`, `ai/vector_store/faiss_store.py` |
| `NPS_API_KEY` | no (without it the park alerts endpoint returns an error message) | `backend/app/routes/nps.py` |
| `ORS_API_KEY` | no (without it a circle approximation is used for drive time) | `backend/app/routes/isochrone.py` |
| `UNSPLASH_ACCESS_KEY` | no | `backend/scripts/cache_trail_photos.py` only |
| `CORS_ORIGINS` | no (default `http://localhost:3000`, comma-separated) | `backend/app/config.py` |
| `DEBUG` | no (default `false`) | `backend/app/config.py` |
| `NEXT_PUBLIC_API_BASE_URL` | no (default `http://localhost:8000`) | `frontend/nextjs-app/next.config.ts` (`/api/*` rewrite) |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | no (when set, adds a Mapbox satellite layer) | `frontend/nextjs-app/src/components/TrailMap.tsx` |
| `TEST_MONGO_URI` | no (default `mongodb://127.0.0.1:27017`; must be localhost) | `backend/conftest.py` |
| `TEST_MONGO_DB_NAME` | no (default `trailblaze_test`) | `backend/conftest.py` |


## 4. Frontend dependencies

```bash
cd frontend/nextjs-app
npm ci          # installs exactly what package-lock.json lists
cd ../..
```

On 2026-12-19, `npm ci` reported 6 vulnerabilities (1 critical, 4 high, 1 moderate) from `npm audit`; they have not been addressed yet.

## 5. FAISS index

The index is committed in `ai/index/` (`index.faiss`, 34 MB, and `index.pkl`, 2 MB), so a fresh clone can run chat without rebuilding. Check it:

```bash
python -c "import faiss; print(faiss.read_index('ai/index/index.faiss').ntotal)"   # 5714
```

To rebuild it from the `trails` collection (needs `MONGO_URI` and `OPENAI_API_KEY`; makes embedding API calls for every trail):

```bash
python -m ai.rag.rebuild_index                 # full rebuild
python -m ai.rag.rebuild_index --source NPS    # embed one source and merge into the existing index
```

It prints, among other lines: `Loading trails from MongoDB...`, `Generating embeddings in batches of 100...`, `Saving index to ai/index/...`, a per-source breakdown, and `FAISS rebuild complete. AI chat now covers all N trails.`

## 6. Optional data scripts

These write to MongoDB. Details are in [data-pipeline.md](data-pipeline.md).

```bash
python -m backend.scripts.cache_trail_centroids         # trail_centroids from COTREX (map pins, nearby)
python -m backend.scripts.cache_trail_photos --dry-run  # preview; drop --dry-run to cache Unsplash photos
python -m backend.scripts.cache_wildlife_alerts         # bear/lion/moose alerts on map pins (--max-trails N)
python -m backend.scripts.seed_reviews                  # sample reviews
python -m backend.scripts.seed_conditions               # sample condition reports
python -m data_engineering.pipeline.sentiment_analyzer  # needs transformers; writes sentiment_summary
```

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
npm run dev
```

Open http://localhost:3000. API docs (Swagger) are at http://localhost:8000/docs.

## 8. Check that it works

| Check | Command | Expected |
|---|---|---|
| Backend health | `curl http://localhost:8000/health` | `{"status":"healthy","app":"TrailBlaze AI","version":"0.1.0"}` |
| Frontend | open http://localhost:3000 | map with trail pins |
| Trail search | `curl "http://localhost:8000/api/trails/search/Bear?page_size=3"` | JSON with trails |
| Chat | ask a question in the chat panel | an answer whose `quality_check.status` is not `mock` |
| Smoke tests | `bash scripts/test_features.sh` | curl checks against both running servers |

A Postman collection is in `backend/postman-tests/`.

## 9. Run the tests

The backend tests read and write MongoDB, so they only ever use a **local** database: the one in `docker-compose.yml`. They take its address from the test-only setting `TEST_MONGO_URI` (default `mongodb://127.0.0.1:27017`), from the environment or the `TEST_*` keys of the root `.env`, and never from `MONGO_URI`. `backend/conftest.py` refuses any non-local host, and it ignores a `MONGO_URI` in your shell.

```bash
docker compose up -d --wait                 # local MongoDB 7.0 on 127.0.0.1:27017

# The backend tests expect trail and trailhead data (one-time load):
MONGO_URI=mongodb://127.0.0.1:27017 python -c "
from data_engineering.connectors.mongo_loader import load_json_file_to_mongo as load
load('data_engineering/datasets/trails_enriched.json', collection_name='trails')
load('data_engineering/datasets/trailheads.json', collection_name='trailheads')"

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

Test counts (2026-12-22): 189 total, 5 marked `live` (3 COTREX, 1 OpenAI chat, 1 guard check), 184 offline.

### CI

`.github/workflows/ci.yml` runs on every pull request and push (read-only token, no secrets, one run per ref). Job `python` starts a `mongo:7.0` service, installs `requirements-dev.txt` (Python 3.11), then runs the offline commands above: `ai` + `data_engineering` tests, `seed_ci`, and the `backend` tests against `trailblaze_ci`. Job `frontend` (Node 22, in `frontend/nextjs-app`) runs `npm ci`, `npm run lint` and `npm run build`.

## Troubleshooting

| Problem | Fix |
|---|---|
| Frontend shows "Internal Server Error" or a blank page | stale Next.js cache: `cd frontend/nextjs-app && rm -rf .next node_modules/.cache && npm run dev` |
| Backend will not start | check `logs/backend.log`, or run `PYTHONPATH=. python -m uvicorn backend.app.main:app --port 8000` to see the error. Common causes: `MONGO_URI` missing or wrong, MongoDB unreachable, port 8000 in use (`bash scripts/stop.sh`). |
| Chat always recommends Royal Arch Trail and Mount Sanitas Trail | that is the fallback answer: AI initialization failed or the pipeline raised an error. Check `OPENAI_API_KEY`, that `ai/index/` exists, and the backend log. |
| Chat finds nothing useful | rebuild the index: `python -m ai.rag.rebuild_index` |
| Trail cards show gradient placeholders instead of photos | run `python -m backend.scripts.cache_trail_photos` (needs `UNSPLASH_ACCESS_KEY`) |
| Drive-time filter says "Using distance approximation" | set `ORS_API_KEY` |
| NPS alerts missing | set `NPS_API_KEY` |
| Port conflict | `bash scripts/stop.sh`, then `bash scripts/start.sh` |
