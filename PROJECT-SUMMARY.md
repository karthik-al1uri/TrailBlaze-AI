# TrailBlaze AI — Project Summary

> **Prepared for architecture review.** This document covers the project's purpose, tech stack, architecture, component interactions, external services, deployment setup, and key design decisions.

---

## 1. Project Name & Purpose

**TrailBlaze AI** is a full-stack, AI-powered trail discovery and recommendation platform for Colorado. It aggregates data from four government sources, combines it with real-time weather, NLP-powered sentiment analysis, and a LangGraph-based multi-agent AI pipeline to answer natural-language hiking questions through an interactive web UI.

**Course:** Big Data Analytics, Spring 2026
**Team:** 6 contributors across 6 task areas

### What the Platform Does

- **AI-Powered Trail Search** — Users ask natural-language questions ("best moderate hike near Boulder with good weather") and receive context-aware recommendations via a RAG pipeline
- **Interactive Trail Map** — Leaflet-based map with 5,661+ trail pins, difficulty-colored markers, clustered views, and 4 base layers
- **Real-Time Weather Integration** — Live weather forecasts, hiking advisories, and dynamic difficulty adjustment based on current conditions
- **Trail Detail Intelligence** — Elevation profiles, crowd predictions, seasonal heatmaps, wildlife alerts, trail reviews, sentiment analysis, and a proprietary TrailBlaze Score™
- **Data Aggregation** — Unified trail database from COTREX, USFS, NPS, and OpenStreetMap

---

## 2. Tech Stack

### Tech Stack at a Glance

| Layer | Technology | Version / Detail |
|---|---|---|
| **Frontend** | Next.js, React, TailwindCSS | Next.js 15, React 19, TailwindCSS 4 |
| **Maps** | Leaflet + leaflet.markercluster | OpenTopoMap, OSM, ESRI Satellite, USGS Topo base layers |
| **Backend** | FastAPI, Python, Uvicorn | Python 3.11, async endpoints |
| **Database** | MongoDB Atlas | M0 free tier (512MB limit, ~4MB used) |
| **AI Orchestration** | LangGraph | Multi-agent state machine |
| **Vector Search** | FAISS | 5,661 trail embeddings |
| **LLM** | OpenAI GPT-4o-mini | Chat completions + HyDE generation |
| **Embeddings** | OpenAI text-embedding-3-small | 1536-dimensional vectors |
| **Reranking** | cross-encoder/ms-marco-MiniLM-L-6-v2 | ~80MB, CPU inference |
| **Keyword Search** | BM25 (rank-bm25) | Hybrid with vector search |
| **NLP / Sentiment** | DistilBERT (Hugging Face) | Review sentiment extraction |
| **Weather API** | Open-Meteo | Free, no API key required |
| **Wildlife API** | iNaturalist | Free, no API key required |
| **Photo API** | Unsplash | API key required, 50 req/hour demo tier |
| **Park Alerts** | NPS Developer API | API key required |
| **Map Overlays** | WaymarkedTrails | Hiking route overlay tiles |
| **Containerization** | Docker | python:3.11-slim base image |
| **CI/CD** | GitHub Actions | Auto-deploy on push to main |
| **Cloud (Backend)** | AWS ECR | Docker image registry |
| **Cloud (Frontend)** | Vercel | Next.js hosting |

### Tech Stack Mapped to Functionality

| Functionality | Technologies Used |
|---|---|
| **Natural-language trail recommendations** | LangGraph, OpenAI GPT-4o-mini, FAISS, BM25, cross-encoder reranker |
| **Trail data aggregation (5,661 trails)** | COTREX ArcGIS REST API, USFS EDW API, NPS ArcGIS REST, OSM Overpass API, MongoDB |
| **Interactive trail map** | Leaflet, leaflet.markercluster, OpenTopoMap/OSM/ESRI/USGS tile layers |
| **Real-time weather & hiking advisory** | Open-Meteo API, FastAPI backend |
| **Trail search & filtering** | FAISS vector search, BM25 keyword search, MongoDB queries |
| **Elevation profiles** | USGS Elevation API, SVG/Recharts rendering |
| **Trail photos** | Unsplash API, MongoDB caching |
| **User reviews & ratings** | MongoDB (trailblaze.reviews), FastAPI endpoints |
| **Sentiment analysis on reviews** | DistilBERT (Hugging Face transformers), Python pipeline |
| **Crowd prediction** | Custom algorithm in Python (time-of-day + day-of-week + season) |
| **Seasonal heatmap** | Custom algorithm using historical weather patterns |
| **Wildlife alerts** | iNaturalist API, MongoDB caching, batch refresh script |
| **TrailBlaze Score™** | Custom composite scoring (reviews + conditions + weather + popularity) |
| **Drive-time / isochrone filtering** | OpenRouteService API, GeoJSON polygon rendering |
| **Fitness matching** | Client-side localStorage, no backend |
| **CI/CD pipeline** | GitHub Actions → AWS ECR (backend) + Vercel (frontend) |

---

## 3. Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                        USER (Browser)                           │
│                     http://localhost:3000                        │
└──────────────────────────┬──────────────────────────────────────┘
                           │
                    Next.js Rewrites
                    /api/* → :8000/api/*
                           │
┌──────────────────────────▼──────────────────────────────────────┐
│                  FRONTEND — Next.js 15                           │
│  ┌─────────┐  ┌──────────┐  ┌───────────┐  ┌────────────────┐  │
│  │TrailMap  │  │TrailCards│  │TrailDetail│  │  ChatPanel     │  │
│  │(Leaflet)│  │(sidebar) │  │(detail)   │  │  (AI chat)     │  │
│  └─────────┘  └──────────┘  └───────────┘  └────────────────┘  │
│                      lib/api.ts (all fetches)                   │
└──────────────────────────┬──────────────────────────────────────┘
                           │ HTTP (fetch)
┌──────────────────────────▼──────────────────────────────────────┐
│                  BACKEND — FastAPI (port 8000)                   │
│                                                                  │
│  routes/                    services/                             │
│  ├── health.py              ├── ai_service.py ──────────┐        │
│  ├── trails.py              ├── crowd_predictor.py      │        │
│  ├── chat.py ───────────────┤  scoring.py               │        │
│  ├── weather.py             ├── seasonal_analyzer.py    │        │
│  ├── conditions.py          └── wildlife_alerts.py      │        │
│  ├── reviews.py                                         │        │
│  ├── photos.py              config.py (env vars)        │        │
│  ├── nps.py                 database.py (Motor client)  │        │
│  ├── geometry.py                                        │        │
│  ├── isochrone.py                                       │        │
│  ├── sessions.py                                        │        │
│  ├── itineraries.py                                     │        │
│  ├── narrate.py                                         │        │
│  └── sun.py                                             │        │
└─────────────────────┬───────────────────────────────────┘        │
                      │                                            │
           ┌──────────▼──────────┐                ┌────────────────▼───┐
           │   MongoDB Atlas     │                │   AI PIPELINE      │
           │   (trailblaze DB)   │                │                    │
           │                     │                │  LangGraph Flow:   │
           │  trails: 5,661      │                │  Query             │
           │  centroids: 19,103  │                │   → Router Agent   │
           │  photos: 4,977      │                │   → Vector Agent   │
           │  conditions: var    │                │   → Weather Agent  │
           │  reviews: var       │                │   → Synthesizer    │
           └─────────────────────┘                │                    │
                                                  │  RAG Pipeline:     │
                                                  │  HyDE → BM25+FAISS│
                                                  │   → Cross-Encoder  │
                                                  │   → Top-5 results  │
                                                  │                    │
                                                  │  FAISS Index:      │
                                                  │  5,661 vectors     │
                                                  └────────────────────┘
```

### Request Flow (AI Chat)

1. User types query in `ChatPanel.tsx`
2. Frontend calls `POST /api/chat` via Next.js rewrite proxy
3. `chat.py` route invokes `ai_service.py`
4. LangGraph state machine executes:
   - **Router Agent** — classifies intent (`trail` / `weather` / `both` / `national_park`)
   - **Vector Agent** — runs 3-stage RAG retrieval (HyDE → hybrid BM25+FAISS → cross-encoder rerank)
   - **Weather Agent** — fetches live weather from Open-Meteo for trail coordinates
   - **Synthesizer Agent** — GPT-4o-mini generates the final response with trail context + weather
5. Response returned to frontend with trail references for map highlighting

---

## 4. Key Components & Interactions

### 4.1 AI Pipeline (`ai/`)

| Component | File | Role |
|---|---|---|
| **LangGraph Agents** | `ai/langgraph/agents.py` | Router, Vector, Weather, Synthesizer agents |
| **State Machine** | `ai/langgraph/graph.py` | Compiles agent graph, defines execution order |
| **Shared State** | `ai/langgraph/state.py` | `TrailBlazeState` TypedDict (query, intent, context, weather, response, filters) |
| **RAG Retriever** | `ai/rag/retriever.py` | `retrieve_context()` — 3-stage retrieval with HyDE, hybrid search, reranking |
| **FAISS Store** | `ai/vector_store/faiss_store.py` | Vector index management, loaded from `ai/index/index.faiss` |
| **Quality Checks** | `ai/quality_checks/rag_quality.py` | Evaluation metrics for retrieval accuracy |
| **Geography** | `ai/services/geography.py` | Region coordinate mapping for Colorado areas |
| **Weather** | `ai/services/weather.py` | Open-Meteo API wrapper |

### 4.2 Backend (`backend/app/`)

- **22 API endpoints** across 14 route files
- **Motor** async MongoDB driver for all database operations
- **CORS** configured via `config.py` with environment variable support
- **FAISS index** loaded from disk at startup (not rebuilt per-request)

### 4.3 Frontend (`frontend/nextjs-app/`)

| Component | Purpose |
|---|---|
| `TrailMap.tsx` | Leaflet map with clustered difficulty-colored pins, 4 base layers, hiking route overlay |
| `TrailDetail.tsx` | Full trail detail panel: photos, weather, elevation, reviews, crowd prediction, wildlife |
| `TrailCards.tsx` | Sidebar trail list with search, filters, fitness matching, score sorting |
| `ChatPanel.tsx` | Floating AI chat panel connected to LangGraph backend |
| `ClusterDrawer.tsx` | Bottom sheet for small trail clusters |
| `ElevationProfile.tsx` | SVG elevation chart from USGS data |
| `api.ts` | Centralized API client with all fetch functions and TypeScript interfaces |

### 4.4 Data Engineering (`data_engineering/`)

| Component | Purpose |
|---|---|
| `connectors/cotrex_api.py` | COTREX ArcGIS REST API → 1,272 Colorado trails |
| `connectors/mongo_loader.py` | Bulk trail ingestion to MongoDB |
| `pipeline/full_pipeline.py` | Full ETL orchestration |
| `pipeline/fetch_cotrex.py` | COTREX fetch → normalize → chunk pipeline |
| `pipeline/sentiment_analyzer.py` | DistilBERT sentiment extraction from reviews |

**Additional connectors (in source repo):**
- **NPS RMNP** — 160 Rocky Mountain National Park trails
- **USFS EDW** — 3,220 forest trails (POST + Colorado bbox)
- **OSM Overpass** — 1,009 trails (3-layer dedup, mirror fallback)

---

## 5. External Services & APIs

| Service | Purpose | Auth | Rate Limit |
|---|---|---|---|
| **OpenAI** | GPT-4o-mini (chat + HyDE), text-embedding-3-small | API key (`OPENAI_API_KEY`) | Pay-per-use |
| **MongoDB Atlas** | Primary database (M0 free tier) | Connection string (`MONGO_URI`) | 512MB storage |
| **Open-Meteo** | Weather forecasts + current conditions | None (free) | Generous, no documented limit |
| **iNaturalist** | Wildlife observations near trails | None (free) | ~10,000 req/day |
| **Unsplash** | Trail hero photos (cached in MongoDB) | API key (`UNSPLASH_ACCESS_KEY`) | 50 req/hour (demo) |
| **NPS Developer API** | National park alerts | API key (`NPS_API_KEY`) | Standard tier |
| **COTREX ArcGIS REST** | Colorado trail metadata | None (public) | Standard ArcGIS limits |
| **USFS EDW** | US Forest Service trail data | None (public) | Standard limits |
| **OSM Overpass** | OpenStreetMap trail data | None (public) | Fair use |
| **OpenRouteService** | Isochrone/drive-time polygons | API key (`ORS_API_KEY`) | Free tier |
| **OpenTopoMap / OSM / ESRI** | Map tile layers | None | Standard tile usage |
| **WaymarkedTrails** | Hiking route overlay tiles | None | Fair use |
| **USGS Elevation API** | Elevation profile data | None | Standard limits |

---

## 6. Deployment Setup

### Local Development

```bash
bash scripts/start.sh    # Starts backend (port 8000) + frontend (port 3000) with health checks
bash scripts/stop.sh     # Stops both servers
```

### Containerization (Backend)

- **Dockerfile**: `python:3.11-slim` base, installs from `requirements-deploy.txt`, exposes port 8000
- **Entrypoint**: `uvicorn backend.app.main:app --host 0.0.0.0 --port 8000`
- `.dockerignore` excludes `.venv`, `node_modules`, `frontend`, `data_engineering`, `.env`, `*.faiss`, `*.pkl`

### CI/CD Pipeline (GitHub Actions)

**Trigger:** Push to `main` branch

| Job | Target | Action |
|---|---|---|
| `deploy-backend` | AWS ECR | Build Docker image, tag with commit SHA, push to `trailblaze-backend` repo |
| `deploy-frontend` | Vercel | Deploy Next.js app from `frontend/nextjs-app/` |

**Required GitHub Secrets:**
- `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` — for ECR push
- `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` — for frontend deploy

### Environment Variables

| Variable | Location | Purpose |
|---|---|---|
| `MONGO_URI` | `ai/.env` | MongoDB Atlas connection string |
| `OPENAI_API_KEY` | `ai/.env` | OpenAI API access |
| `UNSPLASH_ACCESS_KEY` | `ai/.env` | Trail photos |
| `NPS_API_KEY` | `ai/.env` | NPS park alerts |
| `NEXT_PUBLIC_API_URL` | `frontend/.env.local` | Backend URL for Next.js |
| `NEXT_PUBLIC_API_BASE_URL` | Runtime / Vercel | Cloud backend URL override |

---

## 7. Key Design Decisions & Constraints

### Architecture Decisions

- **LangGraph over LangChain Chains** — Chosen for its stateful multi-agent orchestration. Each agent has a clear role (routing, retrieval, weather, synthesis) and shares state via `TrailBlazeState` TypedDict. This allows conditional execution based on intent classification.

- **3-Stage RAG Pipeline (HyDE → Hybrid → Rerank)** — Short user queries like "easy hike near Boulder" produce poor embeddings. HyDE generates a hypothetical trail description first, improving vector search. BM25 handles exact name matches. Cross-encoder reranking provides precise final scoring. This yields significantly better results than single-stage retrieval.

- **FAISS Pre-built Index (loaded from disk)** — The FAISS index is built offline via `python -m ai.rag.rebuild_index` and loaded at startup. This avoids a 60+ second cold start from re-embedding 5,661 trails. The index files (~12MB) are excluded from git.

- **Next.js Rewrite Proxy** — Frontend calls `/api/*` which Next.js rewrites to `localhost:8000/api/*`. This avoids CORS issues in development and allows the backend URL to be swapped via environment variable in production.

- **MongoDB Atlas M0 Free Tier** — Chosen for zero cost with adequate storage (512MB, only ~4MB used). Motor async driver used for non-blocking database operations. Trail photos and wildlife alerts are cached in MongoDB to reduce external API calls.

- **No Authentication** — Out of scope for the course project. Fitness profiles and saved trails use `localStorage` only.

### Constraints

- **MongoDB M0**: 512MB storage limit (currently ~4MB — well within limits)
- **Unsplash Demo Tier**: 50 requests/hour — photos are cached in MongoDB to stay within limits
- **iNaturalist**: ~10,000 requests/day — wildlife alerts are batch-cached via cron script
- **HyDE Latency**: Adds ~2 seconds per chat query (extra GPT call) — tradeoff for better retrieval quality
- **Cross-Encoder Model**: ~80MB download on first run, CPU-only inference
- **92 trails have no coordinates** — excluded from map display (expected from source data)
- **HP rating data mostly null** — Hiking Project API shut down December 2020
- **FAISS/PKL files excluded from git** — too large; must be rebuilt after clone (`python -m ai.rag.rebuild_index`)
- **ai/.env never committed** — contains real API keys; only `.env.example` is tracked

### Data Sources & Coverage

| Source | Trails | Method |
|---|---|---|
| COTREX (Colorado Parks & Wildlife) | 1,272 | ArcGIS REST API |
| USFS (US Forest Service) | 3,220 | EDW API with Colorado bounding box |
| NPS (National Park Service) | 160 | ArcGIS REST (RMNP only) |
| OSM (OpenStreetMap) | 1,009 | Overpass API with 3-layer deduplication |
| **Total** | **5,661** | |

---

## 8. Database Schema

### MongoDB Collections

| Collection | Documents | Purpose |
|---|---|---|
| `trailblaze.trails` | 5,661 | All trail data (merged from 4 sources) |
| `trailblaze.trail_centroids` | 19,103 | Cached lat/lng for fast map rendering |
| `trailblaze.trail_photos` | 4,977 | Unsplash photos (3 per trail, cached) |
| `trailblaze.conditions` | variable | Crowdsourced trail condition reports |
| `trailblaze.reviews` | variable | User reviews and ratings |

### Trail Document (key fields)

```
name: str (required)        difficulty: str          length_miles: float
elevation_gain_ft: float    surface: str             dog_friendly: bool
source: str                 manager: str             region: str
coordinates: {lat, lng}     trailblaze_score: float  sentiment_summary: dict
wildlife_alert: bool        wildlife_alert_species: str
```

---

## 9. Completed Features

| Feature | Description |
|---|---|
| **AI Chat** | Natural-language trail recommendations via LangGraph pipeline |
| **Interactive Map** | Leaflet with clustered difficulty-colored pins, 4 base layers |
| **Trail Detail Panel** | Photos, weather, elevation, conditions, reviews, wildlife |
| **Fitness Matching** | Client-side profile matching with pace estimates |
| **Isochrone Filter** | Drive-time polygon filtering via OpenRouteService |
| **Crowd Prediction** | Time/day/season-based crowd level estimation |
| **Seasonal Heatmap** | Month-by-month trail condition predictions |
| **User Reviews** | Submit and browse reviews with star ratings |
| **Sentiment Analysis** | DistilBERT theme extraction from reviews |
| **Best Day Predictor** | 7-day weather scoring for optimal hiking day |
| **TrailBlaze Score™** | Composite trail quality score (0-100) |
| **Wildlife Alerts** | iNaturalist-based alerts on map pins |
| **Donut Cluster Icons** | SVG difficulty-proportion visualization |

---

*Generated: 2026-04-11 | Source: TrailBlaze-AI repository*
