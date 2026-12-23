# TrailBlaze AI

An AI trail assistant for Colorado. Browse 5,714 trails on an interactive map, open any trail for its route, weather and conditions, or ask questions in plain English ("easy hikes near Boulder with views", "trails near Leadville") and get answers grounded in real trail data.

**Live demo:** https://trailblaze-ai-theta.vercel.app

![TrailBlaze AI: map of Colorado trails with the trail list](docs/assets/screenshot-desktop.jpg)

> The backend scales to zero when idle, so the first request after a quiet period takes a few extra seconds while it wakes up.

## Features

- **Ask in plain English.** A LangGraph pipeline routes each question, retrieves matching trails from a FAISS index, adds live weather, and writes an answer with GPT-4o-mini. Place-aware retrieval handles "near <town>" questions by distance. Every answer lists the trails it drew on, and the map highlights them.
- **Map of 5,714 trails** from four public sources, with marker clustering, street, topo, satellite and USGS base maps, and a hiking-routes overlay.
- **Trail details:** route on the map with an elevation profile and GPX download, current weather and forecast, sunrise and sunset, recent wildlife sightings, NPS park alerts, a short AI summary, reviews and trail-condition reports.
- **Planning tools:** drive-time filter, "Surprise me", saved trails, side-by-side comparison and an AI itinerary builder.
- **Stable trail links.** Every trail has a permanent `trail_id` (for example `cotrex:28996873`, `usfs:946`), and older links keep working through aliases.

## Architecture

```mermaid
flowchart LR
    U[Browser] -->|Next.js app on Vercel| F[Frontend<br/>Next.js 15 · React 19 · Leaflet]
    F -->|/api/* proxy| B[FastAPI backend<br/>Google Cloud Run]
    B --> M[(MongoDB Atlas<br/>trails, routes, reviews)]
    B --> G[LangGraph pipeline]
    G --> R[Router] --> V[FAISS retrieval<br/>5,714 vectors] --> W[Weather agent] --> S[Answer synthesis<br/>GPT-4o-mini]
    B --> X[Live data<br/>Open-Meteo · iNaturalist · NPS · OpenRouteService]
```

1. **Data pipeline** (`data_engineering/`): loaders for COTREX, USFS, OpenStreetMap and NPS normalize and deduplicate trails, assign stable IDs, store route geometry and load MongoDB. `ai/rag/rebuild_index.py` embeds each trail with OpenAI `text-embedding-3-small` (1,536 dimensions) into a FAISS index shipped in the Docker image.
2. **AI pipeline** (`ai/`): a four-node LangGraph graph (router → retrieval → weather → synthesis), run at temperature 0 and loaded lazily so the API starts fast.
3. **Backend** (`backend/`): async FastAPI with Motor, gzip responses, per-IP and daily rate limits on AI routes, and a `/health` check that reports the database and index state.
4. **Frontend** (`frontend/nextjs-app/`): Next.js with Tailwind CSS and Leaflet. It warms up the AI backend in the background when the page loads.

More detail, including the API reference: [docs/architecture.md](docs/architecture.md). The original design diagrams are in [docs/assets/diagrams/](docs/assets/diagrams/).

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS 4, Leaflet + markercluster |
| Backend | Python 3.11, FastAPI, Uvicorn, Pydantic, Motor (async MongoDB) |
| AI | LangGraph, LangChain, FAISS, OpenAI GPT-4o-mini and text-embedding-3-small |
| Data | MongoDB (Atlas in production, Docker locally) |
| Infrastructure | Docker, Google Cloud Run, Artifact Registry, Secret Manager, Vercel, GitHub Actions |

## Quick start

Requirements: Python 3.11, Node.js 22 (the version CI uses), Docker, and an OpenAI API key.

```bash
git clone https://github.com/karthik-al1uri/TrailBlaze-AI.git
cd TrailBlaze-AI

# 1. Configuration: create .env in the repo root (variables listed in docs/setup.md)
# 2. Local MongoDB
docker compose up -d --wait

# 3. Python and Node dependencies
python3.11 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
(cd frontend/nextjs-app && npm ci)

# 4. Run: backend on :8000, frontend on http://localhost:3000
bash scripts/start.sh
```

[docs/setup.md](docs/setup.md) covers environment variables, loading trail data, and troubleshooting.

## Tests

```bash
docker compose up -d --wait
pytest ai/tests backend/tests data_engineering/tests -m "not live"
cd frontend/nextjs-app && npm run lint && npm run build
```

There are 224 Python tests: 219 run offline, and 5 are marked `live` (4 call OpenAI or the COTREX API, 1 checks the offline network guard). Backend tests use a separate local test database (`trailblaze_test`), which is seeded automatically, so they never touch your development data. CI runs the offline tests, lint and the production build on every push and pull request.

## Deployment

The backend runs as a Docker image on Google Cloud Run and scales to zero. The database is MongoDB Atlas (M0), and the frontend is on Vercel. Commands, configuration and costs are in [docs/deployment.md](docs/deployment.md).

## Data sources and attribution

| Source | Used for | License / terms |
|---|---|---|
| [COTREX](https://trails.colorado.gov/), Colorado Parks and Wildlife | 1,272 trails, trailheads, route geometry | Colorado public data |
| [US Forest Service](https://data.fs.usda.gov/geodata/edw/datasets.php) National Forest System Trails | 3,242 trails and routes | US public domain |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) via Overpass | 1,040 trails and routes | © OpenStreetMap contributors, ODbL |
| [National Park Service](https://www.nps.gov/subjects/developer/) | 160 Rocky Mountain National Park trails, park alerts | US public domain |
| [Open-Meteo](https://open-meteo.com/) | Weather and elevation | CC BY 4.0 |
| [iNaturalist](https://www.inaturalist.org/) | Recent wildlife observations | Per-observation Creative Commons licenses |
| [OpenRouteService](https://openrouteservice.org/), [Nominatim](https://nominatim.org/), [sunrise-sunset.org](https://sunrise-sunset.org/api) | Drive-time areas, geocoding, daylight | Their respective terms |
| Map tiles: OpenStreetMap, [OpenTopoMap](https://opentopomap.org/), Esri World Imagery, USGS, [Waymarked Trails](https://hiking.waymarkedtrails.org/) | Base maps and overlays | Attribution shown on the map |
| [Unsplash](https://unsplash.com/) | Trail photos | Unsplash License |

Trail reviews in the dataset are synthetic sample data generated from trail attributes. They are not real user reviews.

## Documentation

- [docs/setup.md](docs/setup.md): install, configure, run and test
- [docs/architecture.md](docs/architecture.md): system design, AI pipeline, API reference
- [docs/data-pipeline.md](docs/data-pipeline.md): ingestion, trail IDs, deduplication, index build
- [docs/deployment.md](docs/deployment.md): Cloud Run, Atlas and Vercel
- [CONTRIBUTING.md](CONTRIBUTING.md): how to contribute

## License

[MIT](LICENSE). Data from the sources above keeps its original license.
