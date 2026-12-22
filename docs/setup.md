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
| `requirements-deploy.txt` | Docker image (`Dockerfile`) | union of the above minus test tools, plus extras |

Checked on 2026-12-19: installing `ai/` + `backend/` requirements together, or `requirements-deploy.txt` alone, gives no conflicts (`pip check` passes) and every shared package resolves to the same version. Known gaps:
- `backend/app/config.py` imports `pydantic_settings` and several modules import `requests`, but `backend/requirements.txt` lists neither. They currently arrive as dependencies of `langchain-community`.
- `data_engineering/pipeline/sentiment_analyzer.py` needs `transformers` (and a backend such as PyTorch), which no requirements file lists. Install it separately to run that script.
- `requirements-deploy.txt` lists `rank-bm25` and `sentence-transformers` (which pulls in PyTorch), but no code imports them.

## 3. Environment variables

There is exactly one env file: `.env` in the repository root. There is no template. Create it with one `KEY=value` line per variable in the table below (leave optional keys empty or omit them). The backend (`backend/app/config.py`), the maintenance scripts, the tests (`TEST_*` only) and the Next.js app (`frontend/nextjs-app/next.config.ts`) all read it. A variable already set in the environment always wins over the file. `.gitignore` excludes `.env` and `.env.*`; never commit it.

| Variable | Required | Used by |
|---|---|---|
| `OPENAI_API_KEY` | yes for chat, previews, itineraries and index rebuilds; `scripts/start.sh` refuses to start without it | `backend/app/config.py`, LangChain/OpenAI clients, `routes/narrate.py`, `routes/itineraries.py`, `ai/rag/rebuild_index.py`, `ai/run_demo.py` |
| `MONGO_URI` | yes (local default `mongodb://127.0.0.1:27017`, from `docker-compose.yml`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `data_engineering/connectors/mongo_loader.py`, `data_engineering/pipeline/sentiment_analyzer.py` |
| `MONGO_DB_NAME` | no (default `trailblaze`) | `backend/app/config.py`, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `sentiment_analyzer.py` |
| `OPENAI_CHAT_MODEL` | no (default `gpt-4o-mini`) | `ai/langgraph/agents.py`, `routes/narrate.py`, `routes/itineraries.py` |
| `OPENAI_EMBEDDING_MODEL` | no (default `text-embedding-3-small`; must match the model used to build `ai/index/`) | `backend/app/services/ai_service.py`, `ai/rag/rebuild_index.py`, `ai/vector_store/faiss_store.py` |
| `NPS_API_KEY` | no (without it the park alerts endpoint returns an error message) | `backend/app/routes/nps.py` |
| `ORS_API_KEY` | no (without it a circle approximation is used for drive time) | `backend/app/routes/isochrone.py` |
| `UNSPLASH_ACCESS_KEY` | no | `backend/scripts/cache_trail_photos.py` only |
| `CORS_ORIGINS` | no (default `http://localhost:3000`, comma-separated) | `backend/app/config.py` |
| `DEBUG` | no (default `false`) | `backend/app/config.py` |
| `NEXT_PUBLIC_API_BASE_URL` | no (default `http://localhost:8000`) | `frontend/nextjs-app/next.config.ts` (`/api/*` rewrite), `src/lib/api.ts` |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | no (when set, adds a Mapbox satellite layer) | `frontend/nextjs-app/src/components/TrailMap.tsx` |
| `TEST_MONGO_URI` | no (default `mongodb://127.0.0.1:27017`; must be localhost) | `backend/conftest.py` |
| `TEST_MONGO_DB_NAME` | no (default `trailblaze`) | `backend/conftest.py` |

`next.config.ts` also sets `NEXT_PUBLIC_API_URL` from `NEXT_PUBLIC_API_BASE_URL`; don't put it in `.env`.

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
python -c "import faiss; print(faiss.read_index('ai/index/index.faiss').ntotal)"   # 5661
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

Optional settings: `TEST_MONGO_URI` (must point at localhost) and `TEST_MONGO_DB_NAME` (default `trailblaze`).

76 tests in 11 files. Measured on 2026-12-19 against the local MongoDB above, without a working OpenAI key:

| Folder | Tests | Result |
|---|---|---|
| `ai/tests` | 16 | pass |
| `data_engineering/tests` | 37 | pass (3 of them call the live COTREX API) |
| `backend/tests` | 23 | 21 pass; 2 chat end-to-end tests fail without a valid `OPENAI_API_KEY`, because chat then returns the fallback answer |

The chat tests call OpenAI when a valid `OPENAI_API_KEY` is available (from the environment, or from the root `.env` through the app's own settings loading).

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
