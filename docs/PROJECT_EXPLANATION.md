# TrailBlaze AI — Project Explanation

---

## Section A — How the Project Works

TrailBlaze AI is an AI-powered trail guidance platform for Colorado. It solves a simple problem: existing apps like AllTrails show static trail info, but they can't tell you if a trail is currently icy, how crowded it'll be this weekend, or what wildlife was spotted nearby last week. TrailBlaze answers all of that through a conversational AI assistant paired with an interactive map.

**Data Collection:** Trail data was gathered from the COTREX Colorado state API (GPS routes, distances, elevation), the National Park Service API (alerts), and public hiking communities (reviews). Over 5,600 trails were collected, cleaned, and stored in MongoDB Atlas. Each trail description was also converted into a numerical vector using OpenAI's embedding model and indexed in FAISS for fast AI search.

**The Map:** When the app loads, all 5,600+ trails appear as pins on an interactive Colorado map. Nearby pins cluster together at low zoom levels. The left sidebar shows trail cards with photos, ratings, and stats. Users can filter by difficulty, search by name, or click region chips like "Boulder" or "Aspen" to zoom and filter instantly.

**Clicking a Trail:** Clicking any trail pin opens a detail panel that pulls live data from multiple sources simultaneously — current weather from Open-Meteo, the GPS route drawn on the map, elevation chart, AI-written trail description, crowd forecast, seasonal heatmap, nearby wildlife from iNaturalist, user reviews, condition reports, and sunrise/sunset times. Everything loads in parallel.

**AI Chat:** When a user types a question like "easy hike near Denver this weekend," a four-step AI pipeline runs: (1) a Router classifies the intent, (2) a Vector Agent searches FAISS for the top 3 matching trails, (3) a Weather Agent fetches live conditions for those trail locations, and (4) a Synthesizer uses GPT-4o-mini to write a grounded, safety-aware answer. The referenced trails are then highlighted on the map.

**Reviews & Conditions:** Users submit star ratings and written reviews stored in MongoDB. They can also report quick condition updates — Clear, Muddy, Snow, Icy, Downed Tree, Washed Out — which appear in a live feed in the sidebar. These condition reports feed into the weather-adjusted difficulty calculation shown on each trail.

**Surprise Me & Drive-Time Filter:** "Surprise Me" picks a random trail, generates an AI tagline for it, and opens its detail panel automatically. The drive-time filter takes a user's address, geocodes it via OpenStreetMap's Nominatim, computes a reachable-area polygon via the OpenRouteService API, and filters the trail list to only show trails inside that drive zone.

**Deployment:** The FastAPI backend and FAISS index are packaged in a Docker container deployed on AWS ECS Fargate (auto-scaling, no server management). The Next.js frontend is deployed on Vercel. GitHub Actions automates the full build-and-deploy pipeline on every code push.

---

## Section B — Tech Stack and How Each Tool Is Used

**Next.js 15** — Frontend framework. Runs the entire web app with client-side rendering so the map, sidebar, and chat update without page reloads.

**React 19** — UI library. Every panel, card, and button is a React component. The main page manages ~25 state variables (selected trail, filters, favorites, etc.) passed down as props.

**TailwindCSS 4** — Styling. All UI elements are styled with Tailwind utility classes — difficulty badges, dark mode, responsive layout, hover effects.

**Leaflet + markercluster** — Maps. Renders the interactive map, trail pins, polylines, isochrone polygons, and cluster bubbles. Chosen over Google Maps because it is free and open-source with no per-load cost.

**FastAPI** — Backend API. Serves all 25+ endpoints (trails, chat, weather, reviews, conditions, geometry, etc.) using async Python so parallel requests don't block each other.

**Python 3.11** — Backend language. Runs FastAPI, the LangGraph pipeline, FAISS retrieval, and all data engineering scripts.

**Motor** — Async MongoDB driver. Allows all 13 trail-detail API calls to run concurrently without blocking each other. Using the standard sync driver would serialize them and slow the panel significantly.

**Pydantic** — Data validation. Validates every API request and response shape at runtime — enforces rating ranges, required fields, and enum values before any database code runs.

**Uvicorn** — ASGI web server. Runs the FastAPI app in production inside the Docker container with multiple worker processes.

**MongoDB Atlas** — Cloud database. Stores trail documents, reviews, condition reports, and session history as flexible JSON. Chosen over PostgreSQL because trail data from different sources has different shapes and MongoDB handles that natively with geospatial indexing built in.

**FAISS** — Vector search. Holds 1536-dimensional embeddings for all 5,661 trails in RAM. Answers similarity queries in under 10ms with no network cost. Chosen over Pinecone because the dataset fits in memory and FAISS is free.

**LangGraph** — AI pipeline orchestration. Defines the Router → Vector → Weather → Synthesizer pipeline as a state machine graph. Each agent reads and writes a shared typed state dictionary. Chosen over a simple if-else function because state management, routing logic, and agent separation are all explicit and extensible.

**OpenAI API (GPT-4o-mini + text-embedding-3-small)** — LLM and embeddings. GPT-4o-mini handles query classification, answer synthesis, and trail narratives. text-embedding-3-small was used to build the FAISS index. GPT-4o-mini chosen over GPT-4o for 10x lower cost with sufficient accuracy.

**sentence-transformers** — Local embedding fallback. Provides open-source embedding models as an alternative to OpenAI embeddings when the API is unavailable.

**rank-bm25** — Keyword search. BM25 is the keyword-ranking component of a hybrid search design that complements FAISS's semantic search for exact trail name queries.

**Open-Meteo API** — Weather data. Provides live temperature, wind, UV, snowfall, and 4-day forecast for any GPS coordinate. Free with no API key — critical for Colorado snow data.

**iNaturalist API** — Wildlife data. Returns research-grade species observations within 3km of a trail in the past 30 days. Free, no key required.

**Nominatim / OpenStreetMap** — Geocoding. Converts user-entered addresses into GPS coordinates for the drive-time filter. Free, no key required.

**NPS API** — Park alerts. Returns live ranger safety alerts for national park trails. Requires a free NPS developer key.

**Docker** — Containerization. Packages the backend and FAISS index into a portable image that runs identically in dev and production.

**AWS ECR** — Container registry. Stores Docker images built by GitHub Actions, pulled by ECS Fargate on deployment.

**AWS ECS Fargate** — Serverless container hosting. Runs the backend container with automatic health checks, restarts, and scaling. No servers to manage.

**Vercel** — Frontend hosting. Deploys the Next.js app automatically on every git push with global CDN and automatic HTTPS.

**GitHub Actions** — CI/CD. Automates Docker build → ECR push → Fargate deploy for the backend, and triggers Vercel deployment for the frontend on every push to main.

**DistilBERT** — Cross-encoder reranker. After FAISS returns candidate trails, DistilBERT scores each candidate against the query jointly to produce a more accurate final ranking. 60% the size of BERT with 97% of the accuracy.

**HyDE (Hypothetical Document Embeddings)** — Retrieval technique. Instead of embedding the raw user query, the system generates a hypothetical trail description that would answer the query, then embeds that. This closes the vocabulary gap between short user queries and long trail documents.

---

## Section C — How TrailBlaze Is Different from AllTrails

- **AI Search** — AllTrails uses keyword filters. TrailBlaze understands natural language, searches 5,661 trail embeddings, adds live weather, and returns a safety-aware answer in plain English.
- **Wildlife Alerts** — AllTrails buries wildlife mentions in reviews. TrailBlaze pulls verified iNaturalist observations within 3km of the trail from the past 30 days, with photos and dates.
- **Dynamic Difficulty** — AllTrails difficulty never changes. TrailBlaze recalculates it live — snow >2in, wind >30mph, or temp <20°F bumps the rating with a warning badge.
- **Government Data** — AllTrails uses crowdsourced GPS routes. TrailBlaze uses COTREX (official Colorado state database) for trail geometry and the NPS API for live ranger alerts.
- **TrailBlaze Score** — AllTrails ranks by star average, rewarding popularity. TrailBlaze scores by distance, elevation, surface, weather safety, and adjusted reviews — so quality trails beat popular-but-mediocre ones.
- **Condition Reporting** — AllTrails conditions are free-text in reviews. TrailBlaze has 6 structured condition types (Clear, Muddy, Snow, Icy, etc.), timestamped and shown in a live feed wired into the AI pipeline.

---

## Section E — External APIs Used

- **Open-Meteo** — Free weather API. Used to fetch live temperature, wind, snowfall, and 4-day forecast for every trail's GPS coordinates. Called on trail detail load and inside the AI Weather Agent.
- **iNaturalist** — Free citizen science API. Used to show wildlife observed within 3km of a trail in the past 30 days. Called directly from the browser, no API key needed.
- **COTREX ArcGIS** — Colorado state government API. Used during data ingestion to fetch official GPS trail polylines and trailhead coordinates for 5,600+ trails.
- **OpenAI API** — Paid. Used for GPT-4o-mini (intent classification, answer synthesis, trail narratives) and text-embedding-3-small (building the FAISS vector index).
- **NPS API** — Free with key. Used to fetch live ranger safety alerts for national park trails (e.g. Rocky Mountain NP). Displayed in the trail detail panel.
- **Nominatim / OpenStreetMap** — Free geocoding. Used to convert a user's typed address into GPS coordinates for the drive-time filter.
- **OpenRouteService** — Used to compute drive-time isochrone polygons (reachable area within X minutes). Falls back to radius approximation if no key is configured.
- **Lorem Picsum** — Free photo API. Used to generate deterministic trail photos based on a hash of the trail name. No API key required.

---

## Section D — Technical Design Decisions

**Q1. Why RAG instead of sending all trail data to GPT?**
5,661 trails with all their fields would require hundreds of thousands of tokens per request — far beyond GPT-4o-mini's 128K context window and prohibitively expensive. RAG retrieves only the 3 most relevant trails before building the prompt, keeping costs minimal and preventing the LLM from hallucinating trails that aren't in the database.

**Q2. Why add HyDE on top of standard RAG?**
User queries ("easy hike near Denver") and trail documents ("South Boulder Creek Trail: 4.1 miles, 380 ft gain...") are written in very different styles. HyDE generates a hypothetical trail description first, then embeds that — because it is stylistically closer to the real trail documents and retrieves better matches than the raw query would.

**Q3. Why hybrid search (BM25 + FAISS) instead of just FAISS?**
FAISS understands meaning but can miss exact names. If a user types "Royal Arch trail," FAISS might return semantically similar trails but miss the exact one by name. BM25 scores by exact keyword frequency and catches those cases. Together they cover both vague conceptual queries and specific trail name lookups.

**Q4. Why add a cross-encoder reranker as a third stage?**
FAISS and BM25 score the query and document separately, which is fast but approximate. A cross-encoder reads them together in one pass, modeling the exact relationship between that query and that document. It is too slow for all trails but very accurate over the small candidate set from the first two stages, and it often re-orders results significantly.

**Q5. Why LangGraph instead of a simple if-else routing function?**
A flat if-else function cannot cleanly pass state between agents. Chat history, retrieved documents, weather context, filters, language, and the final answer all need to flow through each step. LangGraph makes each agent a pure function on a typed shared state, with routing expressed as graph edges. Adding a new agent means one new node and one new edge — not editing a tangled conditional block.

**Q6. Why MongoDB Atlas instead of PostgreSQL?**
Trail records from different sources have different fields — COTREX trails have geometry references, NPS trails have park codes, others have neither. A relational database would need nullable columns or join tables. MongoDB stores each trail as a self-contained JSON document with exactly the fields it has. It also has native geospatial indexing for the nearby-trails radius query.

**Q7. Why FAISS instead of Pinecone or Weaviate?**
5,661 vectors at 1536 dimensions fit in under 50MB of RAM. FAISS runs in-process with no network round-trip, answering queries in under 10ms at zero marginal cost. Pinecone adds network latency, per-query pricing, and an external dependency. For this dataset size, in-memory FAISS is faster, free, and simpler.

**Q8. Why Docker and ECS Fargate instead of a plain EC2 instance?**
A plain EC2 instance requires manual Python setup, process management, and manual restart on crash. Fargate handles health checks, restarts, rolling deployments, and scaling automatically with no servers to manage. Pay-per-second pricing is also more economical than running an EC2 instance continuously for a project with variable traffic.

**Q9. Why ingest from multiple government APIs instead of just OpenStreetMap?**
OpenStreetMap has incomplete Colorado trail coverage — many backcountry trails are missing and land manager attribution is often absent. COTREX is the authoritative state database with official geometry OSM doesn't have. NPS provides live safety alerts no map database contains. Each source adds a different layer: geometry, safety, and ecology.

**Q10. Why a custom TrailBlaze Score instead of star ratings?**
Star ratings reward popularity — a mediocre trail near Denver with 10,000 reviews outranks a spectacular backcountry trail with 5. TrailBlaze Score weights objective characteristics (distance, elevation, surface, dog-friendliness) alongside live weather safety and review rating adjusted for volume, so quality trails surface regardless of how well-known they are.

**Q11. Why Motor instead of the standard pymongo driver?**
The standard pymongo driver is synchronous — it blocks the entire FastAPI async event loop while waiting for MongoDB. With 13 simultaneous API calls when a trail panel opens, that would serialize everything. Motor is the official async MongoDB driver; it yields control back to the event loop during each query so all 13 requests run concurrently.

**Q12. Why a 3-layer deduplication system for trail data?**
The same trail appears across sources under different names — "Bear Peak Trail," "Bear Peak Loop," "Bear Peak — South Mesa." Without deduplication these become three database records with split reviews and diluted vector embeddings. The three layers — exact name match, fuzzy string similarity above 90%, and geographic proximity within 0.5 miles — catch duplicates at every level and merge them into one canonical record.

---

*Source: /Users/genjishimada49/Documents/SPRING 2026/BDA/TrailBlaze-AI*
