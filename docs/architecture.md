# TrailBlaze AI: Architecture

This document describes the system as it exists in the code. File paths are given so each statement can be checked. Items marked **TODO: verify** could not be confirmed from the repository. Features that earlier docs described but that are not in the code are listed under [Planned, not implemented](#planned-not-implemented).

Contents:
1. [Purpose](#purpose)
2. [System overview](#system-overview)
3. [AI pipeline (RAG)](#ai-pipeline-rag)
4. [Backend](#backend)
5. [API reference](#api-reference)
6. [Frontend](#frontend)
7. [End-to-end data flows](#end-to-end-data-flows)
8. [MongoDB collections](#mongodb-collections)
9. [External services](#external-services)
10. [Design decisions](#design-decisions)
11. [How it differs from AllTrails](#how-it-differs-from-alltrails)
12. [Known limitations](#known-limitations)
13. [Planned, not implemented](#planned-not-implemented)
14. [Repository layout](#repository-layout)
15. [Project background (Spring 2026 plan)](#project-background-spring-2026-plan)

---

## Purpose

Trail apps such as AllTrails show static trail information. They cannot tell you whether a trail is icy today, how busy it is likely to be this weekend, or what wildlife was seen nearby recently. TrailBlaze AI combines trail data with live weather, wildlife observations, park alerts and community reports, behind a conversational assistant and an interactive map.

Example questions it is designed for:
- "Find a moderate trail near Boulder under 5 miles."
- "Easy trails in Rocky Mountain National Park."
- "Is it a good day to hike near Aspen?"

## System overview

```
┌──────────────────────────────────────────────────────────────────┐
│                         USER (browser)                           │
└──────────────────────────────┬───────────────────────────────────┘
                               │  Next.js rewrite: /api/* → $NEXT_PUBLIC_API_BASE_URL/api/*
┌──────────────────────────────▼───────────────────────────────────┐
│ FRONTEND  Next.js 15 (frontend/nextjs-app/)                      │
│  page.tsx · TrailMap · TrailCards · TrailDetail · ChatPanel      │
│  ConditionsFeed · TrailComparison · ItineraryBuilder · GpxViewer │
│  lib/api.ts (all backend calls) · iNaturalist + Nominatim direct │
└──────────────────────────────┬───────────────────────────────────┘
                               │ HTTP (fetch)
┌──────────────────────────────▼───────────────────────────────────┐
│ BACKEND  FastAPI, port 8000 (backend/app/)                       │
│  15 route modules, 38 API operations                             │
│  services/: ai_service · scoring · crowd_predictor ·             │
│             seasonal_analyzer · wildlife_alerts                  │
└───────┬──────────────────────────┬───────────────────────┬───────┘
        │ Motor (async)            │ in-process            │ HTTPS
┌───────▼─────────┐   ┌────────────▼───────────┐   ┌───────▼───────────────┐
│ MongoDB Atlas   │   │ AI pipeline (ai/)      │   │ External APIs         │
│ trails,         │   │ LangGraph:             │   │ Open-Meteo, NPS,      │
│ trail_centroids,│   │  router → vector →     │   │ sunrise-sunset.org,   │
│ reviews, ...    │   │  weather → synthesizer │   │ OpenRouteService,     │
└─────────────────┘   │ FAISS index (ai/index/)│   │ COTREX ArcGIS,        │
                      │ 5,714 vectors          │   │ OpenAI                │
                      └────────────────────────┘   └───────────────────────┘
```

The frontend proxies `/api/*` to the backend through the rewrite in `frontend/nextjs-app/next.config.ts`, which targets `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:8000`). `src/lib/api.ts` sends every request to a relative `/api/...` path (`BASE = ""`), so all backend calls go through that rewrite. (`api.ts` also defines an `API_BASE` constant from the environment, but nothing uses it.)

### Request flow: AI chat

1. The user types a question in `ChatPanel.tsx`.
2. `sendChat()` in `api.ts` calls `POST /api/chat` with `{ query, session_id, language }`.
3. `backend/app/routes/chat.py` loads the session's earlier messages from the `chat_history` collection and calls `ai_service.run_query()`.
4. The compiled LangGraph graph (`ai/langgraph/graph.py`) runs the router, then the vector and/or weather agents, then the synthesizer.
5. The route saves the answer to `chat_history` and returns `{ answer, route, trails_referenced, weather_context, session_id, quality_check }`.
6. The frontend shows the answer and highlights the referenced trails on the map.

If the graph was not initialized at startup, or the pipeline raises an error, `chat.py` returns a canned fallback answer (naming Royal Arch Trail and Mount Sanitas Trail) with `quality_check = {"status": "mock", ...}`. The answer text itself does not say it is a fallback.

---

## AI pipeline (RAG)

### What RAG means here

Retrieval-augmented generation: instead of relying only on what the language model learned in training, the system first retrieves relevant trail records from its own index, then asks the model to answer using only those records.

### Shared state

`ai/langgraph/state.py` defines `TrailBlazeState`, a typed dict passed between nodes:

| Field | Meaning |
|---|---|
| `user_query` | the user's question |
| `chat_history` | earlier messages, `{"role", "content"}` |
| `route` | `trail`, `weather`, `both` or `national_park` |
| `retrieved_docs` | trail documents returned by FAISS |
| `trail_context` | retrieved docs formatted as text |
| `weather_context` | weather text for the synthesizer |
| `source_filter`, `region_filter` | optional retrieval filters |
| `language` | `en` or `es` |
| `answer` | final answer |

### Nodes (`ai/langgraph/agents.py`) and routing (`ai/langgraph/graph.py`)

**1. Router.** If the query contains one of these keywords, the route is `national_park` with `source_filter=["NPS"]` and `region_filter="Rocky Mountains"`, without an LLM call: `rocky mountain national park`, `rmnp`, `estes park`, `national park`, `bear lake`, `trail ridge`, `longs peak`, `hallett peak`. Otherwise GPT-4o-mini classifies the query as `trail`, `weather` or `both`, using the last 4 history messages (each cut to 200 characters). Any other reply becomes `both`.

**2. Vector agent.** Calls `retrieve_context()` in `ai/rag/retriever.py` with `top_k=3`:
- With source/region filters (national park route): searches a pool of `min(top_k × 40, 300)` candidates and keeps the matching ones. If none match, it returns unfiltered results with a note prepended to the first document.
- With a recognised place name (via `resolve_location_managers()` in `ai/services/geography.py`): strips the place name from the query, adds a region description, searches up to `min(top_k × 30, 200)` candidates, and keeps trails whose land manager belongs to that place. It falls back to the best unfiltered matches if too few remain.
- Otherwise: plain FAISS similarity search for the top 3.

`format_context()` turns each document into a block with name, source, manager, region, location, difficulty, distance, elevation gain and the document text.

**2b. Place-aware retrieval.** When the query names a place ("trails near Leadville"), `ai/services/geocode.py` resolves it from a built-in Colorado town table, else Nominatim (Colorado viewbox, 1 request/s, cached). `retrieve_near()` in `ai/rag/retriever.py` keeps only docs whose metadata `lat`/`lng` are within 25 miles (widened once to 50 if none), runs FAISS search restricted to those, and ranks by `0.7 * relevance + 0.3 * proximity`, where relevance is `1 - rank/n` and proximity is `1 - distance/radius`. Results carry `distance_from_place_mi`. If nothing is nearby, the agent falls back to the previous retrieval path and sets `place_no_nearby`. Docs without coordinates are never returned by this path. Queries without a place are unchanged.

**3. Weather agent.** Looks for `lat`/`lng` in the retrieved documents' metadata and, if found, fetches current conditions and a 4-day Open-Meteo forecast for that point. **In the index rebuilt on 2026-12-22, 5,144 of 5,714 documents have `lat` and `lng` (570 are `None`)**, so the agent uses the first retrieved document's location when it has one, and otherwise falls back to `fetch_weather(query)` in `ai/services/weather.py`. That function matches a known Colorado place name in the query, defaulting to "Central Colorado" (39.55, -105.55), and returns today's conditions plus safety notes (lightning, rain, UV, wind gusts, freezing, heat). The 4-day forecast block runs only when the first document has coordinates.

**4. Synthesizer.** GPT-4o-mini at temperature 0 (`OPENAI_CHAT_MODEL`, default `gpt-4o-mini`). The system prompt has 9 rules: only recommend trails from the retrieved context; use the exact name, distance, difficulty, elevation and location; be honest when results are in a different area than requested; warn about and advise against hazardous weather, with a `### Weather Conditions` section and specific numbers; use the history for follow-ups; format in markdown; stay concise; answer in the requested language (English or Spanish). The last 6 history messages (3 turns) are included.

| Route | Trigger | Nodes run |
|---|---|---|
| `trail` | LLM classifies as trail question | router → vector → synthesizer |
| `weather` | LLM classifies as weather only | router → weather → synthesizer |
| `both` | LLM says both, or an unexpected reply | router → vector → weather → synthesizer |
| `national_park` | keyword match | router → vector (NPS filter) → weather → synthesizer |

### After the graph

`backend/app/services/ai_service.py` builds `trails_referenced` from the retrieved documents and runs `ai/quality_checks/rag_quality.py`. These are basic checks (at least one document retrieved, answer grounding against retrieved trail names), not an evaluation score.

### What this RAG pipeline is not

- It does not use HyDE: the user's query (or a place-adjusted version of it) is embedded directly.
- It has no BM25 keyword index and no reranker; ranking is FAISS similarity plus filters.
- It does not invent trails by design: the synthesizer is told to use only retrieved trails. There is no automated measurement yet of how well it follows that rule.

### Key design choices

| Decision | Reason |
|---|---|
| FAISS similarity over a database query | finds trails by meaning, not exact keywords |
| top-k = 3 | keeps the prompt small and focused |
| location-aware filtering | stops "Rocky Mountains" matching a trail named "Rocky Gulch" |
| strict synthesizer rules | ground the answer in retrieved facts |
| LangGraph state machine | each agent is a separate node; adding one means a new node and edge |
| Open-Meteo | free, no API key |

---

## Backend

FastAPI app in `backend/app/main.py`. On startup (`lifespan`) it connects to MongoDB (`database.py`, a Motor client that pings the server) and calls `initialize_ai()`, which loads the FAISS index from `ai/index/` and compiles the LangGraph graph. If AI initialization fails (for example, no `OPENAI_API_KEY`), the app still starts and chat uses the fallback described above. If MongoDB is unreachable, startup fails.

Configuration (`backend/app/config.py`) reads environment variables and loads the repository-root `.env` without overriding variables that are already set. CORS origins come from `CORS_ORIGINS` (comma-separated, default `http://localhost:3000`).

| Module | Role |
|---|---|
| `routes/` | 15 route modules: health, trails (also trailheads), sessions, chat, itineraries, geometry, photos, weather, conditions, reviews, isochrone, narrate, nps, sun, similar |
| `services/ai_service.py` | loads the FAISS index, compiles the graph, runs queries, extracts trail references |
| `services/scoring.py` | TrailBlaze Score and weather safety score |
| `services/crowd_predictor.py` | rule-based crowd level |
| `services/seasonal_analyzer.py` | monthly suitability scores |
| `services/wildlife_alerts.py` | iNaturalist checks for bear, mountain lion and moose near trails (cached by a script) |
| `models/` | Pydantic models: chat, itinerary, session, trail |
| `scripts/` | cache and seed scripts (see [data-pipeline.md](data-pipeline.md)) |

**TrailBlaze Score** (`calculate_trailblaze_score()`, 0 to 100): starts at 50; adds up to 10 for length (1.5 per mile), up to 10 for elevation gain (1 per 200 ft), 5 for a paved or gravel surface, 5 if dogs are allowed; adds a weather safety term (−10 to +10); with reviews, adds up to 15 for average rating and 5 for more than 10 reviews; adds a per-source bonus from `SOURCE_SCORES` (default 5). It is computed when trails are served, not stored.

**Weather safety score** (backend, `calculate_weather_safety()`): starts at 100 and subtracts for temperature (below 20/32/40 °F or above 85/90/95 °F), wind (above 20/30/45 mph) and precipitation.

---

## API reference

38 operations, read from the app's OpenAPI schema. All paths are under the backend root (port 8000 locally).

### Health
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | returns `{"status": "healthy", "app", "version"}`. Does not check MongoDB or the FAISS index. |

### Trails (`routes/trails.py`)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/trails/featured` | trails with coordinates for the map. `limit` (default 10000, max 10000), `difficulty`. Uses `trails` and `trail_centroids`, adds TrailBlaze Score and region. |
| GET | `/api/trails` | paginated list. `page`, `page_size` (default 20, max 100), `difficulty` (easy/moderate/hard/unknown), plus other filters. |
| GET | `/api/trails/best-day/{trail_name}` | scores the next 7 days from an Open-Meteo forecast. Returns `trail_name, best_date, score, reason, daily_scores`. |
| GET | `/api/trails/crowd/{trail_name}` | crowd level for a date (optional `date`) and the next 7 days. Returns `trail_name, target_date, level, score, best_time, weekly_forecast`. |
| GET | `/api/trails/seasonal/{trail_name}` | 12 monthly scores from last year's Open-Meteo archive weather, adjusted by the months in which the trail was reviewed. Returns `trail_name, monthly_scores, best_months` (top 4), `worst_months`, and also saves these three fields on the trail document. |
| GET | `/api/trails/nearby` | `lat`, `lng`, `radius_miles` (default 5), `limit`, `exclude_name`. Bounding box on `trail_centroids`, then haversine distance. |
| GET | `/api/trails/by-region/{region}` | trails for a named region. `difficulty`, `source`, `limit`. |
| GET | `/api/trails/search/{name}` | name search, paginated (`page`, `page_size`). |
| GET | `/api/trails/surprise` | samples 5 random trails (optional `difficulty`) and returns the highest-scoring one, with the fixed tagline "Hidden gem picked just for you!". |
| GET | `/api/trails/{cotrex_fid}` | one trail. Catch-all, registered last among single-segment trail routes. |
| POST | `/api/trails/narrate` | body `{trail_name, weather_summary, season}`. GPT-4o-mini, `max_tokens=120`, `temperature=0.4`. Returns `{narrative}`. (`routes/narrate.py`) |
| GET | `/api/trails/similar/{trail_name}` | FAISS search for "trail similar to {name} Colorado hiking", excluding the trail itself. `limit` (default 5). Returns `{trail_name, similar_trails}`. (`routes/similar.py`) |
| GET | `/api/trailheads` | paginated trailheads. |
| GET | `/api/trailheads/{cotrex_fid}` | one trailhead. |

### Chat and sessions
| Method | Path | Notes |
|---|---|---|
| POST | `/api/chat` | body `{query (1 to 1000 chars), session_id?, language? ("en"/"es")}`. See [request flow](#request-flow-ai-chat). |
| POST | `/api/sessions` | creates a session (UUID). |
| GET | `/api/sessions/{session_id}` | session record. |
| GET | `/api/sessions/{session_id}/history` | chat history. |

### Itineraries (`routes/itineraries.py`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/itineraries` | list / save itineraries. |
| GET / DELETE | `/api/itineraries/{itinerary_id}` | get / delete one. |
| POST | `/api/itineraries/generate` | body `{days (default 3), difficulty, region, interests}`. Calls the OpenAI chat completions API directly (`max_tokens=600`, `temperature=0.5`). Returns `{itinerary, days}`. Not part of the LangGraph graph. |

### Geometry and GPX (`routes/geometry.py`)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/geometry` | `ids` (comma-separated trail_ids, up to 5) or legacy `names` (resolved to a trail_id). Returns `trails[]` with `trail_id`, `source`, `paths` (one per segment), `coordinates` (all paths flattened, for old clients) and `elevation_profile`, plus `trailheads`. Geometry is read from `trail_geometry` (keyed by `trail_id`); if missing it is fetched once from the trail's own source (COTREX layer 2 by name AND manager, or the USFS EDW layer by name; NPS/OSM have no on-demand source) and cached. A 10-point Open-Meteo elevation profile (longest path) and COTREX trailheads (layer 0, COTREX trails only) are computed lazily and stored. No features is cached as not found for 24 h. Trails without a route are left out; 502 when a source is unreachable and nothing could be returned. |
| GET | `/api/geometry/gpx` | `id` (or legacy `names`). Returns a GPX 1.1 file, one `<trkseg>` per path, with `Content-Disposition: attachment`. 404 when there is no route, 502 when the source is unreachable. |
| GET | `/api/geometry/gpx-data` | `id` (or legacy `names`). Returns `{gpx, stats: {distance_mi (sum of path lengths, no jumps between segments), elevation_gain_ft, elevation_loss_ft, min_elevation_ft, max_elevation_ft, waypoint_count (total points)}, elevation_profile}`. |

### Other routes
| Method | Path | Notes |
|---|---|---|
| GET | `/api/photos` | `name`, `location`. Reads cached photos from the `trail_photos` collection (filled by the Unsplash cache script). Returns an empty list if none are cached. |
| GET | `/api/weather` | `lat`, `lng`, `location`. Open-Meteo current conditions and 4-day forecast. Returns `{location, current, forecast, safety_notes, hiking_advisory}`. |
| POST | `/api/conditions/report` | body `{trail_name, condition, note}`. `condition` must be one of Clear, Muddy, Snow, Icy, Downed Tree, Washed Out. |
| GET | `/api/conditions/recent` | latest reports across all trails. `limit` (default 15). |
| GET | `/api/conditions/{trail_name}` | reports for one trail. `limit` (default 5). |
| POST | `/api/reviews` | body `{trail_name, rating (1 to 5), title, body, hike_date, difficulty_felt}`; `difficulty_felt` is checked against a fixed list. |
| GET | `/api/reviews/{trail_name}` | `limit` (default 10, max 50), `sort` (`newest` default, else oldest first). |
| GET | `/api/reviews/{trail_name}/summary` | average rating, totals, breakdowns, and the trail's cached `sentiment_summary`. |
| GET | `/api/isochrone/` | `lat`, `lng`, `duration_minutes` (default 60). OpenRouteService `driving-car` isochrone when `ORS_API_KEY` is set; otherwise, or on error, a 32-point circle with `approximate: true` and a message. The frontend calls `/api/isochrone` without the trailing slash. |
| GET | `/api/nps/alerts` | `park_code` (default `romo`). NPS alerts API (`limit=10`). Returns `{alerts: [{title, description, category, url}], park_code}`, or an `error` if `NPS_API_KEY` is not set. Not cached. |
| GET | `/api/sun` | `lat`, `lng`. sunrise-sunset.org. Returns `sunrise, sunset, solar_noon, day_length, golden_hour_start`. |

A Postman collection is in `backend/postman-tests/TrailBlaze_API.postman_collection.json`, and `scripts/test_features.sh` runs curl checks against running servers.

---

## Frontend

Next.js 15 app router, client-rendered (`"use client"` in `src/app/page.tsx`). Pages: `/` (`src/app/page.tsx`) and `/gpx-preview` (`src/app/gpx-preview/page.tsx`).

### Components and what they call

```
page.tsx  (34 useState hooks; sidebar, map, detail panel, chat, settings)
  ├── TrailMap.tsx
  │     props: featuredTrails, selectedTrail, highlightedTrails, onTrailClick,
  │            onClusterClick, mapBounds, isochronePolygon
  │     calls: fetchGeometry() → GET /api/geometry
  ├── TrailCards.tsx
  │     props: trails, weatherContext, title, onTrailClick, fitnessProfile,
  │            favorites, onToggleFavorite
  │     calls: fetchPhotos(), fetchReviewSummary()  (first 10 cards)
  ├── TrailDetail.tsx
  │     props: trail, onClose, onTrailClick, isFavorite, onToggleFavorite,
  │            onShare, onCompare, isComparing
  │     calls: fetchPhotos, fetchWeather, fetchGeometry, fetchNearbyTrails,
  │            fetchTrailConditions, submitTrailCondition, fetchBestDayPrediction,
  │            fetchCrowdPrediction, fetchSeasonalHeatmap, fetchReviews,
  │            fetchReviewSummary, submitReview, fetchNarrative, fetchNPSAlerts,
  │            fetchSunTimes, fetchSimilarTrails, fetchWildlifeNearTrail (iNaturalist)
  │     uses:  ElevationProfile.tsx, GpxViewerModal.tsx (→ fetchGpxData; draws its own elevation chart)
  ├── ChatPanel.tsx
  │     props: onTrailsReferenced, sessionId, onSessionCreated
  │     calls: sendChat() → POST /api/chat, generateItinerary()
  ├── TrailComparison.tsx   props: trails, onRemove, onClose
  ├── ItineraryBuilder.tsx  props: onClose, defaultRegion; calls generateItinerary()
  ├── ConditionsFeed.tsx    props: onTrailClick; calls fetchRecentConditions(12)
  └── ClusterDrawer.tsx     bottom sheet for small clusters
gpx-preview/page.tsx → RouteMap.tsx; download button opens GET /api/geometry/gpx
```

### Features

**Map** (`TrailMap.tsx`). Centered at 39.55, −105.78. Trails load from `GET /api/trails/featured?limit=10000` (re-fetched when the difficulty filter changes). Pins are a single emerald color; tooltips show name, difficulty, distance, nearby city and any wildlife alert. Clusters are emerald circles sized 34, 40 or 48 px by count. Clicking a cluster of 5 or fewer trails opens `ClusterDrawer`; larger clusters load their trails into the sidebar. Base layers: Street (OpenStreetMap), Topo (OpenTopoMap), Satellite (ESRI World Imagery), USGS Topo, plus a Mapbox satellite-streets layer only when `NEXT_PUBLIC_MAPBOX_TOKEN` is set. Overlays: Hiking Routes (WaymarkedTrails), 3D Terrain (Stadia/Stamen terrain tiles), Fire Risk, Avalanche Zones, Trail Pins, and Crowd Density (circles sized by each trail's `review_count`). **"Fire Risk" never draws:** it requests a WMS layer from the NIFC ArcGIS *FeatureServer query* endpoint, which is not a WMS service, and every request returned HTTP 400 in the December 2026 review. **The "Avalanche Zones" overlay loads Stadia `stamen_toner_lines` tiles, not avalanche data**, despite a code comment naming CAIC. A pill at the bottom left of the map shows "N trails on map". On desktop the layer control is always expanded; on mobile it collapses. Known layout and stacking problems are listed in [design-review.md](design-review.md).

**Selected trail on the map.** The route is drawn as a polyline colored by difficulty (green easy, amber moderate, red hard) over a wider white outline, with a white-filled start circle and a color-filled end circle, blue "P" trailhead markers, and a larger teal pin; the map fits the route. After a chat answer, all referenced trails are drawn and fitted.

**Sidebar** (`page.tsx`):
- Region chips: Rocky Mountains, Boulder, Denver Foothills, Colorado Springs, Aspen, Telluride, Steamboat Springs. Each zooms to a fixed bounding box and loads `GET /api/trails/by-region/{region}` with limit 200.
- Search: client-side filter by trail name or nearby city.
- Difficulty filter: All, Easy, Moderate, Hard.
- Drive-time filter: 30 min, 1 hr, 1.5 hr or 2 hr from an address. The address is geocoded with Nominatim (browser call), the polygon comes from `/api/isochrone`, and `pointInPolygon()` filters the list ("Showing N trails within M min drive"). An amber note appears when the backend used the radius approximation.
- Trail count ("N trails found").
- "Surprise Me" button (`GET /api/trails/surprise`): highlights the trail, shows the tagline, opens its detail panel.
- Saved trails: heart buttons, stored in `localStorage` (`trailblaze_favorites`), with a "Saved (N)" filter chip.
- Live Trail Conditions feed (`ConditionsFeed.tsx`): the 12 most recent reports across trails.
- Fitness profile (gear icon, "My Fitness Profile", stored as `trailblaze_fitness`): level (beginner, intermediate, advanced), max distance (up to 30 mi), max elevation gain (up to 5,000 ft), surface (any, paved, dirt, gravel), and a toggle to filter. Cards outside the profile are dimmed and tagged "Outside your level"; matches show "✓ Matches your profile" and a pace-based hike-time estimate (`TrailCards.tsx`).
- Trail cards: photo, name, location, difficulty, distance, elevation gain, star rating, TrailBlaze Score badge, and a "Sort by Score" toggle. Cards scroll horizontally on mobile and stack vertically on desktop.
- Dark mode toggle, stored as `trailblaze_dark`. It only adds a `dark` class and a dark background to the page root; no component has `dark:` styles, so the interface stays light.
- On mobile, a bottom navigation bar with Map, Search, Chat and Saved tabs. The Search and Saved overlays and the trail detail panel currently render underneath the map on mobile (see [design-review.md](design-review.md), H1).

**Trail detail panel** (`TrailDetail.tsx`, 340 px wide on desktop, full screen on mobile). Sections include:
- Hero photo; name; difficulty badge; TrailBlaze Score; REI Hiking Project fields (`hp_rating`, `hp_summary`) when present.
- **Weather-adjusted difficulty** (`adjustDifficulty()`): raises the difficulty by 2 for snow depth over 8 cm, by 1 for snow over 2 cm, temperature under 20 °F, wind over 35 mph, or precipitation over 0.3, capped at "Extreme"; shown as e.g. "Hard Today" with the reasons.
- Stats: distance, estimated time, elevation gain, surface.
- Elevation profile (`ElevationProfile.tsx`, SVG).
- **AI Preview**: 2 to 3 sentences from `POST /api/trails/narrate`, with a loading skeleton.
- Current weather (temperature, feels-like, description and icon, wind and gusts, humidity, UV index) and 4-day forecast, hiking advisory, and a frontend **weather safety score** labelled Good (80+), Fair (50+), Poor (20+) or Dangerous.
- Best day in the next 7 days; crowd level (Quiet under 25, Moderate 25+, Busy 50+, Very Busy 75+, with "Before 8am or after 4pm" suggested from Busy upward) and a 7-day outlook; 12-month seasonal heatmap.
- Daylight card (sunrise, sunset, day length) from `/api/sun`.
- NPS alerts (up to 3; red, amber or blue by category), requested only when the trail's manager name contains "national park" or "nps", and always for park code `romo`.
- Condition buttons (Clear, Muddy, Snow, Icy, Downed Tree, Washed Out), a confirmation message ("Thanks for reporting! ✓"), and recent reports.
- Wildlife grid: `fetchWildlifeNearTrail(lat, lng, 2)` asks iNaturalist for the 12 most recent research-grade observations with `radius=2` and shows up to 6 species. There is no date filter. (The variable is named `radiusMiles`; iNaturalist documents `radius` in kilometres. TODO: verify the unit.)
- Reviews: summary (average, rating and difficulty breakdowns, sentiment theme chips), the 5 newest reviews, "Show more reviews", and a "+ Write Review" form.
- Nearby trails (5-mile radius) and "Trails Like This" (4 FAISS-similar trails).
- Route info and a **"View Route"** button that opens `GpxViewerModal`: a map, GPX stats and an elevation chart from `/api/geometry/gpx-data`. The modal has no download button.
- Share: copies a link with `?trail=<name>` to the clipboard and shows "Link copied to clipboard!" for 2.5 s; opening such a link selects the trail.
- Compare: adds the trail to a comparison bar (up to 4) showing distance, elevation and TrailBlaze Score.

**GPX download page** (`/gpx-preview?trail=<name>`): route map, elevation data, and a "⬇ Download GPX" button that opens `GET /api/geometry/gpx`. Nothing in the main UI links to this page yet.

**Chat panel** (`ChatPanel.tsx`): full screen on mobile, 380 × 540 px floating card on desktop. Markdown answers, multi-turn history, EN/ES toggle, a microphone button using the browser's `webkitSpeechRecognition` (transcript is appended to the input), and an itinerary shortcut.

**Itinerary builder** (`ItineraryBuilder.tsx`): choose 1, 2, 3, 5 or 7 days, difficulty, region and interests; calls `POST /api/itineraries/generate` and shows the returned text as-is (pre-wrapped, not rendered as markdown).

---

## End-to-end data flows

### A. Clicking a trail on the map
1. A pin click calls `onTrailClick(trail)`; `page.tsx` sets `selectedTrail`.
2. `TrailDetail` mounts and its effects call the fetch helpers listed above (photos, weather, geometry, nearby, conditions, best day, crowd, seasonal, reviews, review summary, narrative, sun times, similar trails, wildlife, and NPS alerts when applicable). The panel fills in as each request resolves.
3. `TrailMap` reacts to the new `selectedTrail`: it shows the selected pin, fetches geometry, draws the route with trailhead markers, and fits the map.

### B. Asking the chat
1. `ChatPanel` appends the user message and calls `sendChat(query, sessionId, language)`.
2. The backend runs the graph (see [AI pipeline](#ai-pipeline-rag)) and returns the answer and `trails_referenced`.
3. `onTrailsReferenced()` updates `highlightedTrails` in `page.tsx`; `TrailCards` shows them as AI recommendations and `TrailMap` draws their routes.

### C. Submitting a review
1. The "+ Write Review" form collects rating, title, body, hike date and difficulty felt.
2. `submitReview()` → `POST /api/reviews`, which validates the rating (1 to 5) and `difficulty_felt`, then inserts into `reviews` with a UTC timestamp.
3. On success the form resets and the reviews and summary are fetched again.

### D. Surprise Me
1. `fetchSurpriseTrail(filterDifficulty)` → `GET /api/trails/surprise`.
2. The backend samples 5 trails (`$sample`), picks the best TrailBlaze Score and returns it with the fixed tagline.
3. The frontend highlights the trail, shows the tagline in the sidebar, and opens the detail panel.

### E. Drive-time filter
1. The user enters an address (for example "Denver, CO") and picks a duration.
2. The browser geocodes it with Nominatim, then calls `fetchIsochrone(lat, lng, minutes)`.
3. The backend returns an ORS polygon, or a circle approximation if `ORS_API_KEY` is missing or ORS fails.
4. `TrailMap` draws the polygon; `pointInPolygon()` (ray casting) filters the sidebar trails.

---

## MongoDB collections

Database name from `MONGO_DB_NAME` (default `trailblaze`). Collections used in code:

| Collection | Written by | Read by |
|---|---|---|
| `trails` | `data_engineering/connectors/mongo_loader.py` (COTREX); `data_engineering/load_all.py` (USFS, OSM, NPS) | trail routes, `ai/rag/rebuild_index.py`, scripts |
| `trail_centroids` | `backend/scripts/cache_trail_centroids.py` | featured, nearby, wildlife cache |
| `trail_geometry` | the data load (origin `load`) and `services/geometry_cache.py` (on-demand fetch, elevation, trailheads), keyed by `trail_id` | `/api/geometry` and its GPX endpoints |
| `trailheads` | `mongo_loader.py` | trailhead routes |
| `trail_photos` | `backend/scripts/cache_trail_photos.py` | `/api/photos` |
| `reviews` | `/api/reviews`, `backend/scripts/seed_reviews.py` | review routes, seasonal analyzer, sentiment script |
| `conditions` | `/api/conditions/report`, `backend/scripts/seed_conditions.py` | condition routes |
| `sessions`, `chat_history` | chat and session routes | chat and session routes |
| `itineraries` | itinerary routes | itinerary routes |

Document counts noted in earlier docs (TODO: verify against the production database; it was not reachable during the cleanup): `trails` 5,661 (earlier docs; local MongoDB is 5,714 on 2026-12-22); `trail_photos` 4,977; storage about 4 MB on an Atlas M0 (512 MB) cluster; 92 trails without coordinates. The `trail_centroids` count of 19,103 was reproduced on 2026-12-19 by running `cache_trail_centroids.py` against COTREX into a local database.

Trail fields returned by the API (`backend/app/models/trail.py`): `cotrex_fid, feature_id, name, trail_type, surface, difficulty, length_miles, min_elevation_ft, max_elevation_ft, elevation_gain_ft, hiking, horse, bike, motorcycle, atv, dogs, access, manager, region, url, winter_activities, reviews, source, hp_rating, hp_summary, hp_condition, hp_url, osm_id, nps_id, trailblaze_score, wildlife_alert, wildlife_alert_species`. Trails may also carry a `sentiment_summary` written by the sentiment script.

---

## External services

| Service | Used for | Called from | Key |
|---|---|---|---|
| OpenAI | GPT-4o-mini (router, synthesizer, narrator, itineraries); `text-embedding-3-small` (index and queries) | `ai/langgraph/agents.py`, `ai_service.py`, `routes/narrate.py`, `routes/itineraries.py`, `ai/rag/rebuild_index.py` | `OPENAI_API_KEY` |
| MongoDB Atlas | primary database | `backend/app/database.py`, scripts | `MONGO_URI` |
| Open-Meteo forecast | current weather, forecasts, best day, crowd | `routes/weather.py`, `routes/trails.py`, `ai/services/weather.py`, `ai/langgraph/agents.py` | none |
| Open-Meteo archive | last year's daily weather for the seasonal heatmap | `services/seasonal_analyzer.py` | none |
| iNaturalist | wildlife grid (browser); bear, lion and moose alerts (backend script) | `src/lib/api.ts`, `services/wildlife_alerts.py` | none |
| NPS API | park alerts | `routes/nps.py` | `NPS_API_KEY` |
| sunrise-sunset.org | sunrise and sunset | `routes/sun.py` | none |
| OpenRouteService | drive-time isochrones | `routes/isochrone.py` | `ORS_API_KEY` (optional) |
| Nominatim (OpenStreetMap) | geocoding for the drive-time filter | `src/app/page.tsx` (browser) | none |
| COTREX ArcGIS | trail ingestion, route geometry, trailheads, centroids | `data_engineering/connectors/cotrex_api.py`, `routes/geometry.py`, `backend/scripts/cache_trail_centroids.py` | none |
| Open-Meteo elevation | elevation profiles (one request per trail, cached) | `services/geometry_cache.py` | none |
| Unsplash | trail photos (cache script only) | `backend/scripts/cache_trail_photos.py` | `UNSPLASH_ACCESS_KEY` |
| Tile servers | OpenStreetMap, OpenTopoMap, ESRI World Imagery, USGS basemap, WaymarkedTrails, Stadia, NIFC (ArcGIS), Mapbox (optional) | `TrailMap.tsx` | `NEXT_PUBLIC_MAPBOX_TOKEN` for Mapbox only |

Base URLs in the code: `https://api.open-meteo.com/v1/forecast`, `https://archive-api.open-meteo.com/v1/archive`, `https://api.inaturalist.org/v1/observations`, `https://developer.nps.gov/api/v1/alerts`, `https://api.sunrise-sunset.org/json`, `https://api.heigit.org/openrouteservice/v2/isochrones/driving-car`, `https://nominatim.openstreetmap.org/search`, `https://api.open-meteo.com/v1/elevation`, `https://api.openai.com/v1/chat/completions` (narrator and itineraries), `https://api.unsplash.com`, and the COTREX FeatureServer `https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services/CPW_Trails_08222024/FeatureServer`. Earlier docs also listed Lorem Picsum and Wikimedia Commons as photo sources; neither appears in the code.

Rate limits and prices noted in earlier docs, **TODO: verify** (none are enforced or measured in the code): Unsplash demo tier 50 requests/hour; iNaturalist about 10,000 requests/day (another doc said 100/min); Open-Meteo 10,000 calls/day; NPS 1,000 requests/hour; Nominatim 1 request/second; GPT-4o-mini about $0.15 per million input tokens and about $0.001 per narrated trail.

---

## Design decisions

### How each technology is used

| Technology | Role in TrailBlaze |
|---|---|
| Next.js 15 | Runs the web app with client-side rendering, so the map, sidebar and chat update without page reloads; rewrites `/api/*` to the backend. |
| React 19 | Every panel, card and button is a component; `page.tsx` holds 34 `useState` hooks (selected trail, filters, favorites and so on) passed down as props. |
| Tailwind CSS 4 | Utility classes for difficulty badges and the responsive layout. There are no `dark:` styles, so the dark-mode toggle has no visible effect. |
| Leaflet + markercluster | Map, pins, route polylines, isochrone polygons and clusters. Chosen over Google Maps because it is free and open source with no per-load cost. |
| FastAPI | Serves the 38 API operations with async handlers. |
| Pydantic | Validates request and response shapes at runtime: rating range (1 to 5), required fields, allowed values (condition types, `difficulty_felt`). |
| Uvicorn | ASGI server. The Docker image runs a single process (no `--workers`). |
| Motor | Async MongoDB driver (see below). |
| MongoDB Atlas | Trails, centroids, photos, reviews, conditions, sessions, chat history, itineraries. |
| FAISS | In-process similarity search over 5,714 vectors of 1,536 dimensions. |
| LangGraph | The router → vector → weather → synthesizer state machine over a typed shared state. |
| OpenAI | GPT-4o-mini for routing, answers, trail previews and itineraries; `text-embedding-3-small` for the index and queries. |
| Open-Meteo | Temperature, wind, UV, snowfall and forecasts for any coordinate, with no API key. |
| iNaturalist | Research-grade wildlife observations near a trail, with no API key. |
| Nominatim | Turns a typed address into coordinates for the drive-time filter. |
| NPS API | Park alerts for national park trails (free key). |
| Docker | Packages the backend and the FAISS index into one image. |
| Vercel | Hosts the Next.js app. Earlier docs mention a global CDN and automatic HTTPS; those are Vercel platform features, not settings in this repository. |
| DistilBERT | Sentiment classification of reviews in an offline script. It is **not** used as a reranker. |

**Why RAG instead of sending all trail data to the model?** Sending all 5,714 trails would far exceed a single prompt and cost much more per request. Retrieval sends only the 3 most relevant trails, and the synthesizer is told to use only those, which limits invented trails.

**Why LangGraph instead of one function with if/else routing?** History, retrieved documents, weather, filters, language and the answer all flow between steps. LangGraph makes each agent a function over a typed shared state, with routing as graph edges; adding an agent means one node and one edge.

**Why MongoDB instead of PostgreSQL?** Trails from different sources have different fields (COTREX has geometry IDs, NPS has park codes, others have neither). Documents hold exactly the fields each trail has. The nearby-trails query uses a latitude/longitude bounding box on `trail_centroids` plus a haversine check, not a geospatial index.

**Why FAISS instead of a hosted vector database?** 5,714 vectors at 1,536 dimensions fit in memory (`ai/index/index.faiss` is 34 MB on disk), run in-process with no network hop, and cost nothing. Query latency has not been measured (an earlier doc said under 10 ms; TODO: verify).

**Why a pre-built index loaded from disk?** Re-embedding every trail at startup would be slow and cost API calls. The index is built offline with `python -m ai.rag.rebuild_index` and loaded by `initialize_ai()`. (An earlier doc estimated a 60+ second cold start otherwise; TODO: verify.)

**Why Motor instead of synchronous PyMongo?** A synchronous driver blocks FastAPI's event loop. Opening a trail fires many requests at once (the detail panel uses 15 fetch helpers); Motor lets them run concurrently.

**Why a Next.js rewrite proxy?** The browser calls `/api/*` on the frontend's own origin, which avoids CORS problems in development and lets the backend URL change through `NEXT_PUBLIC_API_BASE_URL`.

**Why a custom TrailBlaze Score instead of star ratings?** Star averages reward popularity. The score combines objective traits (length, elevation, surface, dog access), weather safety and review rating with only a small bonus for review volume, so lesser-known trails can rank well.

**Why multiple government sources instead of only OpenStreetMap?** OpenStreetMap coverage and land-manager attribution are incomplete in Colorado's backcountry; COTREX is the state's official trail database; NPS adds park-specific data and alerts.

**Why GPT-4o-mini?** It is the default chat model in code (`OPENAI_CHAT_MODEL`). An earlier doc said it costs about a tenth of GPT-4o with sufficient accuracy (TODO: verify; not measured).

**Why Docker?** A container image runs the same in development and production. Until December 2026 it ran on AWS ECS Fargate; that pipeline was removed and a Google Cloud Run setup is being prepared (see [deployment.md](deployment.md)).

**No authentication.** Out of scope for the course project. Fitness profiles and saved trails live in `localStorage`; chat sessions are anonymous UUIDs.

---

## How it differs from AllTrails

- **Natural-language search.** AllTrails uses keyword filters. TrailBlaze answers plain-English questions from 5,714 indexed trails and adds weather context.
- **Wildlife.** AllTrails mentions wildlife inside reviews. TrailBlaze shows recent research-grade iNaturalist observations near the trail, with photos and dates, and flags bear, mountain lion and moose sightings on map pins.
- **Dynamic difficulty.** AllTrails difficulty is fixed. TrailBlaze raises it when current snow, cold, wind or rain cross the thresholds in `adjustDifficulty()`.
- **Government data.** COTREX for trail geometry and the NPS API for park alerts.
- **TrailBlaze Score.** Quality-oriented scoring instead of a popularity-weighted star average.
- **Structured condition reports.** Six condition types with timestamps and a live feed. They are not used by the AI pipeline or the difficulty adjustment.

---

## Known limitations

- The FAISS index has coordinates for 5,144 of 5,714 documents (570 empty: the name's centroid belongs to another source), but retrieval does not use them. The weather agent reads the first retrieved document's `lat`/`lng`, or falls back to a place name in the question or a central-Colorado default. "Trails near Leadville" still returns USFS trails 48-126 mi away (no Leadville alias).
- Reviews in the dataset are synthetic (`review_generator.py`, `seed_reviews.py`); condition reports can also be seeded (`seed_conditions.py`).
- Route geometry and elevation come live from COTREX by trail name, so trails from other sources may have no route.
- `/health` does not check MongoDB or the FAISS index.
- The chat fallback returns a canned answer that looks like a real one (only `quality_check.status` says `mock`).
- The Hiking Project fields (`hp_*`) are mostly empty; earlier docs say the Hiking Project API shut down in December 2020 (TODO: verify).
- Several requirements are undeclared (for example `transformers` for the sentiment script) (unused ones were removed in December 2026); see [setup.md](setup.md#python-dependencies).

---

## Planned, not implemented

Earlier docs described a three-stage retrieval pipeline. None of it is in the code. The rationale is kept here for future work, which should be added only if an evaluation shows a gain.

1. **HyDE (hypothetical document embeddings).** Short queries ("easy hike near Denver") and long trail documents are written very differently. HyDE has the LLM write a hypothetical trail description first and embeds that, which is closer in style to the indexed documents. Expected cost: one extra LLM call per query (an earlier doc estimated about 2 s).
2. **Hybrid BM25 + FAISS with reciprocal rank fusion.** FAISS captures meaning but can miss exact names ("Royal Arch Trail"); BM25 scores exact keyword matches. Fusing both lists covers vague and exact queries.
3. **Cross-encoder reranking.** FAISS and BM25 score query and document separately; a cross-encoder (earlier docs named `cross-encoder/ms-marco-MiniLM-L-6-v2`, about 80 MB, CPU) reads them together and reorders a small candidate set, for example the fused top 20 down to the top 5.

Other ideas from earlier notes that are not built: a three-layer deduplication across all sources. The OSM loader (`data_engineering/connectors/osm_overpass_connector.py`) does deduplicate its own records against existing data, by `osm_id`, by name plus rounded centroid, and by fuzzy name match above 85% within 0.05°; see [data-pipeline.md](data-pipeline.md#loaders-for-usfs-osm-and-nps).

---

## Repository layout

Generated from `git ls-files` (December 2026). `__init__.py` files and dataset contents omitted.

```
├── ai/
│   ├── index/                  index.faiss, index.pkl (FAISS index, committed)
│   ├── langgraph/              agents.py, graph.py, state.py
│   ├── quality_checks/         rag_quality.py
│   ├── rag/                    rebuild_index.py, retriever.py
│   ├── services/               geography.py, weather.py
│   ├── tests/                  5 test files
│   ├── vector_store/           faiss_store.py, sample_trails.py (demo helpers)
│   ├── conftest.py, requirements.txt
│   └── run_demo.py             Task 1 demo: sample trails through the graph
├── backend/
│   ├── app/
│   │   ├── models/             chat.py, itinerary.py, session.py, trail.py
│   │   ├── routes/             15 route modules
│   │   ├── services/           ai_service, crowd_predictor, scoring, seasonal_analyzer, wildlife_alerts
│   │   └── config.py, database.py, main.py
│   ├── postman-tests/          TrailBlaze_API.postman_collection.json
│   ├── scripts/                cache_trail_centroids, cache_trail_photos, cache_wildlife_alerts,
│   │                           seed_conditions, seed_reviews
│   ├── tests/                  test_api.py, test_e2e.py, test_geometry_cache.py
│   └── conftest.py, requirements.txt
├── data_engineering/
│   ├── cleaning_chunking/      chunker.py, normalizer.py
│   ├── connectors/             cotrex_api.py, mongo_loader.py (COTREX); usfs_connector.py,
│   │                           osm_overpass_connector.py, nps_rmnp_connector.py, mongo_guard.py
│   ├── datasets/               6 JSON files (see data-pipeline.md)
│   ├── pipeline/               fetch_cotrex.py, full_pipeline.py, sentiment_analyzer.py
│   ├── scrapers/               review_generator.py (synthetic reviews)
│   ├── tests/                  10 test files
│   ├── conftest.py
│   └── load_all.py             runs the USFS/OSM/NPS loaders (local MongoDB only by default)
├── docs/                       architecture, setup, data-pipeline, deployment, agent-context,
│   │                           design-review, CHANGELOG-cleanup
│   ├── assets/Diagrams/        RAG.drawio.png, Pipeline Service.jpg, Final-Integration.drawio.png,
│   │                           XML-code/ (draw.io sources of the three diagrams)
│   ├── assets/rag-diagram.xml  draw.io source of a simpler pipeline diagram (not rendered)
│   └── design-review/          screenshots for design-review.md
├── frontend/nextjs-app/
│   ├── src/app/                page.tsx, layout.tsx, globals.css, gpx-preview/page.tsx
│   ├── src/components/         11 components
│   ├── src/lib/api.ts
│   └── next.config.ts, package.json, package-lock.json, tsconfig.json
├── scripts/                    start.sh, stop.sh, test_features.sh (start.sh writes git-ignored logs/)
├── .dockerignore, .gitignore, Dockerfile, docker-compose.yml (local MongoDB), README.md,
│   requirements-deploy.txt
```

---

## Project background (Spring 2026 plan)

The project began as a six-task team plan for the course. The plan is kept here for history; several planned items (Mapbox GL JS, BeautifulSoup/Selenium scrapers, Claude API, EC2/Elastic Beanstalk, an `integration/` test folder) were replaced or not built. An earlier summary listed "6 contributors across 6 task areas" (TODO: verify; the git history shows two commit authors).

<details>
<summary>Original project description (from <code>assets/Project_Description.txt</code>)</summary>

**Overview.** An intelligent trail planning and safety assistant for Colorado outdoor users: natural-language questions answered with grounded recommendations based on official trail metadata, weather context and community trail reviews. Designed for agile team delivery and cloud deployment, with modular parts for AI/RAG, data engineering, backend APIs, frontend UX and infrastructure automation.

**Problem statement.** Traditional trail apps rely on static filters and do not understand intent such as "Find a moderate trail near Boulder under 5 miles with shade" or "Suggest low lightning-risk options for this afternoon." TrailBlaze combines structured and unstructured sources into a context-aware assistant that reasons over real trail data.

**Core objectives.**
1. Deliver an end-to-end AI assistant for trail discovery and planning.
2. Build a reliable RAG pipeline with explainable retrieval behaviour.
3. Provide production-ready backend and frontend interfaces.
4. Enable automated CI/CD and cloud deployment workflows.
5. Maintain regulatory, security and data-handling discipline.

**Planned technology.** AI/RAG: Python, LangGraph, FAISS, OpenAI and/or Claude API. Data engineering: Python, BeautifulSoup, Selenium, COTREX API, MongoDB. Backend: FastAPI, MongoDB, Postman. Frontend: Next.js, React, TailwindCSS, Mapbox GL JS. Cloud: Docker, AWS (EC2/Elastic Beanstalk), GitHub Actions.

**Planned repository skeleton.** `ai/` (langgraph, rag, tests); `data-engineering/` (scrapers, connectors, pipeline); `backend/` (app, tests); `frontend/` (app, components, public); `infra/` (docker, aws, github-actions); `integration/` (smoke, e2e); `docs/` (architecture, api, operations); `assets/`.

**Regulatory, compliance and security notes.**
- Respect source platforms' terms of service and robots.txt when scraping.
- Do not collect restricted or disallowed private data.
- Store credentials in secret managers (GitHub Secrets, AWS Parameter Store / Secrets Manager).
- Never commit plaintext secrets.
- Keep auditable logs for deployments and critical production changes.
- Apply least-privilege access for cloud resources and database access.

**Deployment intent.** Merged main-branch changes trigger automated build and deployment pipelines for backend and frontend services in AWS.

**End state.** A user submits a query in the web app, the backend orchestrates retrieval and reasoning, the AI returns a grounded response, and the UI shows matching trail and map context in near real time.

</details>

<details>
<summary>Original task breakdown (from <code>assets/tasks.txt</code>)</summary>

**Task 1: AI orchestration.** Python, LangGraph, FAISS, OpenAI/Claude API. Build a LangGraph state flow routing prompts across weather and vector agents; embed sample queries into a test FAISS index; synthesize answers from retrieved context with controlled multi-agent logic. *Output:* a runnable script that takes a hardcoded prompt, creates embeddings, retrieves from a dummy FAISS store and returns one grounded answer through LangGraph. (Built as `ai/run_demo.py`.)

**Task 2: Data engineering.** Python, BeautifulSoup, Selenium, COTREX API, MongoDB. Scrape Colorado trail reviews from approved forum sources; pull official trail metadata and geospatial fields from COTREX; clean, normalize and chunk content into embedding-ready records with traceable source fields. *Output:* a validated dataset of at least 1,000 Colorado trails with metadata and reviews, as JSON or MongoDB documents, chunked for vectorization. (Built with COTREX data and synthetic reviews; no scraping.)

**Task 3: Backend.** Python, FastAPI, MongoDB, Postman. Build FastAPI service layers connecting the frontend to the AI entry points; define MongoDB collections for sessions, chat history and itineraries; create baseline routes verified with Postman. *Output:* a running FastAPI backend with route scaffolding, mock responses, data-model integration and tested endpoint collections.

**Task 4: Frontend.** Next.js, React, TailwindCSS, Mapbox GL JS. Build a mobile-first responsive interface; chat input for natural-language questions; map pins and trail overlays with simulated updates driven by chat. *Output:* a frontend shell with simulated assistant replies and matching map behaviour. (Built with Leaflet instead of Mapbox GL JS.)

**Task 5: DevOps.** Docker, AWS (EC2/Elastic Beanstalk), GitHub Actions. Containerize frontend and backend; GitHub Actions pipelines that build and validate images after merges; provision AWS runtime infrastructure. *Output:* a CI/CD pipeline and cloud deployment where repository updates trigger builds and deploys. (Built for the backend only, on ECS Fargate; the frontend is on Vercel.)

**Task 6: Integration.** Git, AWS, Docker. Connect frontend calls to live FastAPI endpoints; run LangGraph inside the backend for real multi-agent handling; link MongoDB trail records with FAISS retrieval. *Output:* the integrated production flow from query to answer, with merges completed and one end-to-end acceptance scenario verified.

</details>

<details>
<summary>Original feature list from the first project description (<code>Project-Desc.txt</code>), with corrections</summary>

- Multi-turn chat with context memory; weather-aware warnings (snow, ice, storms); answers grounded in database trails. ✔
- Map with clustering; click a cluster to list its trails; click a pin for details; hover tooltip with name, city, difficulty, distance; route polyline with start/end markers. ✔ Pins are a single emerald color; only routes are colored by difficulty.
- Weather: current conditions (temperature, humidity, wind, UV), 4-day forecast with snow and rain, hiking advisory, safety notes. ✔
- Trail detail: hero photo, stats grid, weather, advisory banner, forecast, dog-friendly status, manager, route info, photo gallery. ✔ Photos come from the Unsplash cache, not Lorem Picsum.
- Search across trail names and cities; difficulty filter; AI recommendations section from chat results. ✔
- Focus areas: real-time data integration, scalable async architecture, user safety, clean UI with clustering and animations.

</details>
