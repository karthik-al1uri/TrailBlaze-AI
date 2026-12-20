# TrailBlaze AI: Data Pipeline

How trail data gets from public sources into MongoDB and the FAISS index, and which scripts enrich it. Counts marked "measured" were taken from the files in this repository on 2026-12-19. Items marked **TODO: verify** could not be confirmed from the repository.

## Sources at a glance

The FAISS index (`ai/index/index.pkl`) holds 5,661 trail documents (measured):

| Source | Documents | Ingestion code in this repo? |
|---|---|---|
| USFS (US Forest Service) | 3,220 | No |
| COTREX (Colorado Trail Explorer, Colorado Parks and Wildlife) | 1,272 | **Yes**, `data_engineering/` |
| OSM (OpenStreetMap) | 1,009 | No |
| NPS (Rocky Mountain National Park) | 160 | No |

The USFS, NPS and OSM records reached MongoDB through connectors that are not in this repository (TODO: verify where that code lives). Earlier docs described them as:
- NPS: Rocky Mountain National Park trails from an NPS ArcGIS REST service (file name given as `nps_rmnp_connector.py`).
- USFS: Forest Service EDW API, POST requests with a Colorado bounding box, page size 500 (`usfs_connector.py`).
- OSM: Overpass API with a mirror fallback and three-layer deduplication: exact name, fuzzy match above 90%, and within 0.5 miles (`osm_overpass_connector.py`).

## COTREX pipeline (in this repo)

### Connector: `data_engineering/connectors/cotrex_api.py`

- Endpoint: `https://services3.arcgis.com/0jWpHMuhmHsukKE3/arcgis/rest/services/CPW_Trails_08222024/FeatureServer`
- Layers: 0 trailheads, 1 designated trails, 2 all trails. `fetch_all_trails()` reads layer 2; `fetch_all_trailheads()` reads layer 0.
- Paginated queries of 2,000 records, up to 3 retries per request.
- `data_engineering/tests/test_cotrex_api.py` calls this live API (3 tests).

### Normalizer: `data_engineering/cleaning_chunking/normalizer.py`

- Trims strings and turns blanks into empty values.
- Converts COTREX yes/no fields to `True`/`False`/`None`.
- Converts metres to feet.
- Estimates difficulty from elevation gain and length: `easy` (≤ 500 ft and ≤ 3 mi), `moderate` (≤ 1,500 ft and ≤ 7 mi), `hard` (more than 1,500 ft or more than 7 mi), `unknown` if either value is missing.

### Deduplication: `deduplicate_trails()` in `data_engineering/pipeline/full_pipeline.py`

Groups records by trail name (trimmed, case-insensitive). Segments with the same name are merged: lengths are summed, the minimum and maximum elevations are combined, elevation gain is recalculated, and non-empty values are preferred for other fields (`True` wins for boolean fields). Records without a name are dropped. Tests: `data_engineering/tests/test_dedup.py`.

This is name-based only. It is not the three-layer deduplication described for the OSM connector.

### Synthetic reviews: `data_engineering/scrapers/review_generator.py`

There is **no web scraping** in this repository. Review sites such as AllTrails block automated scraping, so this module generates template-based reviews from each trail's attributes (difficulty, surface, length and so on), as a placeholder until real review data is available. The full pipeline adds 3 reviews per trail with a fixed random seed (42).

### Chunker: `data_engineering/cleaning_chunking/chunker.py`

`trail_to_text()` writes one descriptive paragraph per trail (name, type, difficulty, length, elevation range and gain, allowed activities, surface, manager, reviews); `create_chunk()` wraps it with metadata. One chunk per trail.

### Pipeline scripts

**`python -m data_engineering.pipeline.fetch_cotrex [--max-records N]`**: fetch → normalize → chunk, then write `cotrex_trails.json`, `cotrex_trailheads.json` and `cotrex_chunks.json`.

**`python -m data_engineering.pipeline.full_pipeline [--max-records N] [--mongo]`**: eight steps:
1. Count records.
2. Fetch trails and trailheads.
3. Normalize.
4. Deduplicate.
5. Add synthetic reviews.
6. Chunk for embedding.
7. Write `trails_enriched.json`, `trailheads.json` and `chunks_enriched.json`.
8. With `--mongo`, load into MongoDB.

### Output files: `data_engineering/datasets/` (measured)

| File | Records | Produced by |
|---|---|---|
| `cotrex_trails.json` | 1,500 | `fetch_cotrex.py` |
| `cotrex_trailheads.json` | 1,500 | `fetch_cotrex.py` |
| `cotrex_chunks.json` | 1,500 | `fetch_cotrex.py` |
| `trails_enriched.json` | 1,272 (all `source: cotrex`) | `full_pipeline.py` |
| `chunks_enriched.json` | 1,272 | `full_pipeline.py` |
| `trailheads.json` | 2,000 | `full_pipeline.py` |

The 1,272 trails in `trails_enriched.json` match the 1,272 COTREX documents in the FAISS index.

### MongoDB load: `data_engineering/connectors/mongo_loader.py`

Upserts trails into the `trails` collection keyed on `cotrex_fid` (re-runs update instead of duplicating), and loads trailheads. Reads `MONGO_URI` from the environment or the root `.env`.

## Enrichment scripts

All read the root `.env` (variables already set in the environment win) and write to MongoDB.

| Script | What it does |
|---|---|
| `backend/scripts/cache_trail_centroids.py` | Queries COTREX in pages of 2,000, computes each segment's centroid, averages centroids per trail name, and upserts `trail_centroids`. The map (`/api/trails/featured`) and nearby search use these coordinates. |
| `backend/scripts/cache_trail_photos.py` | Fetches Unsplash photos (3 per trail), rejects urban results (city, downtown, skyline and similar keywords), waits 60 s when rate-limited, and stores them in `trail_photos`. `--dry-run` previews without writing. Needs `UNSPLASH_ACCESS_KEY`. |
| `backend/scripts/cache_wildlife_alerts.py` | For each centroid, asks iNaturalist for research-grade observations of black bear, mountain lion and moose in the last 14 days with `radius=1` (the code comment says 1 mile; iNaturalist documents `radius` in km, TODO: verify), then sets `wildlife_alert`, `wildlife_alert_species` and `wildlife_alert_updated_at` on `trails`. `--max-trails N` limits the run. Earlier docs suggested running it every 6 hours (no scheduler is set up in this repo). |
| `backend/scripts/seed_reviews.py` | Inserts sample reviews for a fixed list of popular Colorado trails into `reviews`. |
| `backend/scripts/seed_conditions.py` | Inserts recent sample condition reports into `conditions`. |
| `data_engineering/pipeline/sentiment_analyzer.py` | Runs the Hugging Face `distilbert-base-uncased-finetuned-sst-2-english` sentiment model over each trail's reviews and counts keyword themes (stunning views, crowded parking, wildlife sightings, steep in places, trail conditions, great for dogs). Writes `sentiment_summary` = `{positive_pct, themes, last_analyzed, review_count_analyzed}` to the trail. `--limit` restricts the run. Needs `transformers`, which is not in any requirements file. |

## FAISS index build: `ai/rag/rebuild_index.py`

1. Reads all documents from `trails` (optionally one source with `--source`), skipping those with no name.
2. Builds an embedding string per trail and a LangChain `Document` with metadata: `name, source, manager, region, location, nearby_city, difficulty, distance_miles, elevation_gain_ft, dogs, bike, hiking, cotrex_fid, lat, lng`.
3. Embeds with `text-embedding-3-small` in batches of 100.
4. Saves `index.faiss` and `index.pkl` to `ai/index/` (with `--source`, merges into the existing index), then prints a per-source breakdown.

Index facts (measured from the committed files):
- 5,661 vectors, 1,536 dimensions; `index.faiss` is 34 MB and `index.pkl` 2 MB.
- **`lat`, `lng` and `nearby_city` are empty for all 5,661 documents.** `rebuild_index.py` copies `lat`/`lng` only if the trail document has top-level `lat` and `lng` fields, and the trails it read had none. Because of this the chat weather agent cannot use trail coordinates (see [architecture.md](architecture.md#ai-pipeline-rag)).
- All 1,272 COTREX documents have an empty `region`; 678 OSM documents (and 7 USFS) have the fallback region "Colorado".

`ai/vector_store/faiss_store.py` and `ai/vector_store/sample_trails.py` build a small demo index from sample trails for `ai/run_demo.py` and the tests; the app does not use them.

## Database facts not checked

The production database was not reachable during the December 2026 cleanup. Earlier docs reported (TODO: verify): 5,661 documents in `trails`, 4,977 in `trail_photos`, about 4 MB used on an Atlas M0 cluster (512 MB limit), and 92 trails without coordinates (so not shown on the map). The 19,103 `trail_centroids` figure was reproduced on 2026-12-19: `cache_trail_centroids.py` run against COTREX into the local Docker MongoDB cached exactly 19,103 centroids.

## Tests

`data_engineering/tests/` holds 5 files with 37 tests (chunker, COTREX API, dedup, normalizer, review generator). All 37 passed on 2026-12-19.
