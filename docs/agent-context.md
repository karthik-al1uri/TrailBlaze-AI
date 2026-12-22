# TRAILBLAZE AI: PROJECT CONTEXT FOR AI CODING ASSISTANTS

Paste this at the start of a new chat window to give an AI assistant
full context before requesting features or changes.

This file was `claude.md` in the repository root until December 2026.
It was moved here and corrected against the code on 2026-12-19.
Statements marked **TODO: verify** could not be checked from the repository.
For full detail see `docs/architecture.md`, `docs/setup.md`,
`docs/data-pipeline.md` and `docs/deployment.md`.

---

## PROJECT OVERVIEW

TrailBlaze AI is a full-stack, AI-powered trail discovery platform
for Colorado. It combines trail data from four sources (COTREX, USFS,
NPS, OpenStreetMap) with real-time weather, LangGraph-based AI
recommendations, crowdsourced conditions and wildlife data on an
interactive map.

Built for the Big Data Analytics course, Spring 2026.

---

## TECH STACK

| Layer | Technology |
|---|---|
| Frontend | Next.js 15, React 19, TailwindCSS 4 |
| Maps | Leaflet + leaflet.markercluster |
| Backend | FastAPI, Python 3.11 |
| Database | MongoDB Atlas (M0 free tier per earlier notes; TODO: verify) |
| AI / RAG | LangGraph, FAISS, OpenAI GPT-4o-mini |
| Embeddings | OpenAI text-embedding-3-small |
| Weather | Open-Meteo API (free, no key) |
| Wildlife | iNaturalist API (free, no key) |
| Photos | Unsplash (cached in MongoDB by a script; key in .env) |
| Map tiles | OpenTopoMap "Topo" (default), OSM "Street", ESRI "Satellite", USGS Topo; Mapbox satellite-streets only if NEXT_PUBLIC_MAPBOX_TOKEN is set |
| Map overlays | WaymarkedTrails hiking routes, Stadia terrain, "Fire Risk" (broken: WMS request to an ArcGIS FeatureServer returns HTTP 400), "Avalanche Zones" (Stadia toner lines, not avalanche data), Trail Pins, Crowd Density |
| RAG pipeline | FAISS similarity search (top 3) with source/region and place-name filters. HyDE, BM25 and reranking are **planned, not built** (see PLANNED below) |

---

## DATABASE STATE

The database was not reachable on 2026-12-19, so counts are from earlier
notes (TODO: verify).

| Collection | Count | Notes |
|---|---|---|
| `trailblaze.trails` | 5,714 | COTREX 1,272 / USFS 3,242 / OSM 1,040 / NPS 160 (same split in the FAISS index; local MongoDB, 2026-12-22) |
| `trailblaze.trail_centroids` | 22,956 | COTREX 19,103 (no `source` field) / USFS 3,241 / OSM 530 / NPS 82. Cached lat/lng for map pins and nearby search |
| `trailblaze.trail_photos` | 4,977 | Unsplash photos (3 per trail) |
| `trailblaze.trailheads` | unknown | COTREX trailheads |
| `trailblaze.conditions` | variable | Crowdsourced trail reports (can be seeded) |
| `trailblaze.reviews` | variable | User reviews + ratings (BUILT; can be seeded) |
| `trailblaze.sessions` / `chat_history` | variable | Chat sessions and messages |
| `trailblaze.itineraries` | variable | Saved itineraries |

There is no `ratings` collection; the TrailBlaze Score is computed per request.
MongoDB storage was about 4 MB (TODO: verify).

### Trail document schema (all optional unless marked required)
```
name: str                    # required
difficulty: str              # "easy" | "moderate" | "hard" | "unknown"
length_miles: float
elevation_gain_ft: float
min_elevation_ft, max_elevation_ft: float
surface: str
dogs: str                    # e.g. "yes", "on leash"
hiking, bike, horse, motorcycle, atv: bool
source: str                  # "cotrex" | "USFS" | "NPS" | "OSM"
manager: str                 # e.g. "White River National Forest"
region: str                  # e.g. "Rocky Mountains" (empty for COTREX)
cotrex_fid, feature_id, trail_type, access, url, winter_activities
reviews: list                # synthetic reviews from the COTREX pipeline
hp_rating: float             # REI Hiking Project (0-5, mostly null)
hp_summary, hp_condition, hp_url: str
osm_id: str
nps_id: str
sentiment_summary: dict      # written by sentiment_analyzer.py
best_months, worst_months, monthly_scores  # written by GET /api/trails/seasonal
wildlife_alert: bool         # written by cache_wildlife_alerts.py
wildlife_alert_species: list[str]
trailblaze_score: float      # NOT stored; computed when trails are served
```

---

## FAISS VECTOR INDEX

- **Location:** `ai/index/index.faiss` + `ai/index/index.pkl` (committed to git, 34 MB + 2 MB)
- **Vectors:** 5,714 (COTREX 1,272 / USFS 3,242 / OSM 1,040 / NPS 160), 1,536 dimensions; rebuilt 2026-12-22 (commit `d80dd7e`, about 182k tokens)
- **Model:** text-embedding-3-small
- **Metadata coordinates:** `lat`/`lng` are filled for 5,144 documents (COTREX 1,272, USFS 3,241, OSM 549, NPS 82). 570 are empty because the trail name's centroid belongs to another source (`trail_centroids` is unique on `name`; `rebuild_index.py` copies a centroid only when its source matches). `nearby_city` is empty for every document
- **Rebuild command:** `python -m ai.rag.rebuild_index` (add `--source NPS` to merge one source)

---

## BACKEND: FastAPI (port 8000)

### File structure
```
backend/app/
├── main.py
├── config.py
├── database.py
├── models/       chat.py, itinerary.py, session.py, trail.py
├── services/     ai_service.py, crowd_predictor.py, scoring.py,
│                 seasonal_analyzer.py, wildlife_alerts.py
└── routes/
    ├── health.py
    ├── trails.py        (also defines trailheads_router)
    ├── sessions.py
    ├── chat.py
    ├── itineraries.py
    ├── geometry.py
    ├── photos.py
    ├── weather.py
    ├── conditions.py
    ├── reviews.py
    ├── isochrone.py
    ├── narrate.py
    ├── nps.py
    ├── sun.py
    └── similar.py
backend/scripts/  cache_trail_centroids.py, cache_trail_photos.py,
                  cache_wildlife_alerts.py, seed_conditions.py, seed_reviews.py
```

### All endpoints (38 operations, from the OpenAPI schema)

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Static health response (does not check MongoDB or FAISS) |
| GET | `/api/trails` | Paginated trail list |
| GET | `/api/trails/featured` | All mapped trails for map |
| GET | `/api/trails/nearby` | Trails within radius |
| GET | `/api/trails/by-region/{region}` | Filter by region |
| GET | `/api/trails/search/{name}` | Search by name |
| GET | `/api/trails/best-day/{trail_name}` | Best day in next 7 days |
| GET | `/api/trails/crowd/{trail_name}` | Crowd prediction |
| GET | `/api/trails/seasonal/{trail_name}` | Seasonal heatmap |
| GET | `/api/trails/surprise` | Random high-scoring trail |
| GET | `/api/trails/similar/{trail_name}` | FAISS-similar trails |
| POST | `/api/trails/narrate` | AI trail preview |
| GET | `/api/trails/{cotrex_fid}` | Single trail (catch-all) |
| GET | `/api/trailheads` | Paginated trailheads |
| GET | `/api/trailheads/{cotrex_fid}` | Single trailhead |
| GET | `/api/geometry` | Polyline + elevation profile |
| GET | `/api/geometry/gpx` | GPX file download |
| GET | `/api/geometry/gpx-data` | GPX XML + stats as JSON |
| GET | `/api/photos` | Cached trail photos |
| GET | `/api/weather` | Current weather + 4-day forecast + advisory |
| POST | `/api/conditions/report` | Submit condition |
| GET | `/api/conditions/recent` | Latest reports across trails |
| GET | `/api/conditions/{trail_name}` | Conditions for a trail |
| POST | `/api/reviews` | Submit review |
| GET | `/api/reviews/{trail_name}` | Reviews for a trail |
| GET | `/api/reviews/{trail_name}/summary` | Rating summary + sentiment |
| POST | `/api/chat` | AI trail recommendation |
| POST | `/api/sessions` | Create chat session |
| GET | `/api/sessions/{session_id}` | Get session |
| GET | `/api/sessions/{session_id}/history` | Chat history |
| POST | `/api/itineraries` | Save itinerary |
| GET | `/api/itineraries` | List itineraries |
| GET | `/api/itineraries/{id}` | Get itinerary |
| DELETE | `/api/itineraries/{id}` | Delete itinerary |
| POST | `/api/itineraries/generate` | AI-generated itinerary text |
| GET | `/api/isochrone/` | Drive-time polygon (ORS or circle fallback) |
| GET | `/api/nps/alerts` | NPS park alerts (`park_code`, default `romo`) |
| GET | `/api/sun` | Sunrise/sunset (sunrise-sunset.org) |

### Route ordering in trails.py (FastAPI matches in order)

1. `GET /featured` (literal)
2. `GET ""` (list, no param)
3. `GET /best-day/{trail_name}`
4. `GET /crowd/{trail_name}`
5. `GET /seasonal/{trail_name}`
6. `GET /nearby` (literal)
7. `GET /by-region/{region}`
8. `GET /search/{name}`
9. `GET /surprise` (literal)
10. `GET /{cotrex_fid}`: catch-all, must stay last in this file

`/api/trails/narrate` (POST) and `/api/trails/similar/{trail_name}` live in
`narrate.py` and `similar.py`; they do not clash with the catch-all because
of the method and the extra path segment.

### Chat fallback
If `initialize_ai()` fails at startup (for example no `OPENAI_API_KEY`) or the
pipeline raises, `/api/chat` returns a canned answer about Royal Arch Trail and
Mount Sanitas Trail with `quality_check.status = "mock"`.

---

## AI PIPELINE: LangGraph

### File structure
```
ai/
├── langgraph/
│   ├── agents.py            router, vector, weather, synthesizer
│   ├── graph.py             LangGraph state machine
│   └── state.py             TrailBlazeState TypedDict
├── rag/
│   ├── retriever.py         retrieve_context(), format_context()
│   └── rebuild_index.py     FAISS rebuild script
├── services/
│   ├── geography.py         manager → region mapping, place-name aliases
│   └── weather.py           Open-Meteo helpers, Colorado place list
├── quality_checks/rag_quality.py   basic grounding checks
├── vector_store/            demo helpers for run_demo.py and tests
├── index/
│   ├── index.faiss
│   └── index.pkl
└── run_demo.py              Task 1 demo
```

### LangGraph flow
```
User query
  -> Router (NP keywords → national_park; else GPT-4o-mini: trail|weather|both)
  -> Vector agent (FAISS top-3, filters)        [trail, both, national_park]
  -> Weather agent (Open-Meteo)                 [weather, both, national_park]
  -> Synthesizer (GPT-4o-mini, temperature 0, 9 rules, EN/ES)
```

### retrieve_context() signature (actual)
```python
def retrieve_context(
    faiss_index: FAISS,
    query: str,
    top_k: int = 3,
    location_managers: Optional[List[str]] = None,
    source_filter: Optional[List[str]] = None,
    region_filter: Optional[str] = None,
) -> List[Document]:
```

### Intents supported

- `"trail"`: general trail search
- `"weather"`: weather-only query
- `"both"`: trail + weather combined (also the fallback)
- `"national_park"`: RMNP / Estes Park; NPS source filter and "Rocky Mountains" region filter applied automatically

### National park keywords (trigger national_park intent)
```
"rocky mountain national park", "rmnp", "estes park",
"national park", "bear lake", "trail ridge",
"longs peak", "hallett peak"
```

### State fields (TrailBlazeState, actual)
```
user_query, chat_history, route, retrieved_docs, trail_context,
weather_context, source_filter, region_filter, language, answer
```

### Weather agent caveat
The agent uses trail coordinates from retrieved documents when present, but
the index has none, so it always falls back to a place name in the query
(default "Central Colorado") and today's conditions only.

---

## FRONTEND: Next.js (port 3000)

### File structure
```
frontend/nextjs-app/src/
├── app/
│   ├── page.tsx             main page: sidebar + map + detail + chat
│   ├── layout.tsx
│   ├── globals.css
│   └── gpx-preview/page.tsx GPX preview + download (not linked from the UI)
├── components/
│   ├── TrailMap.tsx         Leaflet map
│   ├── TrailDetail.tsx      detail panel
│   ├── TrailCards.tsx       sidebar trail list
│   ├── ChatPanel.tsx        floating AI chat
│   ├── ClusterDrawer.tsx    bottom drawer for clusters of ≤ 5
│   ├── ConditionsFeed.tsx   live conditions feed
│   ├── ElevationProfile.tsx SVG elevation chart (detail panel)
│   ├── GpxViewerModal.tsx   "View Route" modal (with its own inline elevation chart)
│   ├── ItineraryBuilder.tsx AI itinerary modal
│   ├── RouteMap.tsx         map for /gpx-preview
│   └── TrailComparison.tsx  compare up to 4 trails
└── lib/
    └── api.ts               all fetch functions + types
```

All backend calls in `api.ts` use relative `/api/...` paths; `next.config.ts`
rewrites them to `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:8000`).

### Exported functions from `api.ts`
```
sendChat, fetchTrails, searchTrails, fetchBestDayPrediction,
fetchCrowdPrediction, fetchSeasonalHeatmap, fetchIsochrone,
fetchFeaturedTrails, fetchGeometry, fetchPhotos, fetchWeather,
fetchTrailsByRegion, fetchTrailConditions, submitTrailCondition,
fetchWildlifeNearTrail, fetchReviews, fetchReviewSummary, submitReview,
fetchSunTimes, generateItinerary, fetchSurpriseTrail, fetchNPSAlerts,
fetchNarrative, fetchNearbyTrails, fetchSimilarTrails,
fetchRecentConditions, fetchGpxData
```

### Map features (built)

- 4 base layers: Topo (default), Street, Satellite, USGS Topo; plus Mapbox satellite-streets if a token is set
- Overlays: Hiking Routes, 3D Terrain (Stadia tiles), Fire Risk (NIFC; draws nothing, every request returns HTTP 400), Avalanche Zones (Stadia toner lines, not avalanche data), Trail Pins, Crowd Density
- "N trails on map" pill at the bottom left; layer control always expanded on desktop
- Pins: one emerald color (`#059669`) for all trails; the selected trail gets a larger teal pin
- Route polylines are difficulty-colored: green = easy, amber = moderate, red = hard
- Cluster icons: emerald circles with the trail count, sized 34/40/48 px
- ClusterDrawer bottom sheet for clusters of 5 or fewer trails
- Tooltips show name, difficulty, distance, nearby city and any wildlife alert

### Trail detail panel sections (built)

Hero photo; name, difficulty badge and weather-adjusted difficulty; TrailBlaze
Score; Hiking Project rating and summary (when present); stats grid
(distance, est. time, elevation gain, surface); elevation profile; AI Preview;
current weather, advisory and weather safety score; 4-day forecast; best day;
crowd prediction; seasonal heatmap; daylight (sunrise, sunset, day length);
NPS alerts (NPS-managed trails); condition buttons and recent conditions;
wildlife grid (iNaturalist); reviews with summary, sentiment chips and form;
nearby trails; "Trails Like This"; route info with "View Route"; share and
compare buttons.

### Sidebar sections (built)

App header (with fitness, dark mode and itinerary buttons); chat button;
Saved chip; region chips; Surprise Me; drive-time filter; search input;
difficulty filter (All/Easy/Moderate/Hard); trail count; Live Trail
Conditions feed; trail cards (with Sort by Score).

### Region chips with bounding boxes

| Region | Bounds |
|---|---|
| Rocky Mountains | `[[40.1,-105.9],[40.7,-105.4]]` |
| Boulder | `[[39.9,-105.4],[40.1,-105.0]]` |
| Denver Foothills | `[[39.6,-105.3],[39.9,-104.9]]` |
| Colorado Springs | `[[38.7,-105.0],[39.0,-104.6]]` |
| Aspen | `[[39.0,-107.0],[39.3,-106.6]]` |
| Telluride | `[[37.8,-108.0],[38.0,-107.6]]` |
| Steamboat Springs | `[[40.4,-107.0],[40.6,-106.6]]` |

---

## DATA ENGINEERING

In this repository (`data_engineering/`, underscore):
```
connectors/cotrex_api.py         COTREX ArcGIS FeatureServer (layers 0/1/2)
connectors/mongo_loader.py       upsert trails (by cotrex_fid) and trailheads
cleaning_chunking/normalizer.py  cleaning, unit conversion, difficulty estimate
cleaning_chunking/chunker.py     one embedding paragraph per trail
scrapers/review_generator.py     SYNTHETIC template reviews (no scraping)
pipeline/fetch_cotrex.py         fetch → normalize → chunk → JSON
pipeline/full_pipeline.py        + name-based dedup + synthetic reviews (+ --mongo)
pipeline/sentiment_analyzer.py   DistilBERT sentiment + themes → sentiment_summary
datasets/                        6 JSON outputs (1,272 enriched COTREX trails)
```

USFS (3,242), NPS (160) and OSM (1,040) loaders, restored in December 2026:
`data_engineering/connectors/nps_rmnp_connector.py` (NPS ArcGIS REST),
`usfs_connector.py` (USFS EDW API, POST + Colorado bbox, page size 500) and
`osm_overpass_connector.py` (Overpass with mirror fallback; dedup by osm_id,
name + rounded centroid, fuzzy name > 85% within 0.05°). Run them with
`python -m data_engineering.load_all --sources nps,usfs,osm`; they refuse a
non-local MONGO_URI unless `--allow-remote` is passed.

Backend scripts: `backend/scripts/cache_trail_photos.py` (Unsplash, 15 nature
queries, urban filter, 3 photos per trail), `cache_trail_centroids.py`,
`cache_wildlife_alerts.py`, `seed_reviews.py`, `seed_conditions.py`.

---

## ENVIRONMENT VARIABLES

One file only: `.env` in the repository root (git-ignored, plain `KEY=value` lines, no template). The full table (name, required?, used by) is in `docs/setup.md#3-environment-variables`; keep it the only list. Required: `OPENAI_API_KEY` and `MONGO_URI` (local default `mongodb://127.0.0.1:27017`).

---

## STARTUP
```bash
bash scripts/start.sh     # starts both servers with health checks
bash scripts/stop.sh      # stops both servers
```

Logs: `logs/backend.log` | `logs/frontend.log` (git-ignored; created by `start.sh`)

### Quick fixes

| Problem | Fix |
|---|---|
| Page goes blank | `cd frontend/nextjs-app && rm -rf .next && npm run dev` |
| Chat answers always mention Royal Arch / Mount Sanitas | AI init failed: check `OPENAI_API_KEY` and `ai/index/`, then the backend log |
| Chat finds nothing useful | `python -m ai.rag.rebuild_index` |
| No photos | `python -m backend.scripts.cache_trail_photos` |
| Port conflict | `bash scripts/stop.sh` then `bash scripts/start.sh` |

### Tests
```bash
docker compose up -d --wait                            # local MongoDB 7.0
pytest ai/tests backend/tests data_engineering/tests   # 108 tests, 18 files (ai 21, backend 29, data_engineering 58)
```
Backend tests use only the local MongoDB via `TEST_MONGO_URI` (default
`mongodb://127.0.0.1:27017`, enforced in `backend/conftest.py`); they need the
trails/trailheads datasets loaded (see docs/setup.md). Never call
`load_dotenv(..., override=True)`: it would let the root `.env` replace a local `MONGO_URI`.

---

## KNOWN LIMITATIONS

- MongoDB M0 free tier: 512 MB limit (about 4 MB used per earlier notes; TODO: verify)
- Unsplash demo tier: 50 requests/hour (TODO: verify)
- iNaturalist: about 10,000 requests/day (TODO: verify)
- 92 trails are not shown on the map (5,622 of 5,714 in the browser on 2026-12-22); cause TODO: verify
- 690 of 1,040 OSM trails (and 7 USFS) have region "Colorado" (fallback); counted in the index 2026-12-22
- `hp_rating` is null for most trails; Hiking Project API shut down Dec 2020 (TODO: verify)
- Index coordinates exist for 5,144 documents but chat retrieval ignores them (text similarity plus `LOCATION_ALIASES`); the weather agent uses the first retrieved document's lat/lng, so weather is not tied to the best match for a place
- Reviews in the dataset are synthetic; reviews and conditions can be seeded
- "Avalanche Zones" overlay shows generic tiles, not avalanche data; "Fire Risk" draws nothing
- Dark-mode toggle has no visible effect (no `dark:` styles)
- On mobile the map renders over the Search/Saved list, the detail panel and modals
  (Leaflet's map pane z-index 400 vs `z-30`/`z-40` panels); see docs/design-review.md for all 27 findings
- `/health` does not check dependencies
- No tests run in CI

---

## PLANNED, NOT IMPLEMENTED: advanced retrieval

Earlier versions of this file described the following as built, with files
`ai/rag/hyde.py`, `ai/rag/bm25_index.py` and `ai/rag/reranker.py`. **None of
these files or features exist.** Keep this as the design for future work;
add each stage only if an evaluation shows a gain.

**Stage 1: HyDE (hypothetical document embeddings)**
- GPT-4o-mini generates a hypothetical ideal trail description
- That description is embedded instead of the raw short query
- Falls back to the raw query if the GPT call fails
- Expected extra latency: about 2 s per query (earlier estimate)

**Stage 2: Hybrid BM25 + vector search with RRF fusion**
- Vector search: embed the HyDE doc → FAISS top-20
- BM25 search: keywords over trail name/region/manager
- Reciprocal rank fusion combines both lists
- BM25 catches exact trail names; vectors catch semantic intent
- add `rank-bm25` to the requirements when this is built

**Stage 3: Cross-encoder reranking**
- Model: `cross-encoder/ms-marco-MiniLM-L-6-v2` (about 80 MB, CPU)
- Scores each (original query, trail text) pair
- Reranks the fused top-20 → final top-5
- Load the model once as a singleton, not per query
- add `sentence-transformers` when this is built (it pulls in PyTorch; check the image size)

Planned signature:
```python
def retrieve_context(query: str, k: int = 5,
    source_filter: list[str] | None = None, region_filter: str | None = None,
    use_hyde: bool = True, use_hybrid: bool = True, use_reranker: bool = True) -> str:
```

---

## FEATURE BACKLOG (with status checked 2026-12-19)

To implement one, say: "Implement BACKLOG FEATURE #N — [name]".
Features marked BUILT are kept for reference.

### #1 AI Trail Narrator — BUILT
`POST /api/trails/narrate` in `backend/app/routes/narrate.py`
(body `{trail_name, weather_summary, season}`; GPT-4o-mini,
`max_tokens=120`, `temperature=0.4`). Shown in `TrailDetail.tsx` as
"🤖 AI Preview" with a loading skeleton.
Original spec: a 2 to 3 sentence, specific, safety-aware preview saying
why today is a good or bad day for the trail. Earlier cost estimate: about
$0.001 per trail view (TODO: verify).

### #2 Dynamic Difficulty Adjustment — BUILT
`adjustDifficulty()` in `TrailDetail.tsx`: +2 for snow depth > 8 cm,
+1 for snow > 2 cm, +1 for temperature < 20 °F, +1 for wind > 35 mph,
+1 for precipitation > 0.3; levels easy → moderate → hard → extreme.
Shown next to the difficulty badge, e.g. "Hard Today" with the reasons.

### #3 Weather Safety Score — BUILT
Frontend score in `TrailDetail.tsx` with labels Good (≥ 80), Fair (≥ 50),
Poor (≥ 20), Dangerous. A separate backend score
(`calculate_weather_safety()` in `services/scoring.py`) feeds the
TrailBlaze Score.

### #4 GPX Route Export — PARTLY BUILT
Backend: `GET /api/geometry/gpx?names=` returns a GPX 1.1 file with
`Content-Disposition: attachment`; `GET /api/geometry/gpx-data` returns
the GPX plus stats. Frontend: "View Route" opens `GpxViewerModal`
(map, stats, elevation) **without a download button**; the
"⬇ Download GPX" button exists only on `/gpx-preview?trail=<name>`,
which nothing links to. Remaining work: add a download link in the
modal or route info section.

### #5 Saved / Favorite Trails — BUILT
`localStorage` key `trailblaze_favorites` (JSON array of names); hearts on
cards and in the detail panel; "Saved (N)" chip filters the list.

### #6 NPS Park Alerts — BUILT (without caching)
`GET /api/nps/alerts?park_code=romo` in `backend/app/routes/nps.py`.
The detail panel requests it when the trail's manager name contains
"national park" or "nps" (not `source === "NPS"`), shows up to 3 alerts
in red/amber/blue. The planned 1-hour cache is **not** implemented.

### #7 Surprise Me Mode — BUILT (simpler than spec)
`GET /api/trails/surprise` (GET, not POST): samples 5 random trails
(optional difficulty), returns the one with the best TrailBlaze Score
and the fixed tagline "Hidden gem picked just for you!". The spec's
weather check, review-count filter and LangGraph explanation are not
built. UI: "Surprise Me" button in the sidebar opens the detail panel.

### #8 Itinerary Builder (AI-powered) — PARTLY BUILT
`POST /api/itineraries/generate` (direct OpenAI call, `max_tokens=600`,
`temperature=0.5`) returns itinerary text; `ItineraryBuilder.tsx`
(1/2/3/5/7 days, difficulty, region, interests) and a chat shortcut use it.
Not built: an `"itinerary"` router intent, a LangGraph itinerary agent,
drive-time estimates, and automatic saving to `trailblaze.itineraries`.

### #9 Voice Input in Chat — BUILT
Microphone button in `ChatPanel.tsx` using `webkitSpeechRecognition`
(or `SpeechRecognition`); the transcript is appended to the input.

### #10 Multi-language Chat (EN/ES) — BUILT (not persisted)
EN/ES toggle in `ChatPanel.tsx`, sent as `language`; synthesizer rule 9
answers in Spanish when `es`. The choice is not saved to `localStorage`.

### #11 Sunrise/Sunset — BUILT (different approach)
Uses `GET /api/sun` (sunrise-sunset.org), not SunCalc. The "☀️ Daylight"
card shows sunrise, sunset and day length. Not built: golden-hour
windows and a safe-turnaround time in the UI (the API model has a
`golden_hour_start` field).

### #12 3D Terrain View — NOT BUILT AS SPECIFIED
There is no Mapbox GL JS. The map has a "3D Terrain" overlay that is a
Stadia/Stamen terrain raster layer, and a Mapbox satellite-streets raster
layer when `NEXT_PUBLIC_MAPBOX_TOKEN` is set. Original spec: a "2D / 3D"
toggle switching to a Mapbox GL terrain flyover; only implement if the
token is set and no new npm package is needed (it would be).

### #13 Fire Risk / Avalanche Map Overlays — PARTLY BUILT
"Fire Risk" points `L.tileLayer.wms` at the NIFC year-to-date perimeters
ArcGIS **FeatureServer query** URL, which is not a WMS service; every request
returns HTTP 400 and nothing draws (fix: fetch `f=geojson` into `L.geoJSON`).
"Avalanche Zones" currently loads Stadia `stamen_toner_lines` tiles, **not**
Colorado Avalanche Information Center data. Both are optional overlays.

---

## COMPLETED FEATURES (history)

Line numbers below were recorded in April 2026 and have not been
re-checked; files have changed since. Use them as hints only.

### ✅ Fitness Matching (April 2026)
localStorage only (`trailblaze_fitness`). Files: `page.tsx` (FitnessProfile
interface, state, gear icon, settings panel), `TrailCards.tsx`
(`matchesFitnessProfile()`, `estimateHikeTime()`, dimming, badges, pace
estimate), `api.ts` (elevation_gain_ft and surface on TrailReference).

### ✅ Isochrone / Drive-Time Filter (April 2026)
Endpoint is **`GET /api/isochrone/`** (not `/api/trails/isochrone`).
With `ORS_API_KEY` it returns an OpenRouteService polygon; without it, or
on ORS errors, it returns a circle approximation with `approximate: true`
and a message. Files: `backend/app/routes/isochrone.py`, `main.py`,
`api.ts` (`fetchIsochrone`), `page.tsx` (state, `pointInPolygon`,
geocoding, sidebar UI), `TrailMap.tsx` (`isochronePolygon` layer).

### ✅ Crowd Prediction Engine (April 2026)
`backend/app/services/crowd_predictor.py` (day of week, month, difficulty,
length, US holidays, weather); `GET /api/trails/crowd/{trail_name}`;
`fetchCrowdPrediction()`; card in `TrailDetail.tsx`.

### ✅ Seasonal Heatmap (April 2026)
`backend/app/services/seasonal_analyzer.py` (last year's Open-Meteo archive
weather + review months); `GET /api/trails/seasonal/{trail_name}`;
`fetchSeasonalHeatmap()`; grid in `TrailDetail.tsx`.

### ✗ Cluster Style Change (donut clusters): NOT IN CURRENT CODE
Earlier notes said cluster icons became SVG donut charts with
green/amber/red arcs. The current `TrailMap.tsx` draws single-color
emerald circles with a count (34/40/48 px). Either the change was lost
or never merged (TODO: verify with git history).

### ✅ User Reviews + Trip Reports (April 2026)
`backend/app/routes/reviews.py` (POST `/api/reviews`, GET
`/api/reviews/{trail_name}`, GET `/api/reviews/{trail_name}/summary`);
`api.ts` (Review, ReviewSummary, fetchReviews, fetchReviewSummary,
submitReview); `TrailDetail.tsx` (reviews section and form);
`TrailCards.tsx` (star ratings). Collection: `trailblaze.reviews`.

### ✅ Sentiment Analysis on Reviews (April 2026)
`data_engineering/pipeline/sentiment_analyzer.py` (DistilBERT SST-2 +
keyword themes), surfaced through the review summary endpoint and theme
chips in `TrailDetail.tsx`. Stored as `sentiment_summary`
`{positive_pct, themes, last_analyzed, review_count_analyzed}`.
Run: `python -m data_engineering.pipeline.sentiment_analyzer`
(needs `transformers`, which is not in any requirements file).

### ✅ Best Day Predictor (April 2026)
`GET /api/trails/best-day/{trail_name}` (7-day Open-Meteo scoring);
`BestDayPrediction` + `fetchBestDayPrediction()`; banner in `TrailDetail.tsx`.

### ✅ TrailBlaze Score (April 2026)
`backend/app/services/scoring.py`; computed in `trails.py` for
featured/search/nearby/region/single trail and surprise responses.
**Not stored** in the trail document. Score badge and "Sort by Score"
in `TrailCards.tsx`; badge in `TrailDetail.tsx`.

### ✅ Wildlife Alerts on Map Pins (April 2026)
`backend/app/services/wildlife_alerts.py` and
`backend/scripts/cache_wildlife_alerts.py` (black bear, mountain lion,
moose; last 14 days). Shown as a warning line in the pin **tooltip**;
there is no badge on the pin icon itself. Refresh with
`python -m backend.scripts.cache_wildlife_alerts` (no scheduler is set up).

---

## NOT BUILDING (out of scope)

- Native mobile app (an experimental Expo app was removed in December 2026; it is in git history)
- User authentication / accounts with passwords
- Push notifications
- Offline map download
- Photo uploads with AI tagging (needs storage)
- Permit detection via Recreation.gov (API access restricted)

---

## HOW TO REQUEST IMPLEMENTATION

Say: "Implement BACKLOG FEATURE #N — [feature name]"

The agent must:
1. Read this file completely first
2. Read all relevant existing files before writing any code
3. Follow existing patterns:
   - db reference: same as in `backend/app/routes/trails.py`
   - responses: use the Pydantic models in `backend/app/models/trail.py`
     and `_with_trailblaze_score()` in `trails.py` (the `serialize_trail()`
     helper named in earlier notes does not exist)
   - API calls: use relative `/api/...` paths as in `api.ts` (`BASE = ""`)
   - Trail type: use the existing `Trail` interface from `api.ts`
4. Never install new npm packages
5. Never hardcode credentials; always use `.env`
6. Run `npx tsc --noEmit` after frontend changes
7. Run `npm run build` after the TypeScript check
8. Run `rm -rf .next` after every build
9. Report every file modified with exact line numbers
10. Run verification tests before marking complete
11. Fix all test failures before reporting done
12. After any build failure: stop and report; do not keep changing

---

## AGENT RULES

- Read files before writing; never assume file contents
- One feature at a time; do not combine multiple features
- Fix all failures before moving on
- After every build: `rm -rf frontend/nextjs-app/.next`
- If a command runs > 60 s with no output: print a timeout warning
- Never break existing functionality
- Never touch files not related to the current feature
- Report exact file paths and line numbers for every change
- When in doubt about an existing pattern: read the file first
- Docs must match the code: do not describe features that do not exist
