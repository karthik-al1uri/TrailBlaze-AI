# Cleanup changelog (December 2026)

Branch: `cleanup/dec-2026`, one commit per phase. This file lists what changed, where the content of merged documents went, which claims were corrected, and what is still open. Phases 3 to 6 (code health, CI, live-site diagnosis, evaluation harness) have not started.

## Phase 0: baseline (no changes)

- The GitHub `main` branch (`c295326`) matched the local working copy except for an IDE-generated `.github/modernize/` folder and private planning notes.
- Python 3.11 virtual environments for `ai/` + `backend/` requirements and for `requirements-deploy.txt`: both install, `pip check` passes, shared packages resolve to the same versions, `backend.app.main` imports.
- Tests: **53 passed, 23 errors** (76 tests in 11 files). All 23 errors are `backend/tests/` fixtures failing to reach MongoDB (`ServerSelectionTimeoutError`); no assertion failures. No database or API keys were available.
- Frontend: `npm ci` succeeded (6 audit vulnerabilities: 1 critical, 4 high, 1 moderate); `npm run dev` served `/` with HTTP 200; `npm run build` passed.
- Not done: running the full app against MongoDB and checking chat (no root `.env` with real keys available).

## Phase 1: repository hygiene

| Change | Reason |
|---|---|
| Deleted `.DS_Store`, `assets/.DS_Store`, `assets/Diagrams/.DS_Store` | macOS Finder metadata |
| Deleted root `package-lock.json` | Empty (no packages, no `package.json`); it made Next.js pick the wrong workspace root (warning gone after removal) |
| Deleted `.vscode/mcp.json` | Empty personal tool config |
| `.github/modernize/` deleted locally (it was never in git) | IDE tool runtime and telemetry hooks, not project code |
| `.gitignore`: added `.DS_Store`, `.vscode/`, `.github/modernize/` and two private planning notes | keep these out of the public repo |
| Renamed `ai/vector-store/` → `ai/index/` | Avoid confusion with the `ai/vector_store/` Python package. Updated `ai/rag/rebuild_index.py` (lines 6, 34, 203), `backend/app/services/ai_service.py` (lines 28, 29, 137) and doc references |
| Moved `start.sh`, `stop.sh`, `test_features.sh` → `scripts/` | Tidy root. `scripts/start.sh` now `cd`s to the parent of `scripts/` (line 11); doc references updated |
| Moved `taskdef-trailblaze.json`, `ecs-secrets-policy.json` → `infra/aws/` | Tidy root. Updated `ECS_TASK_DEFINITION` and the `paths` filter in `.github/workflows/deploy-ecs.yml` (lines 10, 18) |
| Kept `logs/` (with `.gitkeep`) | `scripts/start.sh` writes `logs/backend.log` and `logs/frontend.log` |

Tests after Phase 1: 53 passed, 23 errors (unchanged). `npm run build`: passed.

## Phase 2: documentation

### New layout

| File | Content |
|---|---|
| `README.md` (rewritten) | overview, live-demo status, features, data counts, diagrams with corrected captions, stack, quick start, tests, layout, planned items, mobile status |
| `docs/architecture.md` (new) | system design, AI pipeline, API reference (38 operations), frontend features, data flows, collections, external services, design decisions, limitations, planned work, repository layout, project background |
| `docs/setup.md` (new) | prerequisites, Python and Node setup, dependency notes, environment variables, index, data scripts, start/stop, checks, tests, troubleshooting |
| `docs/data-pipeline.md` (new) | sources, COTREX pipeline, deduplication, synthetic reviews, datasets, enrichment scripts, index build |
| `docs/deployment.md` (new) | Dockerfile, GitHub Actions, ECS task definition, Vercel, environment variables per environment |
| `docs/agent-context.md` (moved from `claude.md`, corrected) | context file for AI coding assistants |
| `docs/CHANGELOG-cleanup.md` (new) | this file; placed in `docs/` so the root holds only the README, config files and folders |

Also: moved the three diagram images from `assets/Diagrams/Diagrams/` to `assets/Diagrams/` (doubled folder removed) and updated the README image links. All three images exist and are valid PNG/JPEG files; the README links resolve (checked by script, with `%20` decoded).

### Where each merged document went

| Source (deleted unless noted) | Destination |
|---|---|
| `README.md` (old) | Overview and features → new `README.md`; diagram captions → `README.md` (corrected); tech stack and external APIs → `README.md`, `architecture.md#external-services`; project structure → `README.md`, `architecture.md#repository-layout`; run instructions → `setup.md` (the old `cd backend && uvicorn app.main:app` and `python -m langgraph.graph` commands did not work and were replaced); deployment → `deployment.md`; course context → `README.md` |
| `SETUP.md` | `docs/setup.md` (all sections). Fixed: there is no root `requirements.txt`; there is no `frontend/nextjs-app/.env.local.example`; `NEXT_PUBLIC_MAPBOX_TOKEN` is used (optional layer); `/health` returns `app` and `version` too. API endpoint table → `architecture.md#api-reference` |
| `Project-Desc.txt` | Overview → `architecture.md#purpose`; ASCII architecture → `architecture.md#system-overview` (updated); how it works → `architecture.md#ai-pipeline-rag`, `data-pipeline.md`; endpoint list → `architecture.md#api-reference`; how to run → `setup.md`; external APIs → `architecture.md#external-services`; original feature list and focus areas → `architecture.md` (Project background, "Original feature list" with corrections) |
| `assets/Project_Description.txt` | `architecture.md#project-background-spring-2026-plan` (overview, problem statement, objectives, planned technology, planned skeleton, compliance and security notes, deployment intent, end state) |
| `assets/tasks.txt` | `architecture.md#project-background-spring-2026-plan` ("Original task breakdown", all six tasks with stacks, descriptions and outputs, plus what was actually built) |
| `PROJECT-SUMMARY.md` | Purpose and feature list → `README.md`; tech stack → `README.md`, `architecture.md` (technology roles); architecture diagram and request flow → `architecture.md#system-overview`; components → `architecture.md#backend`, `#frontend`; data engineering and source counts → `data-pipeline.md`; external services → `architecture.md#external-services`; deployment and secrets → `deployment.md`; environment variables → `setup.md`, `deployment.md`; design decisions → `architecture.md#design-decisions`; constraints → `architecture.md#known-limitations`; database schema → `architecture.md#mongodb-collections`; completed features → `architecture.md#frontend`, `agent-context.md` |
| `project-structure.txt` | Replaced by a tree regenerated from `git ls-files` in `architecture.md#repository-layout` (the old tree listed files that are not tracked, such as `ai/.env`, `logs/*.log`, `frontend/nextjs-app/.env.local` and `.github/workflows/deploy.yml`) |
| `docs/PROJECT_EXPLANATION.md` | Section A (how it works) → `architecture.md#purpose`, `#end-to-end-data-flows`; Section B (tool by tool) → `architecture.md` "How each technology is used"; Section C (vs AllTrails) → `architecture.md#how-it-differs-from-alltrails`; Section E (external APIs) → `architecture.md#external-services`; Section D (12 design questions) → `architecture.md#design-decisions` (Q1, Q5 to Q11), `#planned-not-implemented` (Q2 to Q4, Q12). Removed the personal local path in its footer |
| `docs/imp-points.md` | Same text as `PROJECT_EXPLANATION.md` sections A, B (partial) and C; no unique content beyond the sentence "The project uses RAG with architectural support for HyDE, BM25 hybrid search, and cross-encoder reranking", which was false and is now covered by `#planned-not-implemented` |
| `docs/rag.md` | `architecture.md#ai-pipeline-rag` (what RAG is, the steps, key design decisions table, "what it is not") |
| `docs/Project Documentation.md` | Sections 1.1 to 1.38 (frontend features) → `architecture.md#frontend`; section 2 (endpoints) → `architecture.md#api-reference`; section 3 (AI pipeline) → `architecture.md#ai-pipeline-rag`; section 4 (component map) → `architecture.md#components-and-what-they-call`; section 5 (data flows A to E) → `architecture.md#end-to-end-data-flows`; section 6 (external APIs) → `architecture.md#external-services`. Its closing "files read / word count" lines were authoring notes and were dropped |
| `claude.md` (moved, not deleted) | `docs/agent-context.md`; corrected as listed below |

### Claims corrected or removed (with the evidence)

| Earlier claim | What the code shows |
|---|---|
| HyDE, BM25 hybrid search and a cross-encoder / DistilBERT reranker are built; files `ai/rag/hyde.py`, `bm25_index.py`, `reranker.py` | None of these files or features exist; `rank-bm25` and `sentence-transformers` are never imported. Moved to "Planned, not implemented" |
| DistilBERT is a reranker | DistilBERT (`distilbert-base-uncased-finetuned-sst-2-english`) is used only for review sentiment in `sentiment_analyzer.py` |
| "Rolling deployments ensure zero downtime"; Fargate "auto-scaling" and health checks | Nothing in the task definition or workflow configures these; removed |
| GitHub Actions deploys the frontend to Vercel; `VERCEL_*` secrets | The workflow has one job (`deploy`) for the backend only |
| FAISS index files (~12 MB) are excluded from git and `.dockerignore` excludes `*.faiss`/`*.pkl` | The index (34 MB + 2 MB) is committed and included in the Docker image |
| Reviews scraped from AllTrails with Selenium/BeautifulSoup | No scraping code exists; reviews are synthetic (`review_generator.py`, `seed_reviews.py`) |
| 5,661 trails from COTREX / COTREX for 5,600+ trails | 1,272 COTREX; 3,220 USFS; 1,009 OSM; 160 NPS (counted in `ai/index/index.pkl`); only the COTREX pipeline is in this repo |
| Weather agent uses the recommended trail's coordinates and a 4-day forecast | Index metadata has no coordinates, so it uses a place name from the query or a central-Colorado default, current conditions only |
| Photos from Lorem Picsum or Wikimedia Commons | Photos come from the MongoDB cache filled from Unsplash |
| Pins colored by difficulty; SVG donut cluster icons | Pins and clusters are a single emerald color; difficulty colors apply to route polylines |
| "Avalanche Zones" overlay shows CAIC data | It loads Stadia `stamen_toner_lines` tiles |
| Surprise Me has an AI-generated tagline (and is a POST) | `GET /api/trails/surprise` returns a fixed tagline |
| Narrator uses 150 tokens / `max_tokens=100` | `max_tokens=120`, `temperature=0.4` |
| Wildlife within 3 km in the past 30 days | Frontend: `radius=2`, no date filter, up to 6 species. Backend alerts: `radius=1`, last 14 days, three species |
| Conditions feed shows 15 reports | The feed requests 12 (the endpoint default is 15) |
| Condition reports feed the difficulty adjustment and the AI pipeline | Neither uses them |
| Seasonal scores from elevation, region and difficulty | From last year's Open-Meteo archive weather plus review months |
| Isochrone endpoint is `/api/trails/isochrone` and returns an error without a key | It is `/api/isochrone/` and falls back to a circle approximation |
| `/api/trails/narrate` is a GET; NPS alerts cached for 1 hour | It is a POST; no caching |
| 22 endpoints across 14 route files / 25+ endpoints | 38 operations across 15 route modules (from the OpenAPI schema) |
| "~25 state variables" in `page.tsx` | 34 `useState` hooks |
| Uvicorn runs multiple workers | The Docker command runs one process |
| MongoDB geospatial indexing for nearby search | Bounding box on `trail_centroids` plus haversine distance |
| 3-layer deduplication (exact, fuzzy > 90%, 0.5 mi) in this pipeline | This repo dedups by name only; the 3-layer version is described for the OSM connector, which is not in this repo |
| GPX button with a download in the detail panel | "View Route" opens a preview modal with no download; the download button is on the unlinked `/gpx-preview` page |
| `NEXT_PUBLIC_MAPBOX_TOKEN` is not used | It adds an optional Mapbox layer |
| `claude.md`: `reviews` collection "NOT YET BUILT", endpoints for NPS, GPX, narrator and surprise "not yet built", TrailBlaze Score "stored in trail document", wildlife "badge on pin icon" | All four endpoints exist; `reviews` exists; the score is computed per request; the alert is shown in the tooltip |
| Itinerary shown as formatted markdown | Shown as plain pre-wrapped text |

### TODO: verify (could not be confirmed from the repository)

1. Where the USFS, NPS and OSM connector code lives, and how those records were loaded.
2. MongoDB document counts (4,977 photos, 5,661 trails), storage (~4 MB), cluster tier (M0) and the 92 trails without coordinates. (The 19,103 centroids figure was reproduced locally on 2026-12-19.)
3. Third-party rate limits and prices quoted in earlier docs (Unsplash, iNaturalist, Open-Meteo, NPS, Nominatim, OpenAI).
4. Whether the deployed ECS service receives `OPENAI_API_KEY` (not in the task definition; without it chat returns the fallback answer).
5. Vercel project settings and the current value of `NEXT_PUBLIC_API_BASE_URL`.
6. The unit of iNaturalist's `radius` parameter (the code assumes miles in one place).
7. The minimum supported Node.js version.
8. Unmeasured performance figures from earlier docs: FAISS queries under 10 ms, a 60+ s cold start without the pre-built index, about 2 minutes for the photo cache, about 2 s of HyDE latency, GPT-4o-mini about a tenth of GPT-4o's cost.
9. That the Hiking Project API shut down in December 2020.
10. "6 contributors across 6 task areas" (git history shows two commit authors).
11. Whether the donut cluster icons were ever merged (git history).
12. That `infra/aws/ecs-secrets-policy.json` is attached to the task execution role.

### Open questions

- ~~Duplicate diagram sources~~: resolved in the unused-file cleanup (the `docs/diagrams/xml/` copy was removed; `assets/Diagrams/XML-code/` kept).
- `assets/rag-diagram.xml` is not referenced anywhere. It is a simpler, accurate draw.io diagram of the four-agent pipeline. Keep, render for the README, or remove?
- `frontend/nextjs-app/tsconfig.tsbuildinfo` (a TypeScript build cache) is committed. Remove it and add it to `.gitignore`?
- The FAISS index (36 MB) is committed without Git LFS. Options: Git LFS, or build the index at startup or in CI.
- Merging this branch to `main` changes `backend/**` and the workflow file, which triggers an ECS deploy.
- The deploy workflow's `paths` filter ignores `ai/**` and `requirements-deploy.txt`, although both are in the image.
- `mobile/trailblaze-mobile/` was kept and marked experimental; it was not built or tested.

Tests after Phase 2: see the Phase 2 commit message.

## Safety: keep tests and scripts off the production database

| Change | Reason |
|---|---|
| `backend/app/routes/narrate.py`, `backend/scripts/seed_reviews.py`, `backend/scripts/seed_conditions.py`: `load_dotenv(..., override=True)` → `load_dotenv(...)` | With `override=True`, importing `narrate.py` (or running a seed script) replaced an already-set `MONGO_URI` with the value from the root `.env`. Now a variable that is already set always wins. |
| `backend/conftest.py`: test-only setting `TEST_MONGO_URI` (default `mongodb://127.0.0.1:27017`) and `TEST_MONGO_DB_NAME` (default `trailblaze`; changed to `trailblaze_test` in Stage 2.6) | The backend tests write sessions, chat history and itineraries. The URI is written into `MONGO_URI` before any backend import (so the root `.env` is never used for it); non-local hosts and an already-loaded non-test configuration are refused. |
| New `docker-compose.yml` | Local MongoDB 7.0 bound to `127.0.0.1:27017`, with a healthcheck and a named volume, for development and the tests. |
| Docs: `README.md`, `docs/setup.md`, `docs/agent-context.md`, `docs/architecture.md` | Describe the local test database. |

Checks: no `override=True` remains in the code; all nine MongoDB clients take their URI from `MONGO_URI`; tests reach MongoDB only through `connect_db()`. A non-local `TEST_MONGO_URI` stops the run with a usage error, and a `MONGO_URI` set in the shell is ignored by the tests. The maintenance scripts (`backend/scripts/*`, `mongo_loader.py`, `sentiment_analyzer.py`, `ai/rag/rebuild_index.py`) still fall back to the root `.env` when `MONGO_URI` is **not** set; that is how they reach the production database on purpose. Set `MONGO_URI` to the local URI to run them locally.

Tests with the local MongoDB (trails and trailheads loaded): **74 passed, 2 failed**. The two failures are chat end-to-end tests (`test_e2e_trail_query_returns_grounded_answer`, `test_e2e_both_query_combines_trail_and_weather`); without a valid OpenAI key, chat returns the fallback answer.

## Design review

- New `docs/design-review.md` with 30 screenshots in `docs/design-review/` (1440 × 900 and 390 × 844, local MongoDB with repository data, placeholder API keys). 27 findings: 6 high, 12 medium, 9 low. No UI code was changed.
- Doc corrections found during the review: the "Fire Risk" overlay never draws (every request returned HTTP 400); the dark-mode toggle has no `dark:` styles; the map has an "N trails on map" pill; on mobile the list, detail panel and modals render under the map. Updated `README.md`, `docs/architecture.md` and `docs/agent-context.md` accordingly.
- Verified locally: `cache_trail_centroids.py` caches 19,103 centroids from COTREX, matching the earlier docs.

## Unused-file cleanup

Tools: `knip@6.51.1` and `depcheck@1.4.7` (frontend), `vulture 2.14` (Python, report only), plus import and reference searches with `git grep` and an AST import map of every Python module.

| Deleted | Proof |
|---|---|
| `frontend/nextjs-app/src/components/ElevationChart.tsx` | knip "Unused files"; no file imports it. `GpxViewerModal.tsx` defines and uses its own local `ElevationChart` function. |
| `docs/diagrams/xml/Diagram-A-RAG-Application.xml`, `Diagram-B-Platform-Services.xml`, `Diagram-C-Integration-IO.xml` | Not referenced by any tracked file; byte-identical to the copies kept in `assets/Diagrams/XML-code/`. |

Kept although unreferenced (owner's decision): `assets/Diagrams/XML-code/*.xml` (only editable sources of the README diagrams), `assets/rag-diagram.xml`, `frontend/nextjs-app/tsconfig.tsbuildinfo` (build cache; see open questions), and the `/gpx-preview` page (a route, never imported by design). Every Python module is imported or is a documented `python -m` entry point.

Dependencies that look unused (left in place; not changed):
- npm: `react-leaflet` (knip and depcheck; never imported). `postcss.config.mjs` type-imports `postcss-load-config`, which isn't listed. depcheck's devDependency hits (`tailwindcss`, `@tailwindcss/postcss`, `postcss`, `typescript`, `@types/*`) are false positives used by config and the build.
- Python: `langchain` (only `langchain_core`, `langchain_openai` and `langchain_community` are imported), `rank-bm25`, `sentence-transformers`, `numpy`, `python-dateutil`, `python-multipart`.

Dead code reported by vulture (not changed):
- `ai/vector_store/faiss_store.py`: `retrieve_trails`, `save_index` and `load_index` are never called.
- `backend/app/services/ai_service.py:53` loads the FAISS index at import time into unused globals; `initialize_ai()` loads it again, so it is loaded twice at startup.
- `backend/app/routes/geometry.py:221`: the GPX export fetches a USGS elevation profile and builds `elev_map`, but never uses it. That is a slow network call with no effect.
- `ai/quality_checks/rag_quality.py:57` (`context_lower`) and `data_engineering/connectors/cotrex_api.py:29` (`LAYER_DESIGNATED_TRAILS`) are unused.
- Most other vulture hits are Pydantic or TypedDict fields and FastAPI handlers registered by decorators (false positives).

## Single root .env

One `.env` in the repository root (git-ignored) replaces `ai/.env` and `frontend/nextjs-app/.env.local`. Its template is the root `.env.example` (moved from `ai/.env.example`; placeholders only).

| Change | Why |
|---|---|
| `ai/.env.example` → `.env.example`, with every variable the code reads | One template for the backend, scripts and frontend. The `LLM_*`, `GEMINI_API_KEY` and `OPENROUTER_API_KEY` entries are reserved for a planned model comparison and are not read by the code yet. |
| `backend/app/config.py`, routes, `backend/scripts/*`, `ai/rag/rebuild_index.py`, `ai/run_demo.py`, `data_engineering/*`: load the root `.env` | Same file everywhere; `load_dotenv` never overrides variables already set. |
| `backend/conftest.py`: reads only the `TEST_*` keys from the root `.env` | Tests still use only a local MongoDB; `MONGO_URI` in `.env` is ignored by the tests. |
| `frontend/nextjs-app/next.config.ts`: `loadEnvConfig(<repo root>, dev, undefined, true)` from `@next/env` | `forceReload` is needed: without it, Next returns the env it already loaded from the app folder and never reads the root `.env` (checked by loading the config with and without it). Variables set in the environment (for example on Vercel) still win. |
| `scripts/start.sh`, `.dockerignore`, current docs | Point at the root `.env`. |

Checks: backend tests against the local Docker MongoDB: 21 passed, 2 chat end-to-end tests failed with an OpenAI 401 because `.env` holds the placeholder key (the same 2 as the documented baseline). `npm run build` succeeded and reported `Environments: .env`.

## One env file, no template

The root `.env` (git-ignored) is now the only env file. `.env.example` is deleted, so there is no template to keep in sync. The single variable table (name, required?, used by) is in `docs/setup.md#3-environment-variables`.

| Change | Why |
|---|---|
| Deleted `.env.example`; removed `!.env.example` from `.gitignore` | Owner's rule: exactly one env file, no template, no comments. |
| Rewrote `.env` as plain `KEY=value` lines (14 keys, no comments) | Before the rewrite `cmp` confirmed `.env` was byte-identical to `.env.example`, so it held no secrets. Non-secret defaults kept; `MONGO_URI=mongodb://127.0.0.1:27017` (the `docker-compose.yml` database); every API key left empty. |
| Dropped `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` | Nothing in the code reads them. Add them back when the model comparison is built. |
| `docs/setup.md`: one table, built from `git grep` of `os.getenv` / `os.environ` / `process.env` | It replaces the two tables there and the two in `docs/agent-context.md`, which now points to it. |
| `README.md`, `scripts/start.sh`: "create .env, see docs/setup.md" instead of `cp .env.example .env` | The template no longer exists. |
| `docs/architecture.md`: removed the stale `ai/.env.example` from the layout tree; `docs/agent-context.md`: removed `ai/.env` and `ai/.env.example` from the `ai/` tree; `docs/design-review.md`: no longer names the deleted file | Those files no longer exist. |

Note: with `OPENAI_API_KEY` empty, `scripts/start.sh` stops with "missing OPENAI_API_KEY" until a key is added. That is intended.

Checks: tests against the local Docker MongoDB: **71 passed, 5 errors**. All 5 errors are in `backend/tests/test_e2e.py`: its `client` fixture calls `initialize_ai()` directly, and with an empty key `OpenAIEmbeddings` raises `Missing credentials`. Before, the placeholder key let the client build, so only 2 chat tests failed (401). The app itself still starts without a key (`main.py` catches the error and uses fallback answers). `npm run build`: see the commit message.

Earlier entries in this file still mention `.env.example`; they describe history and were left as written.

## Step 2B: full stack run locally (2026-12-21)

Setup: local Docker MongoDB (`trailblaze`: 1,272 trails, 2,000 trailheads, 19,103 centroids, 284 reviews; COTREX only), real OpenAI, NPS, ORS and Unsplash keys in the root `.env`, `MONGO_URI` local.

| Change | Why |
|---|---|
| `frontend/nextjs-app/package.json`: `@next/env` pinned at `15.5.14` (the version `next@15.5.14` already installed) | `next.config.ts` imports it directly; it was only present as a dependency of `next`. No installed version changed; the lockfile also dropped some `"peer": true` flags (npm metadata). |
| `backend/app/routes/isochrone.py`: ORS URL `https://api.openrouteservice.org/v2/isochrones/...` → `https://api.heigit.org/openrouteservice/v2/isochrones/...` (also in `docs/architecture.md`) | The old host returned HTTP 410 (shut off 2026-09-28, per the owner). The new host returned 200 with a polygon. The circle fallback is unchanged. |

Checks:
- `npm run build`: passed.
- pytest: **76 passed** (ai 16, backend 23, data_engineering 37), including the chat end-to-end tests now that a valid OpenAI key is present.
- `scripts/start.sh`: backend and frontend up; `/health` 200; `/` 200; `/api/*` proxy 200.
- Chat "easy hikes near Boulder with views": 200 in 4.5 s, route `trail`, 3 trail cards (all COTREX), quality check passed (answer names only retrieved trails).
- Chat "What's the weather like for hiking in Estes Park tomorrow?": 200, route `national_park`, weather context from Open-Meteo, 3 NPS trail cards. The answer reports current conditions only, although the question asked about tomorrow.
- `/api/weather?lat=…&lng=…`: 200. `/api/nps/alerts?park_code=romo`: 200, 0 alerts. `/api/isochrone/`: 200, real ORS polygon (`approximate: false`).
- Mapbox token is rejected (401). The default base layer is OpenTopoMap; Mapbox is only an extra entry in the layer switcher, which would show blank tiles. TODO: verify in a browser.

Found during the run (not fixed):
- **Data gap.** FAISS holds 5,661 trails (1,272 COTREX, 3,220 USFS, 1,009 OSM, 160 NPS) but local MongoDB holds only the COTREX ones. Chat cards for USFS/OSM/NPS trails still render (they come from FAISS metadata), but the detail panel degrades: `/api/trails/crowd` and `/api/trails/seasonal` return 404 and `/api/trails/search` finds nothing; reviews, conditions and similar trails are empty.
- **Geometry lookup for non-COTREX trails takes about 38 s** (`/api/geometry?names=COLUMBINE TRAIL`, live COTREX ArcGIS queries with 10 s timeouts). The backend returns 200, but the Next.js dev proxy gives up first (`socket hang up`), so the browser gets a 500.
- **"trails near Leadville"** returned three unrelated USFS trails from other regions, and the answer says so. No FAISS document mentions Leadville, so the place-name rewrite has nothing to match.
- ~~FAISS metadata includes `lat`/`lng`; needs a recheck.~~ Corrected in Step 3: the `lat`/`lng` keys exist but are empty in all 5,661 documents (counted from `ai/index/index.pkl`), so the existing docs ("no coordinates") were right. Cause: the USFS/OSM/NPS loaders store coordinates only in `trail_centroids`, and `rebuild_index.py` reads `lat`/`lng` from `trails`.
- The backend prints "FAISS index loaded" twice at startup (the double load listed under the unused-file cleanup).

Where the other 4,389 trails came from (answers TODO 1 above): `usfs_connector.py`, `osm_overpass_connector.py` and `nps_rmnp_connector.py` in `data-engineering/connectors/`. They were added in `64461c5` (2026-03-29) and deleted in `f808c0a` (2026-04-07, "chore: cleanup duplicate files and pycache"), although no copy existed under `data_engineering/`. Each one fetches a live public API (USFS ArcGIS, OSM Overpass, NPS RMNP ArcGIS) and upserts into `trails` with `source` set. They can be restored with `git show f808c0a^:data-engineering/connectors/<file>`. They have not been run.

## Step 3: restructure (2026-12-21)

Seven commits, `26a7b29`..this one. Nothing was run against any database or cloud service.

| Change | Why |
|---|---|
| Deleted `.github/workflows/deploy-ecs.yml` and `infra/aws/` | Leaving AWS. A merge to `main` no longer deploys to ECS. AWS resources and the `AWS_*` GitHub secrets are untouched. Restore: `git show 26a7b29^:<path>` |
| Deleted `mobile/trailblaze-mobile/` (13 files) | Experimental, never built. Restore: `git checkout c4ee07a^ -- mobile/` |
| Deleted `logs/.gitkeep`; `logs/` is git-ignored | `scripts/start.sh` already runs `mkdir -p logs` |
| `requirements-deploy.txt`: removed `sentence-transformers`, `rank-bm25`, `python-multipart`, `langchain` | Never imported. No `Form(`, `File(` or `UploadFile` in `backend/` or `ai/`, so `python-multipart` is not needed. Checked with a fresh venv from `requirements-deploy.txt` only (plus `pytest`, `pytest-asyncio`): `pip check` clean, no PyTorch, 271 MB, `backend/tests` + `ai/tests` 39 passed |
| `ai/requirements.txt`: removed `langchain`; `backend/requirements.txt`: added `pydantic-settings`, `requests` | Unused / imported but undeclared |
| `npm uninstall react-leaflet`; deleted `tsconfig.tsbuildinfo` and ignored `*.tsbuildinfo`; `.dockerignore` cleaned | Unused dependency, build cache, stale paths |
| `ai_service.py`: removed the import-time FAISS load (`load_faiss_index`, `INDEX_PATH`, `PKL_PATH`, `faiss`/`pickle` imports) | The index was loaded twice at startup; `initialize_ai()` is now the only load |
| `geometry.py` GPX export: removed the unused USGS elevation call | A slow network call whose result was never used |
| Removed `retrieve_trails`/`save_index`/`load_index` (`faiss_store.py`), `context_lower`, `LAYER_DESIGNATED_TRAILS`, frontend `API_BASE` and the `NEXT_PUBLIC_API_URL` alias | Dead code (vulture, knip) |
| `assets/` → `docs/assets/` | Clean top level. All 30 image links in `README.md` and `docs/` resolve |
| Restored `usfs_connector.py`, `osm_overpass_connector.py`, `nps_rmnp_connector.py` into `data_engineering/connectors/` from `f808c0a^`; new `mongo_guard.py` and `data_engineering/load_all.py` | They seeded the 4,389 non-COTREX trails. Changes: root `.env`, `python -m data_engineering...`, and a guard that refuses a non-local `MONGO_URI` unless `--allow-remote` is passed (checked before any API call). `load_all` runs NPS → USFS → OSM. **Not run yet.** |
| 4 new test files (17 tests): each loader with mocked HTTP, the guard, `load_all` source order | No network or database access |
| `docs/data-pipeline.md`: loaders section | Also corrects the OSM dedup rule copied from earlier docs ("fuzzy > 90%, within 0.5 miles"): the code dedups by `osm_id`, by name + centroid rounded to 0.01°, and by name similarity > 85% within 0.05° |
| `docs/deployment.md`: ECS content replaced by a short current-state page | Full Cloud Run steps come in Step 5 |
| `docs/setup.md`: `ATLAS_MONGO_URI` and `ANTHROPIC_API_KEY` rows | The one variable table now matches the 16-key `.env` |
| README, `architecture.md`, `agent-context.md`, `setup.md`: layout, stack, test counts | Keep docs true |

Top level now: `ai/ backend/ data_engineering/ docs/ frontend/ scripts/`, plus `Dockerfile`, `docker-compose.yml`, `requirements-deploy.txt`, `.dockerignore`, `.gitignore`, `README.md`.

Checks: pytest **93 passed** in 15 files (ai 16, backend 23, data_engineering 54; local MongoDB, valid OpenAI key). `npm run build` passed.

Left for Step C (listed in the audit): 38 s geometry lookup for non-COTREX trails, weather answers ignoring "tomorrow", Leadville matching, empty FAISS coordinates.

## Loading USFS, OSM and NPS trails into the local MongoDB (2026-12-21)

Before running, the loaders were changed so they never overwrite an existing centroid (`ddb7fa5`): `trail_centroids` has a unique index on `name` and every reader looks up by name, so keying by `(name, source)` would have broken them. All three loaders now use `$setOnInsert` (`data_engineering/connectors/centroids.py`) and tag new centroids with `source`. A test checks this against a throwaway local database.

Run: `python -m data_engineering.load_all --sources <s>` per source, in the order NPS → USFS → OSM, each with up to 2 attempts. Local MongoDB only; the FAISS index was **not** rebuilt.

| Collection | Before | After |
|---|---|---|
| `trails` | 1,272 (cotrex 1,272) | 4,674 (cotrex 1,272, USFS 3,242, NPS 160, OSM 0) |
| `trail_centroids` | 19,103 (COTREX, no `source` field) | 22,426 (COTREX 19,103 unchanged, USFS 3,241, NPS 82) |

| Source | Result |
|---|---|
| NPS | OK on the first attempt (about 2 s): 455 segments → 160 trails (the index also has 160), 38 trailheads fetched. 78 of the 160 names already had a COTREX centroid, which was kept. |
| USFS | Attempt 1 exited 0 but parsed **0 of 6,579 segments**: the USFS service now returns lowercase field names (`trail_name`, …). Fixed in `41b0afe` (case-insensitive fields, plus a non-zero exit when nothing parses). Attempt 2: 14 POSTs in about 2 min → **3,242 trails** (the index has 3,220). 1 name already had a COTREX centroid. |
| OSM | **Skipped after 2 failures.** `overpass-api.de` answered 406 Not Acceptable and the mirror `overpass.kumi.systems` 429 Too Many Requests, on both attempts. Likely cause: Overpass rejecting the default `python-requests` User-Agent (TODO: verify). Not retried. |

Smoke check (backend on the loaded database): `/api/trails/search`, `/crowd` and `/seasonal` now return 200 for USFS `COLUMBINE TRAIL` and NPS `Ute Trail East` (crowd and seasonal were 404 before). Chat "trails near Leadville" is unchanged (three unrelated USFS trails; the answer says so) because retrieval uses the FAISS index, which was not rebuilt and has no Leadville text. 165 USFS trails in the San Isabel NF or named Massive/Elbert/Leadville are now in MongoDB but not in the index.

## Step C-critical (2026-12-22)

### OSM load

The OSM loader ran on 2026-12-21 at 21:06 MST, just after `e267202` fixed the Overpass User-Agent. A re-run on 2026-12-22 failed twice (`overpass-api.de` 502, the mirror returned non-JSON); the data did not change. Log: `logs/osm-load-2026-12-22.log` (git-ignored).

| Collection | Before (2026-12-21, after USFS/NPS) | After |
|---|---|---|
| `trails` | 4,674 (OSM 0) | 5,714 (COTREX 1,272, USFS 3,242, OSM 1,040, NPS 160) |
| `trail_centroids` | 22,426 | 22,956 (COTREX 19,103 without `source`, USFS 3,241, OSM 530, NPS 82) |

OSM: 1,040 trails with 972 distinct names; 530 new centroids; 442 names already had a COTREX centroid, which was kept.

### Security upgrade (`8e0b2c3`)

| Item | Before | After |
|---|---|---|
| `next`, `@next/env` | 15.5.14 | 15.5.31 |
| `postcss` | vulnerable | 8.5.35 (including next's nested copy, via override) |
| `sharp`, `semver` | transitive | overrides `^0.35.6`, `^7.8.6` |
| `npm audit` | 6 (1 critical, 4 high, 1 moderate) | 0 |
| `setuptools` in `.venv` | 82.0.0 | 84.2.1 |

The Dockerfile now upgrades `setuptools` to 84.1.0 or later. ESLint is not installed (`eslint-config-next` absent); it is planned for the Step 5 CI.

### Route geometry cache (`55a54c5`)

Before: 34-51 s per route (10 sequential USGS EPQS calls, 5 s timeout each, blocking requests inside async routes). Now: geometry cached per name in MongoDB `trail_geometry`; elevation from Open-Meteo in one request; COTREX timeout 5 s, elevation 4 s.

| Request | Before | After |
|---|---|---|
| Cold | 34-51 s | 0.6-1.9 s |
| Cached (also through the Next.js proxy) | n/a | 6-28 ms |

Errors: 404 when there is no route, 502 when COTREX is unreachable. The View Route modal is rendered in a portal, which fixes audit H2 on desktop (mobile H1 is still open).

### CLAUDE.md and subagents (`1d3cca5`)

Added `CLAUDE.md` and `.claude/agents/` (explorer, implementer, verifier).

### rebuild_index centroid join and dry run (`e80613b`)

`ai/rag/rebuild_index.py` now joins `trail_centroids` by name and copies a centroid into the index metadata only when its `source` matches the trail's. `python -m ai.rag.rebuild_index --dry-run` prints the per-source summary without OpenAI calls or writes.

### Index rebuild (`d80dd7e`)

Rebuilt on 2026-12-22 from all four sources: 5,714 vectors, 1,536 dimensions, `text-embedding-3-small`, about 182k tokens.

| | Before | After |
|---|---|---|
| Vectors | 5,661 (COTREX 1,272, USFS 3,220, OSM 1,009, NPS 160) | 5,714 (COTREX 1,272, USFS 3,242, OSM 1,040, NPS 160) |
| Documents with lat/lng | 0 | 5,144 |

| Source | Documents | With lat/lng | Empty |
|---|---|---|---|
| COTREX | 1,272 | 1,272 | 0 |
| USFS | 3,242 | 3,241 | 1 |
| OSM | 1,040 | 549 | 491 |
| NPS | 160 | 82 | 78 |
| Total | 5,714 | 5,144 | 570 |

`nearby_city` is still empty. The 570 empty documents have a name whose centroid belongs to another source (`trail_centroids` is unique on `name`).

Chat checks after the rebuild:

| Question | Result |
|---|---|
| "trails near Leadville" | still USFS trails 48-126 mi away (no Leadville alias; retrieval ignores coordinates) |
| "easy hikes near Boulder with views" | 3 COTREX trails, 2.4-6.5 mi from Boulder |

Chat retrieval is still text similarity plus `LOCATION_ALIASES` (`ai/services/geography.py`); only the weather agent uses the first document's lat/lng.

### Docs update (this change)

README, `agent-context.md`, `architecture.md`, `data-pipeline.md` and `setup.md` now use the counts above (5,714 trails; 108 tests in 18 files: ai 21, backend 29, data_engineering 58; measured 2026-12-22). `audit-2026-12.md` keeps its findings and gets dated status notes with commit hashes. Browser check on 2026-12-22: "5622 trails on map" (92 of 5,714 not shown).

### Found, not fixed

- Name-only joins: 570 index documents without coordinates (OSM 491, NPS 78, USFS 1); route lookup by name (GREYROCK USFS has no route; Mesa Trail returns one 0.29 mi COTREX segment).
- Leadville retrieval: no alias, and retrieval does not use coordinates.
- 92 trails not on the map (cause TODO: verify).
- OSM and NPS name collisions with COTREX centroids (442 OSM names, 78 NPS names share a COTREX centroid; see the 570 above).

## Stage 1 (2026-12-22): stable trail IDs, place-aware chat, deploy prep, CI

Full details, verifier tables and open issues: [docs/progress/stage-1.md](progress/stage-1.md).

| Area | Change | Commits |
|---|---|---|
| Trail IDs | Every trail has a unique `trail_id` (`cotrex:<feature_id>`, `osm:<osm_id>`, `usfs:<TRAIL_NO>…` or `usfs:n-<slug>`, `nps:n-<slug>`). Coordinates live in `trail_locations` and routes in `trail_geometry`, both keyed by trail_id and taken from the trail's own source. Backend, index and frontend use trail_id, with a name fallback for old links and favorites. | `08deeb9` `50e7012` `e7e76be` `5c1b593` `7c6dbee` `3e4a605` |
| Chat | "near <town>" questions are geocoded (Colorado town table, then Nominatim) and limited to trails within 25 mi (widened to 50), ranked 0.7 relevance + 0.3 proximity. | `e0d0b09` |
| Deploy prep | Cloud Run-ready Dockerfile ($PORT, non-root), `/health` reports MongoDB and index, `pymongo[srv]` → `pymongo`, `.gcloudignore`, `docs/deployment.md`. | `484d59a` `d63c529` |
| CI | Offline test suite (seeded `trailblaze_ci`, mocked LLM and embeddings, network guard), ESLint, `.github/workflows/ci.yml`. | `6336488` `ade3544` `4a539a2` |

| Measure | Before (2026-12-22, start) | After |
|---|---|---|
| Trails with coordinates | 5,144 (name join) | 5,222 (by trail_id; all but 1 non-OSM trail) |
| "trails near Leadville" | trails 48–126 mi away | 3 trails 8.9–11.7 mi away |
| Route for Mesa Trail (Colorado Springs) | one 0.29 mi segment of another trail | its own 11 segments, 3.98 mi |
| Tests | 108 | 189 (184 offline in CI, 5 live) |
| npm audit / lint | 0 / not set up | 0 / 0 errors |

Open: OSM backfill (Overpass down all day; 491 trails without coordinates) and USFS routes and ids (USFS service down); re-run commands are in the progress doc.

## Stage 2 (2026-12-22): deploy to Cloud Run, Atlas and Vercel

Full details, verifier tables and open issues: [docs/progress/stage-2.md](progress/stage-2.md). Commands and measurements: [docs/deployment.md](deployment.md).

| Area | Change | Commits |
|---|---|---|
| Dependencies | `requirements-deploy.txt` pinned `==` to the tested `.venv` (15 packages); unused `python-dateutil` dropped | `ce86b3a` |
| Data | Local dev DB: 403 test sessions, 638 chat_history rows, 42 test itineraries deleted (backed up in `backups/`). Atlas M0 `trailblaze` restored from the local DB: 37,646 documents, counts match | data only |
| Backend | Cloud Run `trailblaze-api` (us-central1): image `trailblaze-api:ce86b3a` via Cloud Build, runtime SA `trailblaze-run`, 4 secrets in Secret Manager, 1Gi, min 0 / max 2, request-based billing, unauthenticated, CORS limited to the Vercel domains | cloud only |
| Frontend | New Vercel project `trailblaze-ai` (CLI deploy), `vercel.json` with the Next.js preset, `NEXT_PUBLIC_API_BASE_URL` = Cloud Run URL; `.vercel/` ignored | `5648a0e` |
| Docs | `docs/deployment.md` describes the live setup (URLs, settings, measurements, cost table); README points at the live site | this commit |
| CI | First GitHub Actions runs pass (python and frontend jobs) | PR #1 |

| Measure | Value |
|---|---|
| Live site | https://trailblaze-ai-theta.vercel.app (backend https://trailblaze-api-901026873073.us-central1.run.app) |
| Image | 186 MB compressed in Artifact Registry |
| Cold start / warm `/health` / chat | 24.3 s / 0.14 s / 7.4–8.6 s |
| Memory | peak about 290 MB of 1Gi |
| Monthly cost estimate | $0 within free tiers (about $0.0005 for the Cloud Build source bucket; OpenAI billed separately) |

Open: spend cap `trailblaze-run-cap` not confirmed from the CLI, 24 s cold start, no response compression, USFS routes 502 while USFS is down (the last three resolved or improved in Stage 2.5), OSM backfill, old AWS and Vercel resources untouched.

## Stage 2.5 (2026-12-22): hardening (gzip, rate limits, lazy AI stack)

Branch `hardening/stage-2.5` (local, not pushed). Details: [docs/progress/stage-2.md](progress/stage-2.md#stage-25-hardening-2026-12-22). Commands: [docs/deployment.md](deployment.md).

| Area | Change | Commit |
|---|---|---|
| Backend | `GZipMiddleware` (minimum 1000 B). `/api/trails/featured`: 2,671,716 B to 198,019 B | `2e459bb` |
| Backend, frontend | Per-IP rate limits (assistant 10/min and 100/day; automatic trail-open calls 30/min and 300/day) and a global daily cap `LLM_DAILY_CAP` (1000). 429 with `Retry-After`; the UI shows the message. 18 tests | `a8db847` |
| Backend | AI stack loads lazily in a background task; `/health` reports healthy, starting or degraded; bytecode precompiled in the image. 9 tests | `dbd469a` |
| Cloud | Cloud Run revision `trailblaze-api-00003-mkt` (image `trailblaze-api:dbd469a`), Vercel production redeploy, Artifact Registry cleanup policy (keep 2 most recent) | cloud only |

| Measure | Before | After |
|---|---|---|
| `/api/trails/featured` from Cloud Run | 2,671,716 B | 198,019 B (gzip) |
| Cold start on Cloud Run | 24.3 s and 21.5 s | 7.2 s (measured 2026-12-22 21:16 UTC, revision 00003) (5.9 s from "Starting new instance" to "Started server process", then 0.8 s app startup; the trail list answered 0.32 s later) |
| Local import of `backend.app.main` | 0.73 s | 0.26 s |
| Tests (backend) | 58 | 87 |

Open: TrailDetail fires `/api/trails/narrate` twice per open, per-IP limits are best-effort for direct callers, a failed AI init stays failed until restart, spend cap `trailblaze-run-cap` unconfirmed, USFS routes 502, old AWS and Vercel resources untouched.

## Stage 2.6 (2026-12-22): wrap-up (test DB isolation, warm-up, USFS ids, OSM, Atlas re-sync)

Branch `wrapup/stage-2.6` from `main` `b731e87` (Stage 2.5, PR #2, CI green). Details: [docs/progress/stage-2.md](progress/stage-2.md#stage-26-wrap-up-2026-12-22). Commands: [docs/deployment.md](deployment.md).

| Area | Change | Commit |
|---|---|---|
| Tests | Backend tests had written 131 sessions, 250 chat rows and 3 itineraries into the dev DB `trailblaze` (the root `.env` sets `TEST_MONGO_DB_NAME=trailblaze`). `backend/conftest.py` now defaults to `trailblaze_test` (auto-seeded from the CI seed when empty) and refuses any test DB name not ending in `_test` or `_ci` unless `TRAILBLAZE_TESTS_ALLOW_DEV_DB=1`. Owner action: set the `.env` line to `trailblaze_test` or delete it | `f092c41` |
| Backend, frontend | `GET /api/warmup` awaits `ensure_ai_ready(timeout=25)`, returns `{state, ready, waited_ms[, error]}`, `Cache-Control: no-store`; no LLM call, no DB access, not rate limited. The frontend calls it once on page load (fire-and-forget, 30 s abort). The chat panel shows "Waking up the assistant..." only if a chat is sent while it is pending. Timing log `ai_warmup_timing` | `15013c2` |
| Data, backend, frontend | USFS re-run of `add_trail_ids`: all 3,242 USFS trails moved from `usfs:n-<slug>` to trail-number ids. Old ids kept in `legacy_trail_ids` (new non-unique index); id lookups fall back to the alias; `/api/trails/by-id` reports `resolved_from`; the frontend rewrites old ids in favorites and deep links | `62be91a` |
| Data | OSM backfill: 1,029 of 1,040 OSM trails have coordinates, 1,004 stored routes. FAISS index rebuilt once: 5,714 vectors, no `usfs:n-` ids | `80fdcc5` |
| Cloud | Atlas re-sync of the 7 reference collections (backup first), Cloud Build image `trailblaze-api:80fdcc5`, Cloud Run revision `trailblaze-api-00004-tl6`, Vercel production redeploy | cloud only |

| Measure | Before | After |
|---|---|---|
| `trail_locations` | 5,222 (own_paths 1,432, name_centroid 3,790) | 5,703 (own_paths 5,678, name_centroid 25) |
| `trail_geometry` | 1,432 | 5,678 (cotrex 1,272, NPS 160, USFS 3,242, OSM 1,004) |
| Backend tests (CI mode) | 87 | 96 |
| First chat after idle (Stage 2.5 baseline 20.0 s) | 20.0 s | A 8.3 s (meets the < 12 s target; the page-load /api/warmup finished the warm-up in 8.6 s while the user was typing), B 24.8 s (misses the target: about 5.5 s container start + 11.2 s warm-up + 9 s chat on one cold instance; only min-instances > 0 or faster imports would fix this) (cold start instance start to "Application startup complete" 2.4 s (A) and 6.3 s (B); the first request (/api/warmup) took 8.6 s (A) and 17.8 s (B) end to end) |

Resolved: USFS ids and routes, OSM backfill (11 OSM trails still have no coordinates), first chat after idle partly (8.3 s with the chat 15 s after page load, meeting the < 12 s target; 24.8 s with the chat 2 s after a cold page load).

Open: spend cap `trailblaze-run-cap` unconfirmed, old Vercel project and AWS resources, Atlas network list, double narrate call, best-effort per-IP and per-minute limits, sticky failed AI init, owner `.env` `TEST_MONGO_DB_NAME` line, GREYROCK manager field, 190 reviews and 18 conditions without `trail_id`, test junk left in the dev DB (not synced to Atlas), `/tmp/resync` left in the local mongo container.
