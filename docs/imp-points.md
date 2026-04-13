TrailBlaze AI is an AI-powered trail guidance platform for Colorado. It solves a simple problem: existing apps like AllTrails show static trail info, but they can't tell you if a trail is currently icy, how crowded it'll be this weekend, or what wildlife was spotted nearby last week. TrailBlaze answers all of that through a conversational AI assistant paired with an interactive map.


Workflow :



**Data Collection:** Trail data was gathered from the COTREX Colorado state API (GPS routes, distances, elevation), the National Park Service API (alerts), and public hiking communities (reviews). Over 5,600 trails were collected, cleaned, and stored in MongoDB Atlas. Each trail description was also converted into a numerical vector using OpenAI's embedding model and indexed in FAISS for fast AI search.

**The Map:** When the app loads, all 5,600+ trails appear as pins on an interactive Colorado map. Nearby pins cluster together at low zoom levels. The left sidebar shows trail cards with photos, ratings, and stats. Users can filter by difficulty, search by name, or click region chips like "Boulder" or "Aspen" to zoom and filter instantly.

**Clicking a Trail:** Clicking any trail pin opens a detail panel that pulls live data from multiple sources simultaneously — current weather from Open-Meteo, the GPS route drawn on the map, elevation chart, AI-written trail description, crowd forecast, seasonal heatmap, nearby wildlife from iNaturalist, user reviews, condition reports, and sunrise/sunset times. Everything loads in parallel.

**AI Chat:** When a user types a question like "easy hike near Denver this weekend," a four-step AI pipeline runs: (1) a Router classifies the intent, (2) a Vector Agent searches FAISS for the top 3 matching trails, (3) a Weather Agent fetches live conditions for those trail locations, and (4) a Synthesizer uses GPT-4o-mini to write a grounded, safety-aware answer. The referenced trails are then highlighted on the map.

**Reviews & Conditions:** Users submit star ratings and written reviews stored in MongoDB. They can also report quick condition updates — Clear, Muddy, Snow, Icy, Downed Tree, Washed Out — which appear in a live feed in the sidebar. These condition reports feed into the weather-adjusted difficulty calculation shown on each trail.

**Surprise Me & Drive-Time Filter:** "Surprise Me" picks a random trail, generates an AI tagline for it, and opens its detail panel automatically. The drive-time filter takes a user's address, geocodes it via OpenStreetMap's Nominatim, computes a reachable-area polygon via the OpenRouteService API, and filters the trail list to only show trails inside that drive zone.

**Deployment:** The FastAPI backend and FAISS index are packaged in a Docker container deployed on AWS ECS Fargate (auto-scaling, no server management). The Next.js frontend is deployed on Vercel. GitHub Actions automates the full build-and-deploy pipeline on every code push.






Important Technologies To Remember:




**MongoDB Atlas** — Cloud database. Stores trail documents, reviews, condition reports, and session history as flexible JSON. Chosen over PostgreSQL because trail data from different sources has different shapes and MongoDB handles that natively with geospatial indexing built in.

**FAISS** — Vector search. Holds 1536-dimensional embeddings for all 5,661 trails in RAM. Answers similarity queries in under 10ms with no network cost. Chosen over Pinecone because the dataset fits in memory and FAISS is free.


**LangGraph** — AI pipeline orchestration. Defines the Router → Vector → Weather → Synthesizer pipeline as a state machine graph. Each agent reads and writes a shared typed state dictionary. Chosen over a simple if-else function because state management, routing logic, and agent separation are all explicit and extensible.

**rank-bm25** — Keyword search. BM25 is the keyword-ranking component of a hybrid search design that complements FAISS's semantic search for exact trail name queries.

The project uses RAG with architectural support for HyDE, BM25 hybrid search, and cross-encoder reranking as advanced retrieval enhancements.









How TrailBlaze Is Different from AllTrails


1. AI Search — AllTrails uses keyword filters. TrailBlaze understands natural language, searches 5,661 trail embeddings, adds live weather, and returns a safety-aware answer in plain English.

2. Wildlife Alerts — AllTrails buries wildlife mentions in reviews. TrailBlaze pulls verified iNaturalist observations within 3km of the trail from the past 30 days, with photos and dates.

3. Dynamic Difficulty — AllTrails difficulty never changes. TrailBlaze recalculates it live — snow >2in, wind >30mph, or temp <20°F bumps the rating with a warning badge.

4. Government Data — AllTrails uses crowdsourced GPS routes. TrailBlaze uses COTREX (official Colorado state database) for trail geometry and the NPS API for live ranger alerts.

5. TrailBlaze Score — AllTrails ranks by star average, rewarding popularity. TrailBlaze scores by distance, elevation, surface, weather safety, and adjusted reviews — so quality trails beat popular-but-mediocre ones.

6. Condition Reporting — AllTrails conditions are free-text in reviews. TrailBlaze has 6 structured condition types (Clear, Muddy, Snow, Icy, etc.), timestamped and shown in a live feed wired into the AI pipeline.

