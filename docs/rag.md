# How RAG Works in TrailBlaze AI

## What is RAG?
**Retrieval-Augmented Generation (RAG)** combines a vector search engine with a large language model. Instead of relying solely on the LLM's training data, the system first **retrieves relevant facts** from a curated database, then **generates a grounded answer** using only those facts.

---

## The TrailBlaze RAG Pipeline

### 1. User sends a query
The user types a natural-language question in the chat panel — e.g. *"Find me an easy hike near Boulder with good weather this weekend."*

### 2. Router Agent classifies intent
A GPT-4o-mini call reads the query and classifies it into one of four routes:
- `trail` — trail recommendations only
- `weather` — weather/conditions only
- `both` — trail + weather combined
- `national_park` — RMNP / NPS-specific queries (auto-detected by keyword)

### 3. Vector Agent retrieves trail context (FAISS)
- The query is embedded and searched against a **FAISS index of 5,661 Colorado trails**
- Returns the top-3 most semantically similar trail documents
- Applies **location-aware filtering** — if the user mentions Boulder, Rocky Mountains, etc., results are pre-filtered to that region's trail manager
- If a source/region filter is set by the router (e.g. NPS for national park queries), only matching trails are returned

### 4. Weather Agent fetches live conditions (optional)
- If the route is `weather` or `both`, the weather agent calls the **Open-Meteo API** using the trail's actual lat/lng coordinates
- Returns current conditions + a 4-day forecast including temperature, snowfall, wind speed, and precipitation
- Adds safety alerts (e.g. ice risk, lightning, extreme cold)

### 5. Synthesizer generates the final answer
- Receives the formatted trail context + weather context
- Calls **GPT-4o-mini** with strict grounding rules:
  - Only recommend trails that appear in the retrieved context
  - Use exact distances, difficulty ratings, and elevations — never hallucinate
  - If trails don't match the user's location, admit it honestly
  - Always include a weather section when conditions are dangerous
- Supports **multi-turn conversation** — last 3 chat turns are passed as history

---

## Key Design Decisions

| Decision | Reason |
|----------|--------|
| FAISS over a database query | Semantic similarity — finds trails by meaning, not keyword match |
| Top-k = 3 | Keeps context window small and focused |
| Location-aware filtering | Prevents FAISS from returning geographically wrong trails |
| Strict synthesizer rules | Prevents hallucination — LLM is grounded to retrieved facts only |
| LangGraph state machine | Clean separation of concerns; easy to add new agents |
| Open-Meteo (free) | No API key required; real-time forecasts with hourly precision |

---

## What TrailBlaze RAG is NOT
- ❌ **Not HyDE** — there is no intermediate "hypothetical answer generation" step before searching
- ❌ **Not a chatbot** — it does not make up trail names or invent conditions
- ❌ **Not keyword search** — FAISS uses cosine similarity on dense embeddings, not exact string matching
