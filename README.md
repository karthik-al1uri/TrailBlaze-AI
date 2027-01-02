# TrailBlaze AI

A search-first trail guide for Colorado: find a hike in plain words, see it on a map, check conditions and weather, and ask an assistant that answers from real trail data.

![TrailBlaze AI on desktop: a search for easy, dog-friendly trails near Boulder, with the result list on the left and the topo map on the right showing length pills and dots for the matching trails](docs/assets/screenshot-desktop.jpg)

<img src="docs/assets/screenshot-mobile.jpg" alt="TrailBlaze AI on a phone: search results as a bottom sheet over the topo map, with length pills and dots for easy trails near Boulder" width="280">

## Features

- **Search-first Explore.** One search box understands plain words such as "easy dog-friendly near Boulder", forgives typos in trail names, finds places, and suggests trails nearby.
- **Map.** Pins are colored by difficulty, and trail routes are drawn on the map, with Map, Topo and Satellite base layers.
- **Trail details.** An overview with a satellite map of the route, a score ring, a short Trail summary and photos taken near the trail (with credit and licence); the route with an elevation profile you can scrub along and a GPX download; conditions and weather; and reviews.
- **Ask AI (invite-only).** Questions are answered from the trail data, with the trails used shown alongside the answer.
- **Reliability reviews.** Hikers rate a trail and answer "Was the trail info accurate?" so listings improve over time.
- **Google sign-in.** Browsing and search are open to everyone; reviews, condition reports and AI access need an account.
- **Admin dashboard.** Approve AI access, review reports and feedback, and see how the app is used.
- **Privacy controls.** A privacy page explains what is stored, and "Delete my account" removes your data.

## How it works

- **Data pipeline.** Loaders for COTREX, the US Forest Service, OpenStreetMap and the National Park Service normalize and deduplicate trails, assign stable trail IDs, and load MongoDB, including route geometry. A data-quality batch cleans the routes, computes mapped lengths and elevation gain, flags doubtful data and caches photos in separate collections.
- **Search index.** Each trail is embedded with OpenAI `text-embedding-3-small` and stored in a FAISS index for similarity search (5,630 trails; the 84 without a believable Colorado location are left out).
- **Question pipeline.** A LangGraph graph routes each question, retrieves trails near the place mentioned, adds weather when it matters, and writes an answer with the configured chat model (`gpt-6-luna` by default, streamed as it is written).
- **API.** A FastAPI backend verifies Google sign-in tokens, applies access levels, per-user quotas and rate limits, and serves live data such as weather and park alerts.
- **App.** A Next.js frontend with a Leaflet map talks to the API.

The full design, with diagrams and an API reference, is in [docs/architecture.md](docs/architecture.md).

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS 4, Leaflet |
| Backend | Python 3.11, FastAPI, Motor (async MongoDB) |
| AI | LangGraph, FAISS, OpenAI `text-embedding-3-small`; chat model `gpt-6-luna` by default (`CHAT_PROVIDER` / `CHAT_MODEL`, see [setup](docs/setup.md)) |
| Database | MongoDB |
| Authentication | Firebase Authentication (Google sign-in) |
| Testing | pytest, Playwright, axe-core |

## Data sources and credits

| Source | Used for | License / terms |
|---|---|---|
| [COTREX](https://trails.colorado.gov/), Colorado Parks and Wildlife | Trails, trailheads, route geometry | Colorado public data |
| [US Forest Service](https://data.fs.usda.gov/geodata/edw/datasets.php) National Forest System Trails | Trails and routes | US public domain |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Trails and routes | © OpenStreetMap contributors, ODbL |
| [National Park Service](https://www.nps.gov/subjects/developer/) | Park trails and alerts | US public domain |

Weather comes from Open-Meteo, elevation gain from OpenTopoData (USGS 10 m data), and photos from Wikimedia Commons, Mapillary and the National Park Service, each shown with its credit and licence. The full list of services, map tile credits and licenses is in [docs/architecture.md](docs/architecture.md#external-services).

## Getting started

You need Python 3.11, Node.js, Docker and an OpenAI API key.

```bash
git clone https://github.com/karthik-al1uri/TrailBlaze-AI.git
cd TrailBlaze-AI
docker compose up -d --wait
python3.11 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
(cd frontend/nextjs-app && npm ci)
bash scripts/start.sh
```

Configuration, loading trail data and troubleshooting are in [docs/setup.md](docs/setup.md).

## Tests

```bash
docker compose up -d --wait
pytest ai/tests backend/tests data_engineering/tests -m "not live"   # offline
cd frontend/nextjs-app
npm run lint
npm run build
npm run build:e2e && npm run start    # serve the test build, then in another terminal:
npm run e2e                           # or: npm run e2e:ci
```

## Project structure

```
ai/                 LangGraph pipeline, retrieval, FAISS index, quality checks
backend/            FastAPI app, scripts and tests
data_engineering/   Source loaders, normalization, trail IDs, tests
frontend/           Next.js app (frontend/nextjs-app)
docs/               Architecture, setup, data pipeline, diagrams
scripts/            Local start and stop scripts
```

## License

[MIT](LICENSE). Data from the sources above keeps its original license.
