# TrailBlaze AI

An AI trail assistant for Colorado. Browse 5,714 trails on an interactive map, open any trail for its route, weather and conditions, or ask questions in plain English ("easy hikes near Boulder with views", "trails near Leadville") and get answers grounded in real trail data.

**Live demo:** https://trailblaze-ai-theta.vercel.app

![TrailBlaze AI on desktop: a trail open on its Route tab, with the route drawn on the topo map, the elevation profile and a GPX download](docs/assets/screenshot-desktop.jpg)

<img src="docs/assets/screenshot-mobile.jpg" alt="TrailBlaze AI on a phone: the Explore sheet over the map, with search, filters and the trail list" width="280">

> The backend scales to zero when idle, so the first request after a quiet period takes a few extra seconds while it wakes up.

## Features

- **One map, four tabs.** The map is always on screen. **Explore** (search, difficulty and length filters, sort, a virtualized list of 5,700 trails), **Saved** (compare 2 or 3 trails), **Ask AI** and **Me** share one panel on the left (desktop) or a bottom sheet (phone). A layer bar switches **Map**, **Topo** (default) and **Satellite** and toggles **Trails**, **Routes** (Waymarked Trails) and **Crowds**.
- **Ask in plain English.** A LangGraph pipeline routes each question, retrieves matching trails from a FAISS index, adds live weather, and writes an answer with GPT-4o-mini. Place-aware retrieval handles "near <town>" questions by distance. Every answer lists the trails it drew on as chips, and the map highlights them. English and Spanish.
- **Trail details in four tabs.** *Overview* (distance, elevation, surface, TrailBlaze Score, AI summary, weather, similar and nearby trails), *Route* (route on the map, elevation profile, **GPX download**), *Conditions* (condition reports, best day, expected crowds, best months, daylight, NPS park alerts, recent wildlife sightings) and *Reviews*.
- **Planning tools:** drive-time filter (the list and the map both narrow), "Surprise me", saved trails, side-by-side comparison and an AI itinerary builder.
- **Honest states.** Loading skeletons, "Can't reach TrailBlaze" with Retry when the backend is down, an "assistant unavailable" notice (never a made-up answer) when the AI is down, and a clear "not found" for a bad link.
- **Dark mode** (System, Light or Dark, in Me), keyboard access to the map, skip links, and 0 critical or serious axe violations on every screen at phone and desktop sizes.
- **Report a problem** from Me or any trail: a short message goes to the owner, with no account and no tracking.
- **Accounts (Google sign-in only).** Browsing, search, trail details, saving trails (kept in your browser) and Report a problem need no account. Writing reviews, condition reports, Ask AI and the itinerary builder need you to sign in. Sign-in uses Firebase Auth; the backend verifies the ID token on every protected request.
- **AI access.** Ask AI and the itinerary builder also need AI access: request it in the app, and the admin approves it. Each approved user has a daily question quota (`USER_AI_DAILY_QUOTA`, default 30) on top of the per-IP limits and the global daily cap. Answers have thumbs up and down.
- **Reliability reviews.** A review has a rating, condition tags and "was the listing accurate" checks (length, difficulty, conditions). Reviews show "Verified hiker", never a name. Sample and pre-account reviews are hidden unless `SHOW_SAMPLE_REVIEWS=true`.
- **Admin dashboard** at `/admin` for the owner (allowlist by verified Google email in `ADMIN_EMAILS`): overview, access requests, users, questions, reviews, client errors, feedback, top trails and a JSON backup export.
- **Privacy.** A `/privacy` page explains what is stored, and **Delete my account** in Me removes your account data.
- **Stable trail links.** Every trail has a permanent `trail_id` (for example `cotrex:28996873`, `usfs:946`), and older links keep working through aliases.

## Architecture

```mermaid
flowchart LR
    U[Browser] -->|Next.js app on Vercel| F[Frontend<br/>Next.js 15 · React 19 · Leaflet]
    U -->|Google sign-in popup| FB[Firebase Auth]
    F -->|/api/* proxy, Bearer ID token| B[FastAPI backend<br/>Google Cloud Run]
    B -->|verifies ID tokens with Google public certs| FB
    B --> M[(MongoDB Atlas<br/>trails, routes, reviews, users)]
    B --> G[LangGraph pipeline]
    G --> R[Router] --> V[FAISS retrieval<br/>5,714 vectors] --> W[Weather agent] --> S[Answer synthesis<br/>GPT-4o-mini]
    B --> X[Live data<br/>Open-Meteo · iNaturalist · NPS · OpenRouteService]
```

1. **Data pipeline** (`data_engineering/`): loaders for COTREX, USFS, OpenStreetMap and NPS normalize and deduplicate trails, assign stable IDs, store route geometry and load MongoDB. `ai/rag/rebuild_index.py` embeds each trail with OpenAI `text-embedding-3-small` (1,536 dimensions) into a FAISS index shipped in the Docker image.
2. **AI pipeline** (`ai/`): a four-node LangGraph graph (router → retrieval → weather → synthesis), run at temperature 0 and loaded lazily so the API starts fast.
3. **Backend** (`backend/`): async FastAPI with Motor, gzip responses, Firebase ID token verification, a per-user AI quota, per-IP and daily rate limits on AI routes, an admin API, and a `/health` check that reports the database and index state.
4. **Frontend** (`frontend/nextjs-app/`): Next.js with Tailwind CSS (design tokens, light and dark), zustand and Leaflet. It warms up the AI backend in the background when the page loads.

More detail, including the API reference: [docs/architecture.md](docs/architecture.md). The original design diagrams are in [docs/assets/diagrams/](docs/assets/diagrams/).

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS 4, zustand, Leaflet + markercluster; Playwright and axe-core for tests |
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
# end to end: backend on :8000 and the e2e build served on :3000
npm run build:e2e && npm run start
npm run e2e
```

There are 329 Python tests: 324 run offline and 5 are marked `live` (4 call OpenAI or the COTREX API, 1 checks the offline network guard). The Playwright suite has 440 tests (220 per viewport at desktop and phone sizes; 330 of them are tagged `@ci`), including an axe accessibility sweep, signed-in and admin flows (through a test-only sign-in hook that exists only in `npm run build:e2e` builds, never in normal or Vercel builds), honest-state and dark-mode checks, and a 200-trail crawl (`npm run e2e:crawl`). Backend tests use a separate local test database (`trailblaze_test`), which is seeded automatically, so they never touch your development data. CI runs three jobs on every push and pull request: `python` (offline tests), `frontend` (lint, a guard against arbitrary z-index and font-size values, and the production build) and `e2e` (the `@ci` Playwright subset in Chrome against a seeded database). See [docs/setup.md](docs/setup.md#end-to-end-tests).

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
| Map tiles: OpenStreetMap, [OpenTopoMap](https://opentopomap.org/), Esri World Imagery, [Waymarked Trails](https://hiking.waymarkedtrails.org/) | Base maps and overlay | Attribution shown on the map |
| [Unsplash](https://unsplash.com/) | Trail photos (when the cache is filled) | Unsplash License |

Seeded sample reviews in the dataset are synthetic, generated from trail attributes. They are not real user reviews and are hidden by default; reviews shown in the app are written by signed-in users.

## Documentation

- [docs/setup.md](docs/setup.md): install, configure, run and test
- [docs/architecture.md](docs/architecture.md): system design, AI pipeline, API reference
- [docs/data-pipeline.md](docs/data-pipeline.md): ingestion, trail IDs, deduplication, index build
- [docs/deployment.md](docs/deployment.md): Cloud Run, Atlas and Vercel
- [CONTRIBUTING.md](CONTRIBUTING.md): how to contribute

## License

[MIT](LICENSE). Data from the sources above keeps its original license.
