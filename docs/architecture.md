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

![Figure 1: System overview](assets/diagrams/system-overview.svg)

```
┌──────────────────────────────────────────────────────────────────┐
│                         USER (browser)                           │
└──────────────────────────────┬───────────────────────────────────┘
                               │  Next.js rewrite: /api/* → $NEXT_PUBLIC_API_BASE_URL/api/*
┌──────────────────────────────▼───────────────────────────────────┐
│ FRONTEND  Next.js 15 (frontend/nextjs-app/)                      │
│  features/ (shell, explore, saved, ask, me, trail, map, admin)   │
│  lib/firebaseClient.ts: Google sign-in (Firebase Auth) ──────────┼──► Firebase Auth
│  TrailMap · ChatPanel · components/ui · store/app.ts (zustand)   │
│  lib/api.ts (all backend calls) · iNaturalist + Nominatim direct │
└──────────────────────────────┬───────────────────────────────────┘
                               │ HTTP (fetch)
┌──────────────────────────────▼───────────────────────────────────┐
│ BACKEND  FastAPI, port 8000 (backend/app/)                       │
│  20 route modules (incl. me, admin); verifies ID tokens          │
│  (services/auth.py) against Google's public certificates         │
│  services/: ai_service · scoring · crowd_predictor ·             │
│             seasonal_analyzer · wildlife_alerts                  │
└───────┬──────────────────────────┬───────────────────────┬───────┘
        │ Motor (async)            │ in-process            │ HTTPS
┌───────▼─────────┐   ┌────────────▼───────────┐   ┌───────▼───────────────┐
│ MongoDB Atlas   │   │ AI pipeline (ai/)      │   │ External APIs         │
│ trails,         │   │ LangGraph:             │   │ Open-Meteo, NPS,      │
│ trail_locations,│   │  router → vector →     │   │ sunrise-sunset.org,   │
│ reviews, ...    │   │  weather → synthesizer │   │ OpenRouteService,     │
└─────────────────┘   │ FAISS index (ai/index/)│   │ COTREX ArcGIS,        │
                      │ 5,630 vectors          │   │ OpenAI                │
                      └────────────────────────┘   └───────────────────────┘
```

### Accounts and authorization

![Figure 3: Accounts and access](assets/diagrams/accounts-and-access.svg)

Accounts use Firebase Auth with Google sign-in only (popup). The Firebase project is configured in the browser by the public `NEXT_PUBLIC_FIREBASE_*` values; the backend only knows `FIREBASE_PROJECT_ID`.

1. The browser signs in with Google through Firebase (`lib/firebaseClient.ts`) and gets a Firebase ID token.
2. `lib/api.ts` sends it as `Authorization: Bearer <token>` on `/api/*` requests, through the same rewrite proxy as every other call.
3. `backend/app/services/auth.py` verifies the token signature against Google's public certificates (cached; no service account or extra IAM is needed), and checks the audience and issuer against `FIREBASE_PROJECT_ID`.
4. `require_user` upserts the `users` document (email, name, photo, `last_seen_at`; new users start with `ai_enabled: false`) and returns the user. A missing or invalid token gives 401.

Three dependencies gate routes:

| Dependency | Rule | Used by |
|---|---|---|
| none | open to everyone | trails, search, details, weather, geometry, feedback ("Report a problem"), client errors, review and condition reads (a signed-in caller also sees which review is theirs), narrate, similar |
| `require_user` | signed in | `POST/PUT/DELETE /api/reviews`, `POST /api/reviews/{id}/report`, `POST /api/conditions/report`, `/api/sessions` routes, itinerary save, list, get and delete, `POST /api/chat/feedback`, `/api/me` routes |
| `require_ai_user` | signed in and `ai_enabled` (403 `ai_not_enabled` otherwise) | `POST /api/chat`, `POST /api/itineraries/generate` |
| `require_admin` | verified email in `ADMIN_EMAILS` (403 otherwise) | every `/api/admin/*` route |

The two AI routes also pass the per-IP limiter and global daily cap, then a per-user daily quota (`USER_AI_DAILY_QUOTA`, default 30 per UTC day, stored in `user_quota` and refunded when the assistant was unavailable and no LLM call was made). Saved trails stay in the browser and need no account.

The frontend proxies `/api/*` to the backend through the rewrite in `frontend/nextjs-app/next.config.ts`, which targets `NEXT_PUBLIC_API_BASE_URL` (default `http://localhost:8000`). `src/lib/api.ts` sends every request to a relative `/api/...` path (`BASE = ""`), so all backend calls go through that rewrite. Two calls go straight from the browser to third parties: iNaturalist (wildlife) and Nominatim (drive-time geocoding, `geocodeAddress()` in `lib/api.ts`).

### Request flow: AI chat

1. The user types a question in the Ask AI tab (`ChatPanel.tsx`).
2. `sendChat()` in `api.ts` calls `POST /api/chat` with `{ query, session_id, language }`.
3. `backend/app/routes/chat.py` loads the session's earlier messages from the `chat_history` collection and calls `ai_service.run_query()`.
4. The compiled LangGraph graph (`ai/langgraph/graph.py`) runs the router, then the vector and/or weather agents, then the synthesizer.
5. The route saves the answer to `chat_history` and returns `{ answer, route, trails_referenced, weather_context, session_id, quality_check }`.
6. The frontend shows the answer and highlights the referenced trails on the map.

If the AI stack is not ready (it failed to start, or has not finished loading within the wait), or the pipeline raises an error, `chat.py` returns **HTTP 503** with `{"detail": "The assistant is unavailable right now. Please try again in a minute.", "reason": "assistant_unavailable"}` (`services/unavailable.py`). The same 503 is returned by `POST /api/trails/narrate`, `POST /api/itineraries/generate` and `GET /api/trails/similar/{ref}`. The quota for the request is refunded when the LLM was not called. The frontend shows a notice with Retry, never an answer. There is no canned reply any more.

---

## AI pipeline (RAG)

![Figure 2: Question pipeline](assets/diagrams/rag-pipeline.svg)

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

**1. Router.** If the query contains one of these keywords, the route is `national_park` with `source_filter=["NPS"]` and `region_filter="Rocky Mountains"`, without an LLM call: `rocky mountain national park`, `rmnp`, `estes park`, `national park`, `bear lake`, `trail ridge`, `longs peak`, `hallett peak`. Before the model is asked, a rule-based router (`ai/langgraph/router_rules.py`; `SPEED_ROUTER_RULES=0` turns it off) answers most questions without a model call. Otherwise the chat model (`gpt-6-luna` by default) classifies the query as `trail`, `weather` or `both`, using the last 4 history messages (each cut to 200 characters). Any other reply becomes `both`.

**2. Vector agent.** Calls `retrieve_context()` in `ai/rag/retriever.py` with `top_k=3`:
- With source/region filters (national park route): searches a pool of `min(top_k × 40, 300)` candidates and keeps the matching ones. If none match, it returns unfiltered results with a note prepended to the first document.
- With a recognised place name (via `resolve_location_managers()` in `ai/services/geography.py`): strips the place name from the query, adds a region description, searches up to `min(top_k × 30, 200)` candidates, and keeps trails whose land manager belongs to that place. It falls back to the best unfiltered matches if too few remain.
- Otherwise: plain FAISS similarity search for the top 3.

`format_context()` turns each document into a block with name, source, manager, region, location, difficulty, distance, elevation gain and the document text.

**2b. Place-aware retrieval.** When the query names a place ("trails near Leadville"), `ai/services/geocode.py` resolves it from a built-in Colorado town table, else Nominatim (Colorado viewbox, 1 request/s, cached). `retrieve_near()` in `ai/rag/retriever.py` keeps only docs whose metadata `lat`/`lng` are within 25 miles (widened once to 50 if none), runs FAISS search restricted to those, and ranks by `0.7 * relevance + 0.3 * proximity`, where relevance is `1 - rank/n` and proximity is `1 - distance/radius`. Results carry `distance_from_place_mi`. If nothing is nearby, the agent falls back to the previous retrieval path and sets `place_no_nearby`. Docs without coordinates are never returned by this path. Queries without a place are unchanged.

**3. Weather agent.** Looks for `lat`/`lng` in the retrieved documents' metadata and, if found, fetches current conditions and a 4-day Open-Meteo forecast for that point. **In the index rebuilt on 2027-01-01, all 5,630 documents have `lat` and `lng`** (trails without a believable Colorado location are not indexed), so the agent uses the first retrieved document's location when it has one, and otherwise falls back to `fetch_weather(query)` in `ai/services/weather.py`. That function matches a known Colorado place name in the query, defaulting to "Central Colorado" (39.55, -105.55), and returns today's conditions plus safety notes (lightning, rain, UV, wind gusts, freezing, heat). The 4-day forecast block runs only when the first document has coordinates.

**4. Synthesizer.** The chat model from `ai/llm_config.py` (`CHAT_PROVIDER`, default `openai`; `CHAT_MODEL`, default `gpt-6-luna`; `OPENAI_CHAT_MODEL` is a legacy fallback). Per-model defaults: for `gpt-6-luna`, `reasoning_effort` none, no temperature sent (the model rejects values other than 1) and 400 output tokens; for the rollback model `gpt-4o-mini`, temperature 0 and 400 tokens. The answer is streamed (SSE, `POST /api/chat/stream`), then the post-check (`ai/langgraph/postcheck.py`) removes trail ids and bolded trail names that are not in the retrieved context and fixes or removes wrong lengths, elevation gains and difficulties; if it changes the text, a `replace` event swaps it in. An optional automatic fallback model (`CHAT_FALLBACK_PROVIDER`, `CHAT_FALLBACK_MODEL`, `CHAT_FALLBACK_TIMEOUT_S`; off by default) takes over on a 429, another error, or no first text within the timeout (default 6 s), only before any text was produced. The answering model is recorded in `ai_usage` and shown in `/admin`. The system prompt has 9 rules: only recommend trails from the retrieved context; use the exact name, distance, difficulty, elevation and location; be honest when results are in a different area than requested; warn about and advise against hazardous weather, with a `### Weather Conditions` section and specific numbers; use the history for follow-ups; format in markdown; stay concise; answer in the requested language (English or Spanish). The last 6 history messages (3 turns) are included.

| Route | Trigger | Nodes run |
|---|---|---|
| `trail` | rules, else the model classifies a trail question | router → vector → synthesizer |
| `weather` | rules, else the model classifies weather only | router → weather → synthesizer |
| `both` | rules, else the model says both, or an unexpected reply | router → vector → weather → synthesizer |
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

FastAPI app in `backend/app/main.py`. On startup (`lifespan`) it connects to MongoDB (`database.py`, a Motor client that pings the server) and calls `initialize_ai()`, which loads the FAISS index from `ai/index/` and compiles the LangGraph graph. If AI initialization fails (for example, no `OPENAI_API_KEY`), the app still starts; the AI routes answer 503 `assistant_unavailable` and `/health` reports `degraded`. If MongoDB is unreachable, startup fails.

Configuration (`backend/app/config.py`) reads environment variables and loads the repository-root `.env` without overriding variables that are already set. CORS origins come from `CORS_ORIGINS` (comma-separated, default `http://localhost:3000`).

| Module | Role |
|---|---|
| `routes/` | 18 route modules: health, warmup, trails (also trailheads), sessions, chat, itineraries, geometry, photos, weather, conditions, reviews, isochrone, narrate, nps, sun, similar, client_errors, feedback |
| `services/ai_service.py` | loads the FAISS index lazily, compiles the graph, runs queries, extracts trail references |
| `services/rate_limit.py`, `services/unavailable.py` | per-IP and daily limits for the AI routes, client-error and feedback intake; the uniform 503 |
| `services/geometry_cache.py`, `services/trail_lookup.py`, `services/timefmt.py` | stored route geometry, trail id and name resolution, UTC timestamps |
| `services/scoring.py` | TrailBlaze Score and weather safety score |
| `services/crowd_predictor.py` | rule-based crowd level |
| `services/seasonal_analyzer.py` | monthly suitability scores |
| `services/wildlife_alerts.py` | iNaturalist checks for bear, mountain lion and moose near trails (cached by a script) |
| `models/` | Pydantic models: chat, itinerary, session, trail |
| `scripts/` | cache and seed scripts (see [data-pipeline.md](data-pipeline.md)) |

**TrailBlaze Score** (`calculate_trailblaze_score()`, 0 to 100): starts at 50; adds up to 10 for length (1.5 per mile), up to 10 for elevation gain (1 per 200 ft), 5 for a paved or gravel surface, 5 if dogs are allowed; adds a weather safety term (−10 to +10); with reviews, adds up to 15 for average rating and 5 for more than 10 reviews; adds a per-source bonus from `SOURCE_SCORES` (default 5). It is computed when trails are served, not stored.

**Weather safety score** (backend only, `calculate_weather_safety()` in `services/scoring.py`; it feeds the TrailBlaze Score and is not shown as a separate number in the UI): starts at 100 and subtracts for temperature (below 20/32/40 °F or above 85/90/95 °F), wind (above 20/30/45 mph) and precipitation.

---

## API reference

42 operations, read from the running app's OpenAPI schema (2026-12-23). All paths are under the backend root (port 8000 locally).

### Health
| Method | Path | Notes |
|---|---|---|
| GET | `/health` | reports `{status, app, version, mongo, index: {loaded, vectors, state}, graph}` (`vectors` is 5,630 for the committed index). It pings MongoDB (2 s timeout) and reads the AI state. **200** `healthy` (MongoDB ok, index loaded) or `starting` (MongoDB ok, AI still loading); **503** `degraded` (MongoDB down or AI init failed; `index.error` holds the exception type only). |
| GET | `/api/health/deep` | for the uptime check and smoke test: database query, index check and a sample search that reuses a stored vector (no embedding call), and which model settings are present (names only). 200 when all pass, else 503. The index check compares the loaded vector count with `EXPECTED_INDEX_VECTORS` (set it to the index's vector count in production; without it the index's own document count is used, so an old index would still pass). |
| GET | `/api/warmup` | waits up to 25 s for the AI stack to load and returns `{state, ready, waited_ms}` (plus `error` on failure), `Cache-Control: no-store`. No LLM call, no database access, not rate limited. The frontend calls it once on page load. |

### Trails (`routes/trails.py`)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/trails/featured` | every trail for the map and list, **including unrated ones** (`difficulty` is `unknown` or missing; the UI shows "Unrated"). `limit` (default 10000, max 10000), `difficulty` (`unrated` is an alias for `unknown`). Positions come from `trail_locations` falling back to the manager's region center; adds TrailBlaze Score, region and the data-quality fields below. Trails the batch marked `exclude_from_map` (84 locally: no believable Colorado location) are not returned, so 5,630 of 5,714 are. To keep the payload small, a field that equals its default is omitted: `mapped_length_miles` and `listed_length_miles` when equal to `length_miles`, `length_source` when `listed`, `elevation_gain_source` when `computed` (measured in commit `5f3f109`: 2.01 MB raw, 217 KB gzipped; live size TODO: verify). |
| GET | `/api/trails/by-id/{trail_id}` | one trail by its stable `trail_id` (for example `cotrex:28996873`), with `lat`/`lng` from `trail_locations`. Old ids resolve through `legacy_trail_ids` and the response carries `resolved_from`. 404 when unknown. This is what shared links use. |
| GET | `/api/trails` | paginated list. `page`, `page_size` (default 20, max 100), `difficulty` (easy/moderate/hard/unknown), plus other filters. |
| GET | `/api/trails/best-day/{trail_ref}` | scores the next 7 days from an Open-Meteo forecast. Returns `trail_name, best_date, score, reason, daily_scores`. |
| GET | `/api/trails/crowd/{trail_ref}` | crowd level for a date (optional `date`) and the next 7 days. Returns `trail_name, target_date, level, score, best_time, weekly_forecast`. |
| GET | `/api/trails/seasonal/{trail_ref}` | 12 monthly scores from last year's Open-Meteo archive weather, adjusted by the months in which the trail was reviewed. Returns `trail_name, monthly_scores, best_months` (top 4), `worst_months`, and also saves these three fields on the trail document. |
| GET | `/api/trails/nearby` | `lat`, `lng`, `radius_miles` (default 5), `limit`, `exclude_name`, `exclude_trail_id`. Bounding box on `trail_locations`, then haversine distance. |
| GET | `/api/trails/by-region/{region}` | trails for a named region. `difficulty`, `source`, `limit`. |
| GET | `/api/trails/search/{name}` | name search, paginated (`page`, `page_size`). |
| GET | `/api/trails/surprise` | samples 5 random trails (optional `difficulty`) and returns the highest-scoring one, with the fixed tagline "Hidden gem picked just for you!". |
| GET | `/api/trails/{cotrex_fid}` | one trail. Catch-all, registered last among single-segment trail routes. |
| POST | `/api/trails/narrate` | the "Trail summary". Body `{trail_id, trail_name}`; `weather_summary` and `season` are accepted from old clients but ignored. The prompt is built only from server-side facts: difficulty, the corrected length and elevation gain from the database, live weather fetched on the server at the trail's coordinates and the server's season; it must not contradict them, and hidden numbers are told to the model as unknown. Output capped at 120 tokens; `temperature=0.4` is sent only to models that accept it (not `gpt-6-luna`). Returns `{narrative, summary, cached, cached_at}`. Each summary is cached per `trail_id` for 3 hours in `narrate_cache` (shared by all users, so no user data goes in; a request without a known `trail_id` is never cached). 503 `assistant_unavailable` when the AI is down; rate limited (group `auto`). (`routes/narrate.py`) |
| GET | `/api/trails/similar/{trail_ref}` | FAISS search for "trail similar to {name} Colorado hiking", excluding the trail itself. `limit` (default 5). Returns `{trail_name, similar_trails}`; 503 `assistant_unavailable` when the AI is down; rate limited (group `auto`). (`routes/similar.py`) |
| GET | `/api/trailheads` | paginated trailheads. |
| GET | `/api/trailheads/{cotrex_fid}` | one trailhead. |

### Chat and sessions
| Method | Path | Notes |
|---|---|---|
| POST | `/api/chat` | needs AI access. Body `{query (1 to 1000 chars), session_id?, language? ("en"/"es")}`. See [request flow](#request-flow-ai-chat). 401 not signed in, 403 `ai_not_enabled`, 503 `assistant_unavailable` when the AI is down, 429 when rate limited or the user's daily quota is used. |
| POST | `/api/chat/feedback` | signed in. Thumbs up or down on one assistant message: `{message_id, session_id, rating ("up"/"down"), reason? (wrong_trail, wrong_facts, not_helpful, unsafe, other; kept for "down"), comment? (max 300 chars)}`. One rating per user per message, stored in `ai_feedback`. Rate limited (group `feedback`). |
| POST | `/api/sessions` | signed in. Creates a session (UUID) owned by the user. |
| GET | `/api/sessions/{session_id}` | signed in; session record. |
| GET | `/api/sessions/{session_id}/history` | signed in; chat history. |

### Itineraries (`routes/itineraries.py`)
| Method | Path | Notes |
|---|---|---|
| GET / POST | `/api/itineraries` | signed in; list / save itineraries. |
| GET / DELETE | `/api/itineraries/{itinerary_id}` | signed in; get / delete one. |
| POST | `/api/itineraries/generate` | needs AI access and counts against the user's daily quota. Body `{days (default 3), difficulty, region, interests}`. Calls the OpenAI chat completions API directly (600 output tokens; `temperature=0.5` is sent only to models that accept it, not `gpt-6-luna`). Returns `{itinerary, days}`; 503 `assistant_unavailable` when the AI is down. Not part of the LangGraph graph. |

### Data-quality fields (Stage 4.5a)

Added to `/api/trails/by-id/{id}`, `/featured`, the list, search, by-region, nearby and surprise responses. A trail with no `trail_metrics` row simply lacks them. The full contract is in `.internal/stage45a-api-contract.md` (local, git-ignored). Fields:

| Field | Meaning |
|---|---|
| `length_miles` | the length to show: the mapped length of the cleaned route when it differs from the listed length by more than 25% (or is the only one), else the listed length; null when hidden |
| `length_source`, `listed_length_miles`, `mapped_length_miles` | which one it is, and both values (kept in the data; the UI shows only "Length") |
| `elevation_gain_ft`, `elevation_gain_source` | computed gain (OpenTopoData `ned10m`), else the listed value, else null |
| `est_time_min` | Naismith time from the primary length and the gain; null when the length is hidden |
| `low_confidence`, `low_confidence_reasons`, `hidden_fields` | doubtful data. Reasons: `short_geometry`, `outside_colorado`, `no_location`, `merged_same_name`. For `short_geometry` the API nulls `length`, `elevation` and `time` and lists them in `hidden_fields`. Clients must show unknown reasons generically |
| `exclude_from_map` | no believable Colorado location; such trails are left out of `/featured` and the index and open only by id |
| `manager`, `region` | for 1,373 USFS trails the forest comes from the USFS forest boundary polygons, and the region follows it |
| `avg_rating`, `review_count` | only reviews that count (signed-in author, not hidden, not a sample); null and 0 when there are none. The embedded synthetic `reviews` array is empty on trail responses |

Locally on 2027-01-01: 221 trails are `low_confidence` (`short_geometry` 136, `outside_colorado` 73, `no_location` 11, `merged_same_name` 1) and 741 use the mapped length as primary. How they are computed is in [data-pipeline.md](data-pipeline.md#data-quality-batch-stage-45a).

### Geometry and GPX (`routes/geometry.py`)
| Method | Path | Notes |
|---|---|---|
| GET | `/api/geometry` | `ids` (comma-separated trail_ids, up to 5) or legacy `names` (resolved to a trail_id). Returns `trails[]` with `trail_id`, `source`, `paths` (one per segment), `coordinates` (all paths flattened, for old clients), `elevation_profile`, `start`, `end`, `length_mi`, `fragments_dropped` and the quality fields above, plus `trailheads`. When `trail_routes` has the trail, `paths` is the cleaned route (segments stitched in order and oriented, stray fragments and far same-name clusters dropped) and `start`/`end` are its real ends; when `trail_profiles` has it, `elevation_profile` is the precomputed profile of 30 to 200 points `{distance_mi, elev_ft, lat, lng}`, read with no external call. Otherwise the old behaviour applies. Geometry is read from `trail_geometry` (keyed by `trail_id`); if missing it is fetched once from the trail's own source (COTREX layer 2 by name AND manager, or the USFS EDW layer by name; NPS/OSM have no on-demand source) and cached. A 10-point Open-Meteo elevation profile (longest path) and COTREX trailheads (layer 0, COTREX trails only) are computed lazily and stored. No features is cached as not found for 24 h. Trails without a route are left out; 502 when a source is unreachable and nothing could be returned. |
| GET | `/api/geometry/gpx` | `id` (or legacy `names`). Returns a GPX 1.1 file, one `<trkseg>` per path, with `Content-Disposition: attachment`. 404 when there is no route, 502 when the source is unreachable. |
| GET | `/api/geometry/gpx-data` | `id` (or legacy `names`). Returns `{gpx, stats: {distance_mi (sum of path lengths, no jumps between segments), elevation_gain_ft, elevation_loss_ft, min_elevation_ft, max_elevation_ft, waypoint_count (total points)}, elevation_profile}`. |

### Other routes
| Method | Path | Notes |
|---|---|---|
| GET | `/api/photos` | `trail_id` (or legacy `name`). Reads up to 6 cached photos from `trail_photos_v2` (Wikimedia Commons, Mapillary, NPS; reusable licences only; within 300 m of the route for Commons and 50 m for Mapillary), each with `credit`, `license`, `license_url`, `source`, `source_page_url` and `distance_m`, and the label "Photo near this trail". At read time it drops a stored photo (except NPS park-level ones) that lies more than 300 m from the trail's current route in `trail_routes` (its location when there is no route), so a route change hides stale photos; re-run the photo step for trails whose route changed. Falls back to the legacy Unsplash cache `trail_photos`. Makes no external call. Mapillary links expire about 4 weeks after the batch ran; the API drops expired ones, so re-run the photo batch (earliest expiry seen: 28 days). Returns an empty list when there are none. |
| GET | `/api/weather` | `lat`, `lng`, `location`. Open-Meteo current conditions and 4-day forecast. Returns `{location, current, forecast, safety_notes, hiking_advisory}`. |
| POST | `/api/conditions/report` | signed in. Body `{trail_name, condition, note}`. `condition` must be one of Clear, Muddy, Snow, Icy, Downed Tree, Washed Out. |
| GET | `/api/conditions/recent` | latest reports across all trails. `limit` (default 15). `reported_at` is UTC with a `Z` suffix. |
| GET | `/api/conditions/{trail_ref}` | reports for one trail. `limit` (default 5). |
| POST | `/api/reviews` | signed in. Body `{trail_name, trail_id?, rating (1 to 5), title (max 80), body (max 1000), hike_date (past or today, YYYY-MM-DD), difficulty_felt, condition_tags?, accuracy?}`. `difficulty_felt` is checked against a fixed list; `condition_tags` are from dry, muddy, snow, icy, wet_crossings, downed_trees, overgrown, crowded, bugs; `accuracy` is `{length, difficulty, conditions}` with each one of accurate, inaccurate, not_sure. 404 for an unknown trail; 409 `review_exists` if the user already reviewed that trail (one review per user per trail). |
| PUT | `/api/reviews/{review_id}` | signed in; edit your own review (same body fields). |
| DELETE | `/api/reviews/{review_id}` | signed in; delete your own review (204). |
| POST | `/api/reviews/{review_id}/report` | signed in. Optional `{reason}`; counts once per user (`report_count`); 400 `own_review` for your own review. |
| GET | `/api/reviews/{trail_ref}` | `limit` (default 10, max 50), `sort` (`newest` default, else oldest first). Public: hidden reviews, and sample and pre-account reviews (unless `SHOW_SAMPLE_REVIEWS=true`), are left out; reviews carry no author name (the app shows "Verified hiker"). |
| GET | `/api/reviews/{trail_ref}/summary` | average rating, totals, breakdowns, accuracy counts, and the trail's `sentiment_summary` if one was stored. Same visibility rules as the list. Answers 200 with zero totals for a trail without reviews. |
| GET | `/api/me` | signed in. `{uid, name, email, photo_url, ai_enabled, is_admin, ai_access (none, pending, approved or denied), ai_quota {limit, used, resets_at}}`. |
| POST | `/api/me/ai-access-request` | signed in. Optional `{note (max 300)}`; creates or resets the user's `ai_access_requests` entry to `pending` (`approved` is returned if already enabled). Rate limited (group `feedback`). |
| DELETE | `/api/me` | signed in. Deletes the user's account data (user document, sessions and chat history, AI feedback, reviews, condition reports, itineraries, access request, quota rows) and returns 204; anonymous AI usage rows are kept without the uid. |
| GET | `/api/isochrone/` | `lat`, `lng`, `duration_minutes` (default 60). OpenRouteService `driving-car` isochrone when `ORS_API_KEY` is set; otherwise, or on error, a 32-point circle with `approximate: true` and a message. The frontend calls `/api/isochrone` without the trailing slash. |
| GET | `/api/nps/alerts` | `park_code` (default `romo`). NPS alerts API (`limit=10`). Returns `{alerts: [{title, description, category, url}], park_code}`, or an `error` if `NPS_API_KEY` is not set. Not cached. |
| GET | `/api/sun` | `lat`, `lng`. sunrise-sunset.org. Returns `sunrise, sunset, solar_noon, day_length, golden_hour_start`. |
| POST | `/api/client-errors` | the frontend's error log: `{kind (js_error, unhandled_rejection, render_error, api_error), message, stack?, page, trail_id?, viewport, app_version, api_path?, status?}`. Returns **204**. Stores only those fields plus `created_at` (no IP, user agent or cookies); the page is stored without its query string except `trail` and `tab`; documents expire after 30 days. Rate limited (group `client_errors`). |
| POST | `/api/feedback` | "Report a problem": `{message (1 to 1000 chars), page?, trail_id?, viewport?, app_version?}`. Returns **201** `{"ok": true}`. Stores those fields plus `created_at` and `status: "new"`; no IP, user agent or email, no TTL (read and delete by hand in the `feedback` collection). Rate limited (group `feedback`); 429 carries `Retry-After`. |

### Admin API (`routes/admin.py`)

Every route under `/api/admin` requires a verified Google email listed in `ADMIN_EMAILS` (403 `admin_only` otherwise). The `/admin` page in the frontend is a client of these routes.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/admin/overview` | counts and recent usage for the Overview section. |
| GET | `/api/admin/access-requests` | `status` (`pending` default, or `all`), `limit`. |
| POST | `/api/admin/access-requests/{uid}` | body `{decision: "approve" or "deny"}`; approving sets `ai_enabled` on the user. |
| GET | `/api/admin/users` | `limit` (default 500). |
| PATCH | `/api/admin/users/{uid}` | body `{ai_enabled: bool}`; turns AI access on or off. |
| GET | `/api/admin/questions` | `days` (default 30), `limit`. Most frequent questions, and recent thumbs-down answers. |
| GET | `/api/admin/reviews` | `filter` (`all`, `reported` or `hidden`), `limit`. Also returns accuracy counts. |
| POST | `/api/admin/reviews/{review_id}/hide` | body `{hidden: bool}`. |
| GET | `/api/admin/client-errors` | `limit` (default 100). |
| GET | `/api/admin/feedback` | `limit` (default 100). "Report a problem" messages. |
| GET | `/api/admin/top-trails` | `days` (default 30), `limit`. Most opened trails, from `trail_views`. |
| GET | `/api/admin/export` | JSON backup download of `users`, `reviews`, `ai_feedback` and `ai_access_requests`. Contains names and emails (not anonymized). |

The frontend adds the `/admin` page (sections Overview, Access requests, Users, Questions, Reviews, Client errors, Feedback, Top trails, Export backup) and the `/privacy` page.

`{trail_ref}` accepts a stable `trail_id` or, for older links, a trail name. The AI routes (`chat`, `itineraries/generate`: group `assistant`, which also need sign-in, AI access and the per-user quota; `narrate`, `similar`: group `auto`) are rate limited per IP and per day, plus a global daily cap; see [deployment.md](deployment.md#rate-limits).

Interactive API docs (OpenAPI) are served by FastAPI at `/docs` on a running backend.

---

## Frontend

Next.js 15 app router with one page (`src/app/page.tsx`, a thin wrapper around `features/shell/AppShell.tsx`), client-rendered after a server-rendered first paint. There is no `/gpx-preview` page any more: GPX download is in the trail's Route tab. State lives in one zustand store (`src/store/app.ts`); backend calls go through `src/lib/api.ts` on top of `src/lib/apiFetch.ts`, which turns every request into `ok`, `empty` or `error` (with a kind: offline, server, rate_limited, unavailable, not_found, bad_request) so no screen has to guess. User-facing error text lives in `src/lib/copy.ts`.

### Layout and components

The map is always on screen. Everything else is one panel: a 400 px panel on the left on desktop, a bottom sheet (peek, half and full snaps) with a bottom navigation on mobile. The same four tabs exist on both: **Explore, Saved, Ask AI, Me**. The panel sits above the map (the map is its own stacking context, so Leaflet's internal z-indexes never leak). Z-index and type sizes come from tokens in `src/app/globals.css`; CI rejects arbitrary `z-[...]` and `text-[...]` values.

```
src/app/            page.tsx, layout.tsx (theme init script, Leaflet CSS), globals.css (design tokens)
src/features/
  shell/            AppShell (skip links, warm-up ping, client error handlers), AppPanel, BottomNav,
                    MapView, tabs
  explore/          Home (search box, chips, region cards, Featured), ExploreTab (results), search controller,
                    Suggestions, useTrails / useExploreTrails (list + map share one result), useDriveTime
  saved/            SavedTab, useFavorites, useSavedTrails (compare up to 3)
  ask/              AskTab, useChat
  me/               MeTab, FitnessPanel, ThemeControl (System / Light / Dark), SkiStyleControl
  trail/            TrailDetail, DetailHeader, OverviewTab, RouteTab, ConditionsTab, ReviewsTab,
                    ElevationProfile, RouteThumbnail, useTrailRecord, useDeepLink, routeData, geometry
  map/              pinLayer (two-tier pins, clusters, lines), PinCard, DifficultyLegend, LayerControls (layer bar),
                    LayersSheet (mobile), MapControls, MapAttribution (compact credits), layers
  feedback/         ReportProblem
src/components/     TrailMap (Leaflet + markercluster), ChatPanel, ItineraryBuilder, TrailComparison,
                    ConditionsFeed, ErrorBoundary
src/components/ui/  Button, IconButton, Chip, Card, Modal, Sheet, Tabs, Toast, Skeleton, EmptyState,
                    ErrorState, TrailCard, SignInSheet, VisuallyHidden
src/lib/            api.ts, apiFetch.ts, copy.ts, clientErrors.ts, theme.ts, time.ts, version.ts, network.ts, auth.ts
src/store/app.ts    the zustand store
```

### Features

**Map** (`components/TrailMap.tsx`, `features/map/`). Centered on Colorado. The app shows no trail counts anywhere (home, results, clusters, empty states). Pins and the list come from the same result, so a search shows the same trails in both. Every pin has an accessible name ("Mesa Trail, Easy"; a cluster is "Trails in this area"). **Pins** (`features/map/pinLayer.ts`) have three zoom levels. At state view (zoom 8 or less, or when more than 500 pins would be in view) trails are numberless clusters whose size hints at density; tapping one zooms in. From zoom 9 the pins are two-tier: the best trails in view by TrailBlaze score (at most 18) are small pills with only the length ("4.2 mi") and every other trail is a dot with a 44 px tap area. From zoom 13 the trail lines themselves are drawn in the difficulty colour (at most 12 at a time; TODO: verify the pin at the trailhead only). Pins are sticky: a marker is created once and kept, a pill stays a pill until the zoom level changes, only new pins fade in, and a splitting cluster sends its pins out from its centre. Tapping a pin opens a preview card (`PinCard.tsx`). **Difficulty colours** come from the design tokens (Easy success, Moderate warning, Hard danger, Unrated muted) and always come with a text label. The optional **Ski-style difficulty** switch in Me → Settings → Map (off by default, stored in this browser by `lib/skiStyle.ts`, no account) changes pins, badges and route lines to a green circle, blue square and black diamond; the small "Difficulty" legend chip on the map follows the active style. **Layers.** A layer bar (a bottom-sheet "Layers" on mobile) switches the base map between **Map** (OpenStreetMap), **Topo** (OpenTopoMap, the default) and **Satellite** (Esri World Imagery), and toggles three overlays: **Trails** (pins, on by default), **Routes** (Waymarked Trails hiking routes) and **Crowds** (estimated crowds: circles sized by each trail's `review_count`). The choice is stored in `localStorage` (`trailblaze_map_layers`). There are no Fire, Avalanche, USGS, Mapbox or 3D layers. The map is reachable by keyboard (skip link, then markers and the layer bar). A selected trail draws its route (a halo plus a line colored by difficulty, a hollow start dot, a filled end dot, trailhead markers) with CSS classes on the tokens, so the route recolors when the theme or the difficulty style changes. **Credits** (`features/map/MapAttribution.tsx`): one compact line for the active base map (for example "© Esri, Maxar · © OpenStreetMap contributors") and a small Credits button that opens the full list, which covers only what is active: the base map or imagery, Waymarked Trails when Routes is on, and the trail data sources (COTREX, USFS, OpenStreetMap, NPS). The full list is also in Me → About.

**Explore tab.** It opens on a search-first home (`features/explore/Home.tsx`) and no pins are on the map until something is searched. The home has a large search box ("Search trails, towns, or 'easy dog-friendly near Boulder'"), quick chips (Near me, Easy, Dog-friendly, Under 5 mi, Waterfalls, Popular; each runs the same search its words would), a "Featured trails" row with route previews (`FeaturedRow.tsx`, one batch request for the previews), eight region cards (Front Range, Rocky Mountain National Park, Colorado Springs, Central Mountains, Southwest, Western Slope, Steamboat and the Northwest, San Luis Valley; each a box on the map) and a collapsed "Explore more" with Surprise me (`GET /api/trails/surprise`), a drive-time filter (a town or address geocoded by Nominatim in `lib/api.ts`, then `GET /api/isochrone`; a circle approximation is labelled as approximate) and recent condition reports. **Search needs no AI and works signed out.** A rule-based parser (`lib/search/parse.ts`, the engine in `lib/search/engine.ts`, the controller in `features/explore/search.ts`) turns words into filters (difficulty words such as easy, moderate, hard; dog-friendly; length such as "under 5 mi"; waterfalls; popular; "near me"), resolves a place from a town table or the geocoder, and matches free text against trail names (typo-tolerant). The rule is to show what was asked for and nothing else, with suggestions kept in a separate section that loads after the result and never blocks it: (1) a specific trail: the map flies to it and shows only that trail (pin and route) with its preview card, and a "Suggested nearby" row lists trails of similar difficulty and length within about 15 mi; they are drawn on the map only after "Show suggestions on map". (2) Several trails with the same name: a "Which one?" list; picking one behaves as (1). (3) A place ("Boulder", "near Estes Park"): the map flies there and list and map show only the trails there that match the query's filters. (4) Filters only ("easy dog-friendly under 5 mi"): the matching trails in the current map area, list and map in sync. (5) No match: a plain message with close spellings and a "Popular trails" suggestions row; unrelated trails are never shown as matches. Applied filters show as removable tags, and the list has a sort (`SORT_OPTIONS` in `filters.ts`). **Results layout.** On desktop the list is in the 400 px panel on the left and the map fills the right. On a phone the results sit in a draggable bottom sheet with three snap heights (peek, half, full) over the live map, with a List/Map toggle. When the map is moved, a "Search this area" button runs the same filters over what the map now shows. The list shows a skeleton while loading, "Can't reach TrailBlaze" with Retry when the backend is down, and "No trails in view" only for a successful empty result. The list is virtualized (`@tanstack/react-virtual`). Shared trail links open the trail directly, never the home. Motion (fly-to, card slide, route draw) is turned off under reduced motion.

**Saved tab.** Hearts are stored in `localStorage` (`trailblaze_favorites`, by stable trail id). Select 2 or 3 saved trails to compare side by side (distance, elevation, TrailBlaze Score). The detail header also adds a trail to the comparison; the limit is 3.

**Ask AI tab** (`ChatPanel.tsx`). Multi-turn chat with Markdown answers, referenced trails as chips that open the trail, an EN/ES toggle, a microphone button (`webkitSpeechRecognition`, appended to the input) and "Plan a 3-day trip" (`ItineraryBuilder.tsx`, `POST /api/itineraries/generate`). A failed send is a notice under the conversation, never an assistant bubble: "assistant unavailable" (503) and "can't reach TrailBlaze" offer Retry; a 429 shows the server's message with a countdown.

**Me tab.** Fitness profile (level, max distance, max elevation gain, pace, surface; stored as `trailblaze_fitness`; the Explore list can dim or hide trails above it), Settings with Theme (System, Light or Dark, stored as `trailblaze_theme`, applied before first paint) and the Ski-style difficulty switch (stored in the browser), About (version and the full data and map credits), "Report a problem" (`POST /api/feedback`), and a sign-in placeholder. There is no dark toggle in the header.

**Trail detail** (`features/trail/`). Opens from a card, a pin, a chat chip or a link (`?trail=<trail_id>`; an old `?trail=<name>` link resolves and the URL is rewritten to the id). Header: back, save, share (copies the link and shows a toast), compare, report a problem. Four tabs:
- **Overview:** a satellite mini-map of the route (Esri World Imagery like the main map, with the topo and street maps as fallbacks, the route in the accent colour and start and end markers on the real ends of the route), Length, elevation gain and estimated time from the data-quality fields (rows listed in `hidden_fields` are hidden, and a neutral note says "Route data for this trail is limited" for a `low_confidence` trail), surface, dogs, manager (only a real land manager, never a data source), the TrailBlaze Score as a ring with a whole number and a "What's this?" explainer, a rating only when reviews count, the **Trail summary** (`POST /api/trails/narrate`, server-side facts only, cached 3 hours per trail), weather and 4-day forecast, and, only after "Show similar and nearby trails" is pressed, Similar trails (`/api/trails/similar`) and Nearby trails. **Photos** (`/api/photos`, labelled "Photo near this trail" with credit and licence under each photo) are shown when the trail has any.
- **Route:** distance, elevation gain and time computed from the route, the elevation profile (dashed lines mark gaps between segments) with **elevation scrub**: dragging or touching the chart moves a dot along the route on the mini-map (and hovering the route highlights the chart), using the `lat`/`lng` of the precomputed profile points; the dot is hidden when a trail has only the old profile without positions, and reduced motion is respected, **Download GPX** (`GET /api/geometry/gpx`) and **Show on map**.
- **Conditions:** recent reports and a report form (disabled when offline), best day this week, expected crowds, best months, daylight, park alerts (NPS trails only) and wildlife nearby (iNaturalist, from the browser).
- **Reviews:** rating summary, accuracy counts, latest reviews (shown as "Verified hiker") and a write-a-review form for signed-in users (rating, condition tags, accuracy checks). Your own review can be edited or deleted, and others' reviews can be reported.

Opening a trail makes 4 detail requests: `GET /api/trails/by-id/{id}` (only when opened from a link), `GET /api/geometry`, `GET /api/weather` and `POST /api/trails/narrate`. The Conditions and Reviews tabs load when opened; the three lazy sections load on request. (The old panel made about 15 requests on open.) An unknown id shows "We couldn't find that" instead of an empty panel.

**Motion and theme.** Dark mode is token-based (`:root` and `[data-theme="dark"]`, plus the device preference when the choice is System). Transitions are 150 to 250 ms and switch off under `prefers-reduced-motion`.

**Client error log.** `lib/clientErrors.ts` posts uncaught errors, render errors and failed API calls to `POST /api/client-errors` (204, rate limited, no IP or user agent stored).

### Tests

`frontend/nextjs-app/e2e/` holds the Playwright suite (system Google Chrome, no browser download): flows, states, a11y (axe, 0 critical and 0 serious on every screen at both sizes, light and dark), map, theme, report-a-problem, a 200-trail crawl and screenshot specs. See [setup.md](setup.md#end-to-end-tests).

---

## End-to-end data flows

### A. Opening a trail
1. A card, a pin, a chat chip or a link (`?trail=<trail_id>`) sets the selected trail in the store (`store/app.ts`). From a link the detail first fetches `GET /api/trails/by-id/{id}` (`useTrailRecord`, `useDeepLink`); an old name link is resolved and the URL rewritten to the id.
2. `TrailDetail` mounts and the Overview tab requests the weather and the Trail summary (`POST /api/trails/narrate`); the route is loaded once (`GET /api/geometry`) and shared by the map, the thumbnail and the Route tab. That is 4 requests on open (3 from a card). Similar trails, Nearby trails and Photos wait for the "Show similar and nearby trails" button; the Conditions and Reviews tabs fetch when opened.
3. `TrailMap` shows the selected pin, draws the route and trailheads, and fits the map clear of the panel or sheet.

### B. Asking the chat
1. `ChatPanel` appends the user message and calls `sendChat(query, sessionId, language)`.
2. The backend runs the graph (see [AI pipeline](#ai-pipeline-rag)) and returns the answer and `trails_referenced`; if the AI is down it returns 503 and the panel shows a notice with Retry.
3. The referenced trails appear as chips under the answer and are highlighted on the map (`highlightedTrails` in the store); a chip opens the trail.

### C. Submitting a review
1. A signed-in user opens the "Write a review" form (Reviews tab): rating, title, body, hike date, difficulty felt, condition tags and the accuracy checks. Signed-out visitors are asked to sign in first.
2. `submitReview()` → `POST /api/reviews` (with the Bearer token), which validates the fields, rejects a second review of the same trail by the same user, then inserts into `reviews` with the user's `uid` and a UTC timestamp.
3. On success the form resets and the reviews and summary are fetched again.

### D. Surprise me
1. `fetchSurpriseTrail()` → `GET /api/trails/surprise` (Explore more).
2. The backend samples 5 trails (`$sample`), picks the best TrailBlaze Score and returns it with the fixed tagline.
3. The frontend opens that trail's detail.

### E. Drive-time filter
1. The user enters a town or address in Explore more and picks 30 min, 1 hr, 1.5 hr or 2 hr.
2. The browser geocodes it with Nominatim (`geocodeAddress()`), then calls `fetchIsochrone(lat, lng, minutes)`.
3. The backend returns an ORS polygon, or a circle approximation (`approximate: true`) if `ORS_API_KEY` is missing or ORS fails.
4. `pointInPolygon()` (ray casting) narrows the one result that feeds both the panel and the map, so they show the same trails; the polygon is drawn on the map and a chip clears it.

### F. Report a problem
1. Me tab (or the flag in the trail header) opens a dialog; the message, the page (path plus `trail`/`tab` only), the viewport and the app version go to `POST /api/feedback`.
2. A 429 shows the server's message; nothing else is stored.

---

## MongoDB collections

Database name from `MONGO_DB_NAME` (default `trailblaze`). Collections used in code:

| Collection | Written by | Read by |
|---|---|---|
| `trails` | `data_engineering/connectors/mongo_loader.py` (COTREX); `data_engineering/load_all.py` (USFS, OSM, NPS) | trail routes, `ai/rag/rebuild_index.py`, scripts |
| `trail_locations` | the data load (`trail_id`, `lat`, `lng`, `method`) | featured, by-id, nearby |
| `trail_centroids` | `backend/scripts/cache_trail_centroids.py` and the loaders (by name, one per name) | the data load that builds `trail_locations`, the legacy name fallback in `routes/trails.py`, the wildlife cache, `ai/rag/rebuild_index.py` |
| `trail_geometry` | the data load (origin `load`) and `services/geometry_cache.py` (on-demand fetch, elevation, trailheads), keyed by `trail_id` | `/api/geometry` and its GPX endpoints |
| `trailheads` | `mongo_loader.py` | trailhead routes |
| `trail_photos` | `backend/scripts/cache_trail_photos.py` (legacy Unsplash cache; 0 documents locally) | `/api/photos` (fallback) |
| `trail_metrics` | `python -m data_engineering.quality.run` (5,714 documents): lengths, gain, time, flags, manager and location fixes | `routes/trails.py`, `routes/geometry.py`, `routes/narrate.py`, `ai/rag/rebuild_index.py` |
| `trail_routes` | the same batch (5,678): cleaned routes, `clusters_dropped`, `dropped_length_mi`, `ambiguous_cluster` | `/api/geometry` and its GPX endpoints |
| `trail_profiles` | the same batch, elevation step (2,836 so far, still running): precomputed profiles | `/api/geometry` |
| `trail_photos_v2` | the same batch, photo step (2,587 trails searched so far, 117 with photos, still running) | `/api/photos` |
| `narrate_cache` | `POST /api/trails/narrate` (one summary per trail, 3 hour TTL on `created_at`) | `POST /api/trails/narrate` |
| `reviews` | `/api/reviews`, `backend/scripts/seed_reviews.py` (sample reviews, no `uid`). Real reviews add `uid`, `condition_tags`, `accuracy`, `report_count`, `reported_by`, `hidden`, `is_sample`, `updated_at` | review routes, admin routes, seasonal analyzer |
| `conditions` | `/api/conditions/report`, `backend/scripts/seed_conditions.py` | condition routes |
| `client_errors` | `POST /api/client-errors` (30-day TTL) | read by the owner in MongoDB |
| `feedback` | `POST /api/feedback` (no TTL) | read by the owner in MongoDB |
| `rate_limits` | the AI rate limiter (one document per UTC day) | the rate limiter |
| `sessions`, `chat_history` | chat and session routes | chat and session routes |
| `itineraries` | itinerary routes | itinerary routes |
| `users` | `services/auth.py` on each authenticated request (`_id` is the Firebase uid: email, name, photo URL, `email_verified`, `created_at`, `last_seen_at`, `ai_enabled`) | `/api/me`, admin routes |
| `user_quota` | the per-user AI quota (one document per user per UTC day) | `/api/me`, the quota check |
| `ai_usage` | AI routes (usage and cost rows; the uid is removed when the user deletes their account) | admin overview |
| `ai_feedback` | `POST /api/chat/feedback` | admin questions, backup export |
| `ai_access_requests` | `POST /api/me/ai-access-request`, admin decisions (`_id` is the uid; `status` pending, approved or denied) | `/api/me`, admin routes, backup export |
| `trail_views` | `POST /api/trails/narrate` (one count per trail per UTC day, for real trails only) | admin top trails |

Document counts noted in earlier docs (TODO: verify against the production database; it was not reachable during the cleanup): `trails` 5,661 (earlier docs; local MongoDB is 5,714 on 2027-01-01); `trail_photos` 4,977 (0 locally); storage about 4 MB on an Atlas M0 (512 MB) cluster; 92 trails without coordinates (locally 11 on 2026-12-23). The `trail_centroids` count of 19,103 was reproduced on 2026-12-19 by running `cache_trail_centroids.py` against COTREX into a local database.

Trail fields returned by the API (`backend/app/models/trail.py`): `cotrex_fid, feature_id, name, trail_type, surface, difficulty, length_miles, min_elevation_ft, max_elevation_ft, elevation_gain_ft, hiking, horse, bike, motorcycle, atv, dogs, access, manager, region, url, winter_activities, reviews, source, hp_rating, hp_summary, hp_condition, hp_url, osm_id, nps_id, trailblaze_score, wildlife_alert, wildlife_alert_species`. Trails may also carry a `sentiment_summary` written by the sentiment script.

---

## External services

| Service | Used for | Called from | Key |
|---|---|---|---|
| OpenAI | chat model `gpt-6-luna` by default, set in `ai/llm_config.py` (router fallback, synthesizer, narrator, itineraries); `text-embedding-3-small` (index and queries) | `ai/llm_config.py`, `ai/langgraph/agents.py`, `ai_service.py`, `routes/narrate.py`, `routes/itineraries.py`, `ai/rag/rebuild_index.py` | `OPENAI_API_KEY` |
| Firebase Auth (Google) | sign-in popup (browser); ID tokens verified with Google's public certificates (backend) | `src/lib/firebaseClient.ts`, `services/auth.py` | public `NEXT_PUBLIC_FIREBASE_*` web config; `FIREBASE_PROJECT_ID` (no secret) |
| MongoDB Atlas | primary database | `backend/app/database.py`, scripts | `MONGO_URI` |
| Open-Meteo forecast | current weather, forecasts, best day, crowd | `routes/weather.py`, `routes/trails.py`, `ai/services/weather.py`, `ai/langgraph/agents.py` | none |
| Open-Meteo archive | last year's daily weather for the seasonal heatmap | `services/seasonal_analyzer.py` | none |
| iNaturalist | wildlife grid (browser); bear, lion and moose alerts (backend script) | `src/lib/api.ts`, `services/wildlife_alerts.py` | none |
| NPS API | park alerts | `routes/nps.py` | `NPS_API_KEY` |
| sunrise-sunset.org | sunrise and sunset | `routes/sun.py` | none |
| OpenRouteService | drive-time isochrones | `routes/isochrone.py` | `ORS_API_KEY` (optional) |
| Nominatim (OpenStreetMap) | geocoding for the drive-time filter | `geocodeAddress()` in `src/lib/api.ts` (browser) | none |
| COTREX ArcGIS | trail ingestion, route geometry, trailheads, centroids | `data_engineering/connectors/cotrex_api.py`, `routes/geometry.py`, `backend/scripts/cache_trail_centroids.py` | none |
| Open-Meteo elevation | the old on-demand 10-point profile (one request per trail, cached) for trails without a precomputed profile | `services/geometry_cache.py` | none |
| OpenTopoData `ned10m` | elevation gain and profiles (batch only, 100 points per call, 950 calls a day) | `data_engineering/quality/elevation_step.py` | none |
| Wikimedia Commons | trail photos near the route (batch only) | `data_engineering/quality/photos_step.py` | none |
| Mapillary | street-level photos within 50 m of the route (batch only; links expire after about 4 weeks) | `data_engineering/quality/photos_step.py` | `MAPILLARY_TOKEN` |
| NPS API (photos) | photos for NPS trails (batch only) | `data_engineering/quality/photos_step.py` | `NPS_API_KEY` |
| Unsplash | legacy trail photos (cache script only) | `backend/scripts/cache_trail_photos.py` | `UNSPLASH_ACCESS_KEY` |
| Tile servers | OpenStreetMap (Map), OpenTopoMap (Topo, default), Esri World Imagery (Satellite), Waymarked Trails (Routes overlay) | `TrailMap.tsx`, `features/map/layers.ts` | none |

Base URLs in the code: `https://api.open-meteo.com/v1/forecast`, `https://archive-api.open-meteo.com/v1/archive`, `https://api.inaturalist.org/v1/observations`, `https://developer.nps.gov/api/v1/alerts`, `https://api.sunrise-sunset.org/json`, `https://api.heigit.org/openrouteservice/v2/isochrones/driving-car`, `https://nominatim.openstreetmap.org/search`, `https://api.open-meteo.com/v1/elevation`, `https://api.openai.com/v1/chat/completions` (narrator and itineraries), `https://api.unsplash.com`, and the COTREX FeatureServer `https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services/CPW_Trails_08222024/FeatureServer`. Earlier docs also listed Lorem Picsum and Wikimedia Commons as photo sources; neither appears in the code.

Rate limits and prices noted in earlier docs, **TODO: verify** (none are enforced or measured in the code): Unsplash demo tier 50 requests/hour; iNaturalist about 10,000 requests/day (another doc said 100/min); Open-Meteo 10,000 calls/day; NPS 1,000 requests/hour; Nominatim 1 request/second; GPT-4o-mini about $0.15 per million input tokens and about $0.001 per narrated trail.

---

## Design decisions

### How each technology is used

| Technology | Role in TrailBlaze |
|---|---|
| Next.js 15 | Runs the web app with client-side rendering, so the map, sidebar and chat update without page reloads; rewrites `/api/*` to the backend. |
| React 19 + zustand | Every panel, card and button is a component; shared state (selected trail, filters, favorites, layers, chat) lives in one zustand store instead of props. |
| Tailwind CSS 4 | Utility classes over design tokens (colors, type scale, z-index layers, motion) defined in `globals.css`; dark mode swaps the token values. |
| Leaflet + markercluster | Map, pins, route polylines, isochrone polygons and clusters. Chosen over Google Maps because it is free and open source with no per-load cost. |
| FastAPI | Serves the 42 API operations with async handlers. |
| Pydantic | Validates request and response shapes at runtime: rating range (1 to 5), required fields, allowed values (condition types, `difficulty_felt`). |
| Uvicorn | ASGI server. The Docker image runs a single process (no `--workers`). |
| Motor | Async MongoDB driver (see below). |
| MongoDB Atlas | Trails, locations, geometry, photos, reviews, conditions, sessions, chat history, itineraries, client errors, feedback, users, AI quota, usage and feedback, access requests, trail views. |
| FAISS | In-process similarity search over 5,630 vectors of 1,536 dimensions. |
| LangGraph | The router → vector → weather → synthesizer state machine over a typed shared state. |
| OpenAI | The chat model (`gpt-6-luna` by default) for routing fallback, answers, trail previews and itineraries; `text-embedding-3-small` for the index and queries. |
| Open-Meteo | Temperature, wind, UV, snowfall and forecasts for any coordinate, with no API key. |
| iNaturalist | Research-grade wildlife observations near a trail, with no API key. |
| Nominatim | Turns a typed address into coordinates for the drive-time filter. |
| NPS API | Park alerts for national park trails (free key). |
| Docker | Packages the backend and the FAISS index into one image. |
| Vercel | Hosts the Next.js app. Earlier docs mention a global CDN and automatic HTTPS; those are Vercel platform features, not settings in this repository. |

**Why RAG instead of sending all trail data to the model?** Sending all 5,630 indexed trails would far exceed a single prompt and cost much more per request. Retrieval sends only the 3 most relevant trails, and the synthesizer is told to use only those, which limits invented trails.

**Why LangGraph instead of one function with if/else routing?** History, retrieved documents, weather, filters, language and the answer all flow between steps. LangGraph makes each agent a function over a typed shared state, with routing as graph edges; adding an agent means one node and one edge.

**Why MongoDB instead of PostgreSQL?** Trails from different sources have different fields (COTREX has geometry IDs, NPS has park codes, others have neither). Documents hold exactly the fields each trail has. The nearby-trails query uses a latitude/longitude bounding box on `trail_locations` plus a haversine check, not a geospatial index.

**Why FAISS instead of a hosted vector database?** 5,630 vectors at 1,536 dimensions fit in memory (`ai/index/index.faiss` is 35 MB on disk), run in-process with no network hop, and cost nothing. Query latency has not been measured (an earlier doc said under 10 ms; TODO: verify).

**Why a pre-built index loaded from disk?** Re-embedding every trail at startup would be slow and cost API calls. The index is built offline with `python -m ai.rag.rebuild_index` and loaded by `initialize_ai()`. (An earlier doc estimated a 60+ second cold start otherwise; TODO: verify.)

**Why Motor instead of synchronous PyMongo?** A synchronous driver blocks FastAPI's event loop. Opening a trail fires several requests at once (4 on open, more as tabs are opened); Motor lets them run concurrently.

**Why a Next.js rewrite proxy?** The browser calls `/api/*` on the frontend's own origin, which avoids CORS problems in development and lets the backend URL change through `NEXT_PUBLIC_API_BASE_URL`.

**Why a custom TrailBlaze Score instead of star ratings?** Star averages reward popularity. The score combines objective traits (length, elevation, surface, dog access), weather safety and review rating with only a small bonus for review volume, so lesser-known trails can rank well.

**Why multiple government sources instead of only OpenStreetMap?** OpenStreetMap coverage and land-manager attribution are incomplete in Colorado's backcountry; COTREX is the state's official trail database; NPS adds park-specific data and alerts.

**Why gpt-6-luna?** It won a 30-question comparison on Jan 1, 2027 (retriever: FAISS; latency excludes throttle waits; cost from reported token usage at list prices). Source: `.internal/progress/stage-4.6-eval/eval-run-20270101-140641.md` (local, git-ignored).

| Metric | gpt-6-luna | gpt-4o-mini | gemma-4-31b-it |
|---|---|---|---|
| Hit@3 retrieval (same for all) | 63.2% | 57.9% | 50.0% |
| Hit@3 answer (trails named) | 68.4% | 63.2% | 100.0% (answered 2 questions only) |
| Grounded answers | 100% | 100% | 100% |
| Invented ids/names; number fixes; answers the post-check changed | 0; 0; 0 | 0; 0; 0 | 0; 0; 0 |
| Follow-up resolution | 9/10 | 9/10 | 2/2 |
| Clarifying question on ambiguous | 5/5 | 2/5 | n/a |
| Refusal correct | 5/5 | 5/5 | n/a |
| Time to first text p50 / p95 (s) | 0.92 / 2.18 | 0.84 / 1.62 | 38.7 / 39.2 |
| Full answer p50 / p95 (s) | 1.31 / 3.51 | 2.12 / 4.60 | 39.9 / 40.3 |
| Tokens in / out | 30958 / 2121 | 30691 / 2759 | 2375 / 999 |
| Cost per 1,000 questions (USD) | 0.1385 | 0.2086 | 0.0000 (free tier) |
| Errors | 0 | 0 | 2 (stopped after 2 in a row) |

Decision: Gemma 4 (free tier) fails the latency rule (p95 time to first text 39.2 s against a 4 s limit), so it cannot be the primary. gpt-6-luna is the default: better answer and retrieval hit rate, 5/5 clarifying questions against 2/5, and about a third less cost per question. The worst-case pilot (20 testers x 15 questions/day x 30 days = 9,000 questions) is about $1.25 per month. The sample is 30 questions, so small differences are not conclusive. Rollback until Jan 13, 2027: `CHAT_MODEL=gpt-4o-mini` (OpenAI shuts it down on Jan 14, 2027). Prices used for cost logging are in `backend/app/services/usage.py` (`gpt-6-luna` $0.10 in / $0.50 out per 1M tokens; the file marks the Gemini prices "TODO: verify").

**Why Docker?** A container image runs the same in development and production. Until December 2026 it ran on AWS ECS Fargate; that pipeline was removed and a Google Cloud Run setup is being prepared (see [deployment.md](deployment.md)).

**Accounts.** Google sign-in only, through Firebase Auth, with ID tokens verified by the backend (see [Accounts and authorization](#accounts-and-authorization)). Accounts are optional for browsing; they gate writing (reviews, condition reports) and the AI features. Fitness profiles and saved trails still live in `localStorage`; chat sessions belong to the signed-in user.

---

## How it differs from AllTrails

- **Natural-language search.** AllTrails uses keyword filters. TrailBlaze answers plain-English questions from 5,630 indexed trails and adds weather context.
- **Wildlife.** AllTrails mentions wildlife inside reviews. TrailBlaze shows recent research-grade iNaturalist observations near the trail, with photos and dates, and flags bear, mountain lion and moose sightings on map pins.
- **Government data.** COTREX for trail geometry and the NPS API for park alerts.
- **TrailBlaze Score.** Quality-oriented scoring instead of a popularity-weighted star average.
- **Structured condition reports.** Six condition types with timestamps and a live feed. They are not used by the AI pipeline.

---

## Known limitations

- Every document in the FAISS index (5,630) has coordinates, and the index leaves out the 84 trails without a believable Colorado location. Place-aware retrieval uses them; the rest of retrieval does not. The weather agent reads the first retrieved document's `lat`/`lng`, or falls back to a place name in the question or a central-Colorado default. "Trails near Leadville" still returns USFS trails 48-126 mi away (no Leadville alias).
- Seeded reviews are synthetic (`review_generator.py`, `seed_reviews.py`) and hidden by default (`SHOW_SAMPLE_REVIEWS`); condition reports can also be seeded (`seed_conditions.py`).
- Route geometry is stored per trail (`trail_geometry`); a trail with no stored route is fetched once from its own source, and NPS or OSM trails without a stored route have no route. The Route tab says so.
- The listed and the mapped length can differ (COTREX geometry is matched by name, so a route can hold every segment with that name). Stage 4.5a computes the mapped length from the cleaned route, splits routes that merge same-named trails more than 1 mi apart, and shows the mapped length as "Length" when it differs from the listed one by more than 25% (741 trails locally). 136 trails whose geometry is far shorter than the real trail hide length, gain and time instead. One route (`usfs:920`) has an ambiguous same-name cluster and is flagged `merged_same_name`. The mapped lengths have not been checked on the ground (TODO: verify).
- 84 trails (82 OSM, 2 USFS) have no believable Colorado location (73 outside Colorado, 11 with no coordinates) and are left out of `/api/trails/featured` (5,630 of 5,714 are returned) and the index; they open only by id.
- Until the elevation and photo batches finish (they run over several days), some trails still show the listed elevation gain or none, and most trails have no photo (117 of 2,587 searched so far). Mapillary photo links expire after about 4 weeks.
- The production backend (revision 00004) predates this stage: until the post-merge deploy, production still has the canned chat fallback, no `/api/feedback` and no `/api/client-errors`, and `/featured` still omits unrated trails.
- The Hiking Project fields (`hp_*`) are mostly empty; earlier docs say the Hiking Project API shut down in December 2020 (TODO: verify).

---

## Planned, not implemented

Earlier docs described a three-stage retrieval pipeline. None of it is in the code. The rationale is kept here for future work, which should be added only if an evaluation shows a gain.

1. **HyDE (hypothetical document embeddings).** Short queries ("easy hike near Denver") and long trail documents are written very differently. HyDE has the LLM write a hypothetical trail description first and embeds that, which is closer in style to the indexed documents. Expected cost: one extra LLM call per query (an earlier doc estimated about 2 s).
2. **Hybrid BM25 + FAISS with reciprocal rank fusion.** FAISS captures meaning but can miss exact names ("Royal Arch Trail"); BM25 scores exact keyword matches. Fusing both lists covers vague and exact queries.
3. **Cross-encoder reranking.** FAISS and BM25 score query and document separately; a cross-encoder (earlier docs named `cross-encoder/ms-marco-MiniLM-L-6-v2`, about 80 MB, CPU) reads them together and reorders a small candidate set, for example the fused top 20 down to the top 5.

Other ideas from earlier notes that are not built: a three-layer deduplication across all sources. The OSM loader (`data_engineering/connectors/osm_overpass_connector.py`) does deduplicate its own records against existing data, by `osm_id`, by name plus rounded centroid, and by fuzzy name match above 85% within 0.05°; see [data-pipeline.md](data-pipeline.md#loaders-for-usfs-osm-and-nps).

---

## Repository layout

Generated from `git ls-files` plus the Stage 3 frontend work (December 2026). `__init__.py` files and dataset contents omitted.

```
├── ai/
│   ├── index/                  index.faiss, index.pkl (FAISS index, committed)
│   ├── langgraph/              agents.py, graph.py, state.py
│   ├── quality_checks/         rag_quality.py
│   ├── rag/                    rebuild_index.py, retriever.py
│   ├── services/               geocode.py, geography.py, weather.py
│   ├── tests/                  6 test files
│   └── conftest.py, requirements.txt
├── backend/
│   ├── app/
│   │   ├── models/             chat.py, itinerary.py, session.py, trail.py
│   │   ├── routes/             18 route modules
│   │   ├── services/           ai_service, crowd_predictor, geometry_cache, rate_limit, scoring,
│   │   │                           seasonal_analyzer, timefmt, trail_lookup, unavailable, wildlife_alerts
│   │   └── config.py, database.py, main.py
│   ├── scripts/                cache_trail_centroids, cache_trail_photos, cache_wildlife_alerts,
│   │                           seed_conditions, seed_reviews
│   ├── tests/                  12 test files (api, e2e, feedback, health, honest states, rate limit,
│   │                           geometry cache, trail ids, warm-up, ...) and fixtures/ (the CI seed)
│   └── conftest.py, requirements.txt
├── data_engineering/
│   ├── cleaning_chunking/      chunker.py, normalizer.py
│   ├── connectors/             cotrex_api.py, cotrex_geometry.py, mongo_loader.py (COTREX); usfs_connector.py,
│   │                           osm_overpass_connector.py, nps_rmnp_connector.py, centroids.py, mongo_guard.py
│   ├── migrations/             add_trail_ids.py
│   ├── datasets/               3 JSON files (see data-pipeline.md)
│   ├── pipeline/               fetch_cotrex.py, full_pipeline.py
│   ├── scrapers/               review_generator.py (synthetic reviews)
│   ├── tests/                  15 test files
│   ├── conftest.py, trail_ids.py
│   └── load_all.py             runs the USFS/OSM/NPS loaders (local MongoDB only by default)
├── docs/                       architecture, setup, data-pipeline, deployment
│   └── assets/                 screenshot-desktop.jpg; diagrams/ (system-overview, rag-pipeline,
│                               accounts-and-access as .svg/.png; src/ generator script)
├── frontend/nextjs-app/
│   ├── src/app/                page.tsx, layout.tsx, globals.css (design tokens)
│   ├── src/features/           shell, explore, saved, ask, me, trail, map, feedback
│   ├── src/components/         TrailMap, ChatPanel, ItineraryBuilder, TrailComparison, ConditionsFeed,
│   │                           ErrorBoundary; ui/ (the primitives)
│   ├── src/lib/, src/store/    api, apiFetch, copy, clientErrors, theme, time, version; app.ts (zustand)
│   ├── e2e/                    Playwright specs (flows, states, a11y, map, theme, report, crawl, shots)
│   └── next.config.ts, playwright.config.ts, eslint.config.mjs, vercel.json, package.json, package-lock.json
├── scripts/                    start.sh, stop.sh (start.sh writes git-ignored logs/)
├── .github/workflows/ci.yml    jobs python, frontend (lint, token grep guard, build) and e2e; every push and pull request
├── .dockerignore, .gcloudignore, .gitignore, Dockerfile, docker-compose.yml (local MongoDB),
│   README.md, LICENSE, CONTRIBUTING.md, pytest.ini, conftest.py, requirements-deploy.txt, requirements-dev.txt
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

**Task 1: AI orchestration.** Python, LangGraph, FAISS, OpenAI/Claude API. Build a LangGraph state flow routing prompts across weather and vector agents; embed sample queries into a test FAISS index; synthesize answers from retrieved context with controlled multi-agent logic. *Output:* a runnable script that takes a hardcoded prompt, creates embeddings, retrieves from a dummy FAISS store and returns one grounded answer through LangGraph. (Built as a demo script, removed in December 2026 once the full pipeline replaced it.)

**Task 2: Data engineering.** Python, BeautifulSoup, Selenium, COTREX API, MongoDB. Scrape Colorado trail reviews from approved forum sources; pull official trail metadata and geospatial fields from COTREX; clean, normalize and chunk content into embedding-ready records with traceable source fields. *Output:* a validated dataset of at least 1,000 Colorado trails with metadata and reviews, as JSON or MongoDB documents, chunked for vectorization. (Built with COTREX data and synthetic reviews; no scraping.)

**Task 3: Backend.** Python, FastAPI, MongoDB, Postman. Build FastAPI service layers connecting the frontend to the AI entry points; define MongoDB collections for sessions, chat history and itineraries; create baseline routes verified with Postman. *Output:* a running FastAPI backend with route scaffolding, mock responses, data-model integration and tested endpoint collections.

**Task 4: Frontend.** Next.js, React, TailwindCSS, Mapbox GL JS. Build a mobile-first responsive interface; chat input for natural-language questions; map pins and trail overlays with simulated updates driven by chat. *Output:* a frontend shell with simulated assistant replies and matching map behaviour. (Built with Leaflet instead of Mapbox GL JS.)

**Task 5: DevOps.** Docker, AWS (EC2/Elastic Beanstalk), GitHub Actions. Containerize frontend and backend; GitHub Actions pipelines that build and validate images after merges; provision AWS runtime infrastructure. *Output:* a CI/CD pipeline and cloud deployment where repository updates trigger builds and deploys. (Built for the backend only, on ECS Fargate; the frontend is on Vercel.)

**Task 6: Integration.** Git, AWS, Docker. Connect frontend calls to live FastAPI endpoints; run LangGraph inside the backend for real multi-agent handling; link MongoDB trail records with FAISS retrieval. *Output:* the integrated production flow from query to answer, with merges completed and one end-to-end acceptance scenario verified.

</details>

<details>
<summary>Original feature list from the first project description (<code>Project-Desc.txt</code>), with corrections</summary>

- Multi-turn chat with context memory; weather-aware warnings (snow, ice, storms); answers grounded in database trails. ✔
- Map with clustering; click a cluster to list its trails; click a pin for details; hover tooltip with name, city, difficulty, distance; route polyline with start/end markers. ✔ Pins and routes are colored by difficulty (Easy green, Moderate amber, Hard red, Unrated gray).
- Weather: current conditions (temperature, humidity, wind, UV), 4-day forecast with snow and rain, hiking advisory, safety notes. ✔
- Trail detail: hero photo, stats grid, weather, advisory banner, forecast, dog-friendly status, manager, route info, photo gallery. ✔ Photos come from the Unsplash cache, not Lorem Picsum.
- Search across trail names and cities; difficulty filter; AI recommendations section from chat results. ✔
- Focus areas: real-time data integration, scalable async architecture, user safety, clean UI with clustering and animations.

</details>
