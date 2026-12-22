# TrailBlaze AI

A trail assistant for Colorado hikers: an interactive Leaflet map of trails plus a chat assistant that answers natural-language hiking questions with retrieval-augmented generation (RAG) over 5,661 trail records, live weather, wildlife sightings and park alerts.

Built for the Big Data Analytics course, Spring 2026.

> **Live demo status (checked 2026-12-19):** the frontend at https://trail-blaze-ai.vercel.app loads (HTTP 200), but `GET /api/trails/featured` through it returns **502**, so the hosted map shows no trails. To try the app, run it locally: see [docs/setup.md](docs/setup.md).

---

## What it does

- **Chat assistant.** A four-node LangGraph graph (`ai/langgraph/`): router → FAISS retrieval → weather → answer synthesis with GPT-4o-mini at temperature 0. Retrieval returns the top 3 trails, with optional source/region filters (for Rocky Mountain National Park questions) or place-name filters (for example "near Boulder"). The API response lists the trails the answer drew on (`trails_referenced`), and the map highlights them. Chat supports English and Spanish answers and voice input.
- **Trail map.** Leaflet with marker clustering, four base layers (Street, Topo, Satellite, USGS Topo) and optional overlays (hiking routes, terrain, crowd density). The "Fire Risk" and "Avalanche Zones" overlays don't show real fire or avalanche data yet; see [docs/design-review.md](docs/design-review.md), which also lists the known mobile layout problems.
- **Trail detail panel.** Elevation profile, current weather and 4-day forecast, a weather-adjusted difficulty badge, a short AI-written preview, a TrailBlaze Score, crowd and best-day predictions, a seasonal heatmap, NPS alerts, sunrise/sunset times, recent wildlife sightings, reviews, condition reports, and nearby and similar trails.
- **Planning tools.** Drive-time filter (OpenRouteService isochrones, with a radius fallback when no key is set), fitness-profile matching, saved trails, side-by-side comparison of up to 4 trails, an AI itinerary builder, and "Surprise me".
- **GPX.** The backend exports a trail as a `.gpx` file (`GET /api/geometry/gpx`). In the main UI, "View Route" opens a route preview; the download button is on the separate `/gpx-preview?trail=<name>` page, which the main UI does not link to yet.

The full feature list, API reference and pipeline details are in [docs/architecture.md](docs/architecture.md).

## Data

The FAISS index committed in `ai/index/` holds 5,661 trail documents embedded with OpenAI `text-embedding-3-small` (1,536 dimensions). Counts by source, read from `ai/index/index.pkl`:

| Source | Trails |
|---|---|
| USFS (US Forest Service) | 3,220 |
| COTREX (Colorado Trail Explorer, state data) | 1,272 |
| OSM (OpenStreetMap) | 1,009 |
| NPS (Rocky Mountain National Park) | 160 |
| **Total** | **5,661** |

This repository contains the COTREX ingestion pipeline. The USFS, NPS and OSM connectors that produced the other 4,389 records are not in this repository (TODO: verify where that code lives). Trail reviews in the dataset are synthetic, generated from templates by `data_engineering/scrapers/review_generator.py`. Details: [docs/data-pipeline.md](docs/data-pipeline.md).

## Architecture diagrams

These are the original design diagrams from Spring 2026. Each caption notes where the built system differs from the design.

### Diagram A: RAG application
![RAG application flow](docs/assets/Diagrams/RAG.drawio.png)

Matches the code: LangGraph router, FAISS vector retrieval, weather agent, LLM answer. Differences: only OpenAI models are used (no Claude), and the API returns the answer, the referenced trails and a basic quality check, but no confidence score.

### Diagram B: Platform services
![Platform services](docs/assets/Diagrams/Pipeline%20Service.jpg)

Differences: the web app is built on Leaflet (Mapbox is only an optional tile layer); there are no forum scrapers (reviews are synthetic); there is no auth service, only anonymous chat sessions; the backend runs on AWS ECS Fargate, not EC2 or Elastic Beanstalk; logging is CloudWatch via the ECS task definition, with no separate monitoring.

### Diagram C: Integrated system flow
![Integrated system flow](docs/assets/Diagrams/Final-Integration.drawio.png)

Difference: only OpenAI models are used.

## Tech stack

| Layer | Technology | Where |
|---|---|---|
| Frontend | Next.js 15, React 19, Tailwind CSS 4, Leaflet + leaflet.markercluster | `frontend/nextjs-app/` |
| Backend | FastAPI, Uvicorn, Pydantic, Motor (async MongoDB driver) | `backend/app/` |
| Database | MongoDB Atlas | `backend/app/database.py` |
| AI | LangGraph, LangChain, FAISS, OpenAI GPT-4o-mini and text-embedding-3-small | `ai/`, `backend/app/services/ai_service.py` |
| Offline NLP | DistilBERT sentiment model (`distilbert-base-uncased-finetuned-sst-2-english`) for review themes | `data_engineering/pipeline/sentiment_analyzer.py` |
| Live data | Open-Meteo, iNaturalist, NPS API, sunrise-sunset.org, OpenRouteService, Nominatim, USGS elevation (EPQS), COTREX ArcGIS | see [architecture](docs/architecture.md#external-services) |
| Deployment | Docker, GitHub Actions, AWS ECR, AWS ECS Fargate (backend); Vercel (frontend) | `Dockerfile`, `.github/workflows/deploy-ecs.yml`, `infra/aws/` |

## Run locally

Short version (details and troubleshooting in [docs/setup.md](docs/setup.md)):

```bash
# create .env in the repo root (KEY=value lines; variables in docs/setup.md#3-environment-variables)
python3.11 -m venv .venv && source .venv/bin/activate
pip install -r ai/requirements.txt -r backend/requirements.txt
(cd frontend/nextjs-app && npm ci)
bash scripts/start.sh                   # backend :8000, frontend :3000
```

## Tests

```bash
docker compose up -d --wait     # local MongoDB; the tests never use MONGO_URI or Atlas
pytest ai/tests backend/tests data_engineering/tests
```

76 tests in 11 files. The backend tests need the local MongoDB with trail data loaded (see [docs/setup.md](docs/setup.md#9-run-the-tests)). Result on 2026-12-19: 74 passed; 2 chat end-to-end tests fail with a placeholder OpenAI key. With `OPENAI_API_KEY` empty (2026-12-21): 71 passed, the 5 tests in `backend/tests/test_e2e.py` error at setup. The GitHub Actions workflow does not run tests yet.

## Repository layout

```
ai/                   LangGraph agents, retriever, FAISS index files (ai/index/), quality checks, tests
backend/              FastAPI app (app/), maintenance scripts (scripts/), tests, Postman collection
data_engineering/     COTREX ingestion, cleaning, chunking, datasets, sentiment script, tests
frontend/nextjs-app/  Next.js web app
mobile/               Expo React Native app (experimental, not maintained)
infra/aws/            ECS task definition and IAM policy for the backend secret
scripts/              start.sh, stop.sh, test_features.sh
assets/Diagrams/      architecture diagrams (images + draw.io XML)
docs/                 documentation
logs/                 server logs written by scripts/start.sh
```

## Documentation

- [docs/setup.md](docs/setup.md): install, configure, run, test, troubleshoot
- [docs/architecture.md](docs/architecture.md): system design, AI pipeline, API reference, frontend features
- [docs/data-pipeline.md](docs/data-pipeline.md): ingestion, cleaning, deduplication, enrichment, index build
- [docs/deployment.md](docs/deployment.md): Docker, GitHub Actions, AWS ECS, Vercel, environment variables
- [docs/agent-context.md](docs/agent-context.md): project context file for AI coding assistants
- [docs/CHANGELOG-cleanup.md](docs/CHANGELOG-cleanup.md): December 2026 cleanup log

## Planned, not implemented

Earlier versions of these docs described the retrieval steps below as built. **They are not in the code.**

- HyDE (embedding a generated hypothetical trail description instead of the raw query)
- BM25 keyword search fused with FAISS results (`rank-bm25` is listed in `requirements-deploy.txt` but never imported)
- Cross-encoder reranking of the fused results (`sentence-transformers` is listed in `requirements-deploy.txt` but never imported)

## Mobile app (experimental, not maintained)

`mobile/trailblaze-mobile/` is an Expo / React Native app. It is **experimental and not maintained**, and it was not built or tested during the December 2026 cleanup.

## Course context

Developed for the Big Data Analytics course (Spring 2026), with a focus on real-time data integration, an async backend, weather-aware safety advice and cloud deployment.
