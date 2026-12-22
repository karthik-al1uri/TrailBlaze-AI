# TrailBlaze AI: Data Pipeline

How trail data gets from public sources into MongoDB and the FAISS index, and which scripts enrich it. Counts marked "measured" were taken from the files in this repository on 2026-12-19. Items marked **TODO: verify** could not be confirmed from the repository.

## Sources at a glance

The FAISS index (`ai/index/index.pkl`) holds 5,714 trail documents (measured):

| Source | Documents | Loader |
|---|---|---|
| USFS (US Forest Service) | 3,242 | `data_engineering/connectors/usfs_connector.py` |
| COTREX (Colorado Trail Explorer, Colorado Parks and Wildlife) | 1,272 | COTREX pipeline below, then `data_engineering/connectors/mongo_loader.py` |
| OSM (OpenStreetMap) | 1,040 | `data_engineering/connectors/osm_overpass_connector.py` |
| NPS (Rocky Mountain National Park) | 160 | `data_engineering/connectors/nps_rmnp_connector.py` |

The USFS, OSM and NPS loaders were added in commit `64461c5` (2026-03-29) under the old `data-engineering/` folder, deleted in `f808c0a` (2026-04-07) as "duplicate files", and restored in December 2026. See [Loaders for USFS, OSM and NPS](#loaders-for-usfs-osm-and-nps).

## Loaders for USFS, OSM and NPS

```bash
docker compose up -d --wait                                   # local MongoDB
python -m data_engineering.load_all --sources nps,usfs,osm    # all three, or any subset
python -m data_engineering.connectors.usfs_connector          # one loader on its own
```

- **Order.** `load_all` always runs NPS, then USFS, then OSM. The OSM loader deduplicates against the trails and centroids already in the database, so it must run last.
- **Local only by default.** `MONGO_URI` comes from the root `.env`. A loader refuses to write unless `MONGO_URI` is a single-host `mongodb://` URI on `localhost`/`127.0.0.1` (`data_engineering/connectors/mongo_guard.py`, the same rule as the backend tests). `--allow-remote` overrides this, for example to load Atlas on purpose. The check runs before any API call.
- **No API keys.** All three call public services.

| Loader | API | Requests | Writes |
|---|---|---|---|
| NPS | NPS ArcGIS FeatureServer for RMNP trails and trailheads (`services1.arcgis.com`) | GET, 1,000 records per page, up to 3 attempts per page, 1 s between pages | upserts `trails` (by `name` + `source: "NPS"`) and `trail_centroids` (by `name`) |
| USFS | Forest Service EDW `EDW_TrailNFSPublish_01` MapServer (`apps.fs.usda.gov`) | POST with a Colorado bounding box, 500 segments per page, 45 s timeout, 1 retry, 1 s between pages. Segments with the same name are merged | upserts `trails` (by `name` + `source: "USFS"`) and `trail_centroids` (by `name`) |
| OSM | Overpass API (`overpass-api.de`, mirror `overpass.kumi.systems`) | one POST (120 s timeout), mirror on failure | deduplicates in three layers (same `osm_id`; same name with the centroid equal after rounding to 0.01°; name similarity above 85% within 0.05° of an existing trail), then upserts `trails` and `trail_centroids` |

Notes:
- The loaders store coordinates only in `trail_centroids`; the `trails` documents get no `lat`/`lng`. `rebuild_index.py` therefore joins source-matched centroids into the index metadata (see the index facts below). `python -m ai.rag.rebuild_index --dry-run` prints the per-source summary (documents, coordinates filled) without OpenAI calls or writes.
- `trail_centroids` has a unique index on `name`, and every reader looks centroids up by name. The loaders therefore only insert a centroid when none exists (`$setOnInsert`, `data_engineering/connectors/centroids.py`), tagged with `source`; an existing centroid (for example COTREX) is never overwritten. A USFS, OSM or NPS trail whose name matches an existing centroid shares that centroid's location.
- Live sources change, so a fresh load will not reproduce the 3,242 / 1,040 / 160 counts exactly.
- After loading, rebuild the index with `ai/rag/rebuild_index.py` only if you want the index to match the new data (it costs embedding calls).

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
- 5,714 vectors, 1,536 dimensions, rebuilt 2026-12-22 (commit `d80dd7e`, about 182k embedding tokens); `index.faiss` is 35 MB and `index.pkl` 2.2 MB.
- **`lat` and `lng` are filled for 5,144 documents** (COTREX 1,272, USFS 3,241, OSM 549, NPS 82); **570 are empty** (OSM 491, NPS 78, USFS 1). `nearby_city` is empty for all documents. `rebuild_index.py` joins `trail_centroids` by name and copies a centroid only when its `source` matches the trail's (COTREX centroids have no `source` and are matched to COTREX trails). The 570 empty ones are trails whose name's centroid belongs to another source (`trail_centroids` is unique on `name`). Chat retrieval does not use these coordinates; only the weather agent reads the first retrieved document's `lat`/`lng` (see [architecture.md](architecture.md#ai-pipeline-rag)).
- All 1,272 COTREX documents have an empty `region`; 690 OSM documents (and 7 USFS) have the fallback region "Colorado" (counted in `index.pkl` on 2026-12-22).

`ai/vector_store/faiss_store.py` and `ai/vector_store/sample_trails.py` build a small demo index from sample trails for `ai/run_demo.py` and the tests; the app does not use them.

## Trail IDs and per-trail locations/geometry

Trail names are not unique across sources ("Columbine Trail" exists in COTREX and USFS), so each `trails` document has a stable `trail_id` and `source_ids`.

- Formats: `cotrex:<feature_id>`, `osm:<way id>` (relations `osm:r<id>`), `usfs:<TRAIL_NO>` or `usfs:<TRAIL_NO>-<slug>` or `usfs:n-<slug>`, `nps:<FEATUREID>` or `nps:n-<slug>`. Duplicates get `-2`, `-3`. Code: `data_engineering/trail_ids.py`.
- `trails.trail_id` has a unique index.
- `trail_locations` `{trail_id (unique), source, name, lat, lng, method, updated_at}`. `method` is `own_paths` (halfway point along the trail's own fetched geometry) or `name_centroid` (from `trail_centroids` by name, used only when that centroid belongs to the same source; rows with no `source` are COTREX). A trail with neither has no row.
- `trail_geometry` `{trail_id (unique), source, name, paths, length_mi, origin: "load", fetched_at}`. The old name-keyed cache (`query_name`) was dropped; `backend/app/services/geometry_cache.py` still uses it until task 1c.
- `reviews`, `conditions`, `trail_photos` and `itineraries.trails[]` get a non-unique-indexed `trail_id`, set only when exactly one trail has that name; ambiguous and unmatched names are counted in the report and left unset.

Run (local MongoDB only; `MONGO_URI` from the environment, default `mongodb://127.0.0.1:27017`; back up first):

```bash
python -m data_engineering.migrations.add_trail_ids [--skip-fetch] [--sources cotrex,usfs,nps,osm]
```

It is idempotent. If a source's fetch fails (or the USFS/NPS fetch matches under 90% of that source's trails) it is reported as pending, existing or fallback slug ids and same-source name centroids are used, and a later re-run fills it in. Live public APIs: COTREX, USFS, NPS, Overpass.

## Database facts not checked

The production database was not reachable during the December 2026 cleanup. Earlier docs reported (TODO: verify): 5,661 documents in `trails` (the local database is 5,714 on 2026-12-22), 4,977 in `trail_photos`, about 4 MB used on an Atlas M0 cluster (512 MB limit), and 92 trails without coordinates (so not shown on the map). The 19,103 `trail_centroids` figure was reproduced on 2026-12-19: `cache_trail_centroids.py` run against COTREX into the local Docker MongoDB cached exactly 19,103 centroids.

## Tests

`data_engineering/tests/` holds 10 files with 58 tests: centroids, chunker, COTREX API, dedup, normalizer, review generator, plus one file per USFS/OSM/NPS loader (HTTP mocked: parse one fake record, and refuse a non-local `MONGO_URI` before any API call) and one for the MongoDB guard and `load_all` source order. None of them touch the network or a database. All 58 passed on 2026-12-22.
