# TrailBlaze AI: Data Pipeline

How trail data gets from public sources into MongoDB and the FAISS index, and which scripts enrich it. Counts marked "measured" were taken from the local database and the committed index on 2027-01-01 (older ones say their date). Items marked **TODO: verify** could not be confirmed from the repository.

## Sources at a glance

The `trails` collection holds 5,714 trails (measured in the local database on 2027-01-01). The FAISS index (`ai/index/index.pkl`) holds 5,630 of them: the 84 trails without a believable Colorado location (`exclude_from_map`, see [Data-quality batch](#data-quality-batch-stage-45a)) are left out. Per source (measured):

| Source | Trails in `trails` | Documents in the index | Loader |
|---|---|---|---|
| USFS (US Forest Service) | 3,242 | 3,240 | `data_engineering/connectors/usfs_connector.py` |
| COTREX (Colorado Trail Explorer, Colorado Parks and Wildlife) | 1,272 | 1,272 | COTREX pipeline below, then `data_engineering/connectors/mongo_loader.py` |
| OSM (OpenStreetMap) | 1,040 | 958 | `data_engineering/connectors/osm_overpass_connector.py` |
| NPS (Rocky Mountain National Park) | 160 | 160 | `data_engineering/connectors/nps_rmnp_connector.py` |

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
- `trail_centroids` has a unique index on `name`, and readers look centroids up by name. The loaders therefore only insert a centroid when none exists (`$setOnInsert`, `data_engineering/connectors/centroids.py`), tagged with `source`; an existing centroid (for example COTREX) is never overwritten. A USFS, OSM or NPS trail whose name matches an existing centroid shares that centroid's location in this collection. The app no longer reads `trail_centroids` for the map: `/api/trails/featured`, `/api/trails/by-id` and `/api/trails/nearby` read the per-trail `trail_locations` (see "Trail IDs and per-trail locations/geometry"), with the manager's region center as the position of last resort for the list. Readers of `trail_centroids` that remain: `ai/rag/rebuild_index.py`, `backend/scripts/cache_wildlife_alerts.py` and the name fallback for a trail without a `trail_locations` row (`routes/trails.py`).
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

**`python -m data_engineering.pipeline.fetch_cotrex [--max-records N]`**: fetch → normalize → chunk, then write `cotrex_trails.json`, `cotrex_trailheads.json` and `cotrex_chunks.json` to `data_engineering/datasets/`. These are inspection snapshots: no later step reads them, so they are not committed.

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
| `backend/scripts/cache_trail_centroids.py` | Queries COTREX in pages of 2,000, computes each segment's centroid, averages centroids per trail name, and upserts `trail_centroids`. These COTREX centroids seed `trail_centroids` and, through the trail-id migration, `trail_locations` (`name_centroid` rows); the map and nearby search read `trail_locations`. |
| `backend/scripts/cache_trail_photos.py` | Legacy. Fetches Unsplash photos (3 per trail), rejects urban results (city, downtown, skyline and similar keywords), waits 60 s when rate-limited, and stores them in `trail_photos` (0 documents locally on 2027-01-01). `/api/photos` reads it only when a trail has no `trail_photos_v2` entry. The real photo source is now the Stage 4.5a photo step below. `--dry-run` previews without writing. Needs `UNSPLASH_ACCESS_KEY`. |
| `backend/scripts/cache_wildlife_alerts.py` | For each centroid, asks iNaturalist for research-grade observations of black bear, mountain lion and moose in the last 14 days with `radius=1` (the code comment says 1 mile; iNaturalist documents `radius` in km, TODO: verify), then sets `wildlife_alert`, `wildlife_alert_species` and `wildlife_alert_updated_at` on `trails`. `--max-trails N` limits the run. Earlier docs suggested running it every 6 hours (no scheduler is set up in this repo). |
| `backend/scripts/seed_reviews.py` | Inserts sample reviews for a fixed list of popular Colorado trails into `reviews`. |
| `backend/scripts/seed_conditions.py` | Inserts recent sample condition reports into `conditions`. |

## FAISS index build: `ai/rag/rebuild_index.py`

1. Reads all documents from `trails` (optionally one source with `--source`), skipping those with no name and those the data-quality batch excluded (`trail_metrics.exclude_from_map`).
2. Applies the corrections from `trail_metrics` (manager, region, mapped length when primary, computed elevation gain, location fix), so the index agrees with the API. `python -m ai.rag.rebuild_index --dry-run` prints what would change and the per-source summary without OpenAI calls or writes.
3. Builds an embedding string per trail and a LangChain `Document` with metadata: `trail_id, name, source, manager, region, location, nearby_city, difficulty, distance_miles, elevation_gain_ft, dogs, bike, hiking, cotrex_fid, lat, lng`.
4. Embeds with `text-embedding-3-small` in batches of 100.
5. Saves `index.faiss` and `index.pkl` to `ai/index/` (with `--source`, merges into the existing index), then prints a per-source breakdown.

Index facts (measured from the committed files on 2027-01-01):
- **5,630 vectors**, 1,536 dimensions, rebuilt 2027-01-01 (commit `ab0528a`, after the same-name route split) with the data-quality corrections; `index.faiss` is 34.6 MB and `index.pkl` 2.4 MB. The cost of the rebuild was not recorded (TODO: verify; the December rebuild was about 182k embedding tokens).
- Per source: USFS 3,240, COTREX 1,272, OSM 958, NPS 160. The 84 excluded trails are 82 OSM and 2 USFS.
- **`lat` and `lng` are filled for all 5,630 documents** (the rebuild takes corrected locations from `trail_metrics`, and a trail without a believable location is not indexed). `nearby_city` is empty for all documents. Chat retrieval does not use these coordinates except the place-aware path and the weather agent (see [architecture.md](architecture.md#ai-pipeline-rag)).
- Regions: all 1,272 COTREX documents have an empty `region`; 633 documents have the fallback region "Colorado". USFS trails whose manager was corrected from the forest polygons (1,373) take the region of that forest (see below).
- The index holds computed elevation gains for the trails the elevation batch had reached when it was built (2,440 of 5,630 documents have a gain above 0). The elevation batch was still running on 2027-01-01 (see below), so rebuild the index again after it finishes (TODO: verify the final count).

## Data-quality batch (Stage 4.5a)

`python -m data_engineering.quality.run --steps geometry,lengths,bad_data,elevation,photos` (code in `data_engineering/quality/`). Steps run in dependency order whatever the order given. Every step is idempotent and resumable (finished trails are skipped), raw API responses are cached under `.cache/`, and results go only to **new collections**; `trails`, `trail_geometry` and `trail_locations` are never modified. Options: `--limit N`, `--force` (redo routes), `--max-calls N` (elevation), `--photo-sample N`. It prints a coverage report at the end. The API reads the new collections and falls back to the old behaviour for a trail without a row.

| Collection | One document per | Holds | Measured locally on 2027-01-01 |
|---|---|---|---|
| `trail_metrics` | trail | primary length and its source, listed and mapped length, computed or listed elevation gain, Naismith time, start and end, manager and location fixes, `low_confidence`, its reasons, `hidden_fields`, `exclude_from_map` | 5,714 |
| `trail_routes` | trail with stored geometry | the cleaned route (segments ordered and oriented, stray fragments dropped), mapped length, `clusters_dropped`, `dropped_length_mi`, `ambiguous_cluster` | 5,678 |
| `trail_profiles` | trail | elevation profile, 30 to 200 points of `{distance_mi, elev_ft, lat, lng}` | 2,836 (batch still running) |
| `trail_photos_v2` | trail searched | up to 6 filtered photos plus the raw per-source candidates and search times | 2,587 (batch still running) |
| `narrate_cache` | trail | the last Trail summary text, `created_at` (TTL 3 hours) | 2 (filled on use) |

**Routes (geometry step).** Segments are stitched in order along the route and oriented in the walking direction; detached fragments shorter than 0.1 mi and more than 0.5 mi from the main line are dropped (92 routes had one); start and end markers are the real ends. 1,483 of 5,678 routes changed in order, orientation or content.

**Same-name split.** COTREX geometry is matched by name, so one route can merge two same-named trails far apart (Mesa Trail in Colorado Springs: 3.98 mi mapped against 0.7 mi listed). Segments more than 1 mi apart form separate clusters. The cluster at the trail's own location is kept (else the one closest to the listed length), unless the whole route already fits the listed length (long trails with data gaps stay whole). The dropped clusters are reported as `clusters_dropped` and `dropped_length_mi`; `ambiguous_cluster` is true when the kept cluster was not at the trail's location and its length is not within 25% of the listed length (or there is no listed length), so the kept cluster is a guess. 52 routes dropped at least one cluster and 1 route is ambiguous (`usfs:920`, flagged `merged_same_name`). Mesa Trail is now 2.27 mi (mapped) against 0.7 mi listed.

**Mapped against listed length (the 25% rule).** The mapped length is the haversine length of the cleaned route. When it differs from the listed length by more than 25% (or when only a mapped one exists), the mapped length is primary; otherwise the listed one is. Both are kept in `trail_metrics`. Measured: mapped is primary for 741 trails and listed for 4,973. The estimated time is a Naismith estimate (5 km/h plus 1 h per 600 m of ascent) from the primary length and the elevation gain, never from a broken listed length.

**Elevation.** Gain is computed once per trail from sampled route points (one about every 150 m, between 30 and 200 points) using OpenTopoData `ned10m` (USGS 10 m DEM), batched at 100 coordinates per call, 1 call per second, with a daily budget of 950 calls (the provider documents 1,000 a day), so the batch finishes over several days and resumes where it stopped. Small climbs are smoothed out as noise. Open-Meteo is not used: it counts every coordinate against a budget shared with live weather. Measured on 2027-01-01 while the batch was still running: 2,836 trails have a computed gain and a profile, 49 keep a listed gain, and 2,829 have none yet. The coverage report of the final run is TODO: verify.

**Bad data.** Trails get `low_confidence` with reasons: `short_geometry` (136: the route is far shorter than the real trail, for example Royal Arch Trail 0.2 mi; length, gain and time are hidden and listed in `hidden_fields`), `outside_colorado` (73), `no_location` (11) and `merged_same_name` (1). 221 trails are low confidence in total. 84 trails have no believable Colorado location and are `exclude_from_map` (82 OSM, 2 USFS): the API leaves them out of `/featured`, and the index does not contain them.

**USFS managers and regions.** USFS trail records often carry a wrong forest. 1,373 USFS trails got the forest from the USFS forest boundary polygons (for example GREYROCK is Arapaho & Roosevelt NF) in `trail_metrics.manager_fix`; their region follows the forest. `ai/services/geography.py` holds a region centre for each of the 7 Colorado national forests used (centres are the median trail locations of each forest's corrected trails). 0 trails have a manager that looks wrong and could not be corrected.

**Photos (photos step).** One cached batch, stored per trail with url, thumbnail, credit, licence, source, distance to the route and position; the API makes no external call at request time. Sources: Wikimedia Commons geosearch (no key), Mapillary street-level images along the route (`MAPILLARY_TOKEN`, read-only), and NPS API photos for NPS trails (`NPS_API_KEY`). Filters (`photo_rules.py`): only reusable licences (CC0, CC BY, CC BY-SA, public domain; no NC, ND, GFDL or fair use); Commons images within 300 m of the route, at least 800 px wide, JPEG or PNG, with building, road, people, vehicle or document wording excluded unless the categories say landscape; Mapillary images within 50 m of the route, not panoramas, skipped on roads and paved routes; NPS images only with an NPS credit. At most 6 photos per trail (Wikimedia and NPS before Mapillary, closer first). **Mapillary image URLs are signed and expire about 3 weeks after the batch ran** (TODO: verify the exact lifetime): the API drops an expired photo instead of showing a broken image, so re-run `python -m data_engineering.quality.run --steps photos` within 3 weeks, and before a launch. Wikimedia and NPS URLs do not expire. Measured on 2027-01-01 while the batch was still running: 2,587 trails searched, 117 with at least one photo (Wikimedia 260 photos, Mapillary 108, NPS 62). Final coverage per source is TODO: verify after the batch finishes.

**Trail summary cache.** `POST /api/trails/narrate` builds the prompt only from server-side facts (the trail record, the corrected length and gain, live weather fetched at the trail's coordinates and the server date), ignores `weather_summary` and `season` in the request, and caches each summary per `trail_id` in `narrate_cache` for 3 hours (TTL index on `created_at`).

Tests: `data_engineering/tests/test_quality_geo.py`, `test_quality_metrics.py` and `test_quality_photos.py` (no network).

## Trail IDs and per-trail locations/geometry

Trail names are not unique across sources ("Columbine Trail" exists in COTREX and USFS), so each `trails` document has a stable `trail_id` and `source_ids`.

- Formats: `cotrex:<feature_id>`, `osm:<way id>` (relations `osm:r<id>`), `usfs:<TRAIL_NO>` or `usfs:<TRAIL_NO>-<slug>` or `usfs:n-<slug>`, `nps:<FEATUREID>` or `nps:n-<slug>`. Duplicates get `-2`, `-3`. Code: `data_engineering/trail_ids.py`.
- `trails.trail_id` has a unique index.
- `trail_locations` `{trail_id (unique), source, name, lat, lng, method, updated_at}`. `method` is `own_paths` (halfway point along the trail's own fetched geometry) or `name_centroid` (from `trail_centroids` by name, used only when that centroid belongs to the same source; rows with no `source` are COTREX). A trail with neither has no row.
- `trail_geometry` `{trail_id (unique), source, name, paths, length_mi, origin: "load", fetched_at}`. The old name-keyed cache (`query_name`) was dropped; `backend/app/services/geometry_cache.py` reads and writes `trail_geometry` by `trail_id` (on-demand fetches are stored with `origin: "on_demand"`) and no longer uses `query_name`.
- `reviews`, `conditions`, `trail_photos` and `itineraries.trails[]` get a non-unique-indexed `trail_id`, set only when exactly one trail has that name; ambiguous and unmatched names are counted in the report and left unset.

Run (local MongoDB only; `MONGO_URI` from the environment, default `mongodb://127.0.0.1:27017`; back up first):

```bash
python -m data_engineering.migrations.add_trail_ids [--skip-fetch] [--sources cotrex,usfs,nps,osm]
```

It is idempotent. If a source's fetch fails (or the USFS/NPS fetch matches under 90% of that source's trails) it is reported as pending, existing or fallback slug ids and same-source name centroids are used, and a later re-run fills it in. Live public APIs: COTREX, USFS, NPS, Overpass.

## Database facts not checked

The production database was not reachable during the December 2026 cleanup. Earlier docs reported (TODO: verify): 5,661 documents in `trails` (the local database is 5,714 on 2027-01-01), 4,977 in `trail_photos` (0 locally), about 4 MB used on an Atlas M0 cluster (512 MB limit), and 92 trails without coordinates (so not shown on the map). The 19,103 `trail_centroids` figure was reproduced on 2026-12-19: `cache_trail_centroids.py` run against COTREX into the local Docker MongoDB cached exactly 19,103 centroids.

## Tests

`data_engineering/tests/` holds 18 test files: centroids, chunker, COTREX API and geometry, dedup, normalizer, review generator, trail ids and their migration, one file per USFS/OSM/NPS loader (HTTP mocked: parse one fake record, and refuse a non-local `MONGO_URI` before any API call), the MongoDB guard and `load_all` source order, and the three `test_quality_*` files for the data-quality batch. `pytest data_engineering/tests -m "not live"` gave 175 passed and 3 deselected (the live COTREX API tests) on 2027-01-01; the offline tests touch neither the network nor a database.
