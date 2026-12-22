# Stage 1 progress (2026-12-22)

Branch `cleanup/dec-2026`, local only (nothing pushed). Work was done by subagents in a fixed loop: explorer → implementer → verifier → manager review → commit. Every commit below had a verifier verdict of SHIP. Some needed a fix round first, as noted in the tables.

## Results

| Measure | Value |
|---|---|
| Tests | 189 in total: 184 run offline in CI, 5 marked `live` (3 COTREX connector, 1 real-OpenAI chat, 1 network-guard check) |
| Trails | 5,714 (COTREX 1,272 · USFS 3,242 · OSM 1,040 · NPS 160), every one with a unique `trail_id` |
| Coordinates | 5,222 of 5,714 (91.4%); everything except OSM: 4,673 of 4,674 (99.98%) |
| Stored routes | 1,432 (all COTREX and NPS); USFS routes are fetched on demand once the USFS service responds |
| "trails near Leadville" | Mother Lode Trail 11.7 mi, Glacier Creek/Skinner Hut 8.9 mi, Mt Lincoln Trail 11.6 mi (before: 48–126 mi) |
| "easy hikes near Boulder with views" | Wonderland Lake Trail 2.6 mi, Boulder Valley Ranch 4.5 mi, Flatirons Vista North 6.5 mi |
| Backend image | 777 MB on disk; `/health` 200 about 1.3–1.6 s after `docker run`; runs as uid 10001 on `$PORT` |
| Frontend | `npm run lint`: 0 errors, 22 warnings; `npm run build` passes; `npm audit` 0 |

The coverage target was lowered for this stage to "everything except OSM" (owner decision, 2026-12-22).

## Commits

| Commit | Task | Verifier |
|---|---|---|
| `9a0ee40` | Manager protocol in CLAUDE.md | n/a |
| `08deeb9` | 1a. trail_id helpers; each source keeps its ids and line geometry | SHIP (8/8) |
| `50e7012` | 1b. Migration `add_trail_ids` (idempotent, local-only), run on the local DB | SHIP after 1 fix round (re-run id changes, stale backfill ids) |
| `e7e76be` | 1c-1. Backend readers by trail_id with a name fallback | SHIP after 1 fix round (source casing; by-id coordinates) |
| `5c1b593` | 1c-2. Route geometry by trail_id (stored, plus on-demand from the trail's own source) | SHIP |
| `7c6dbee` | 1d-1. Index metadata gets trail_id and trail_locations coordinates; index rebuilt | SHIP |
| `3e4a605` | 1d-2. Frontend uses trail_id (links, favorites, multi-segment routes) | SHIP after 1 fix round (View Route modal crash) |
| `e0d0b09` | 2. Place-aware retrieval for "near <town>" | SHIP after 1 fix round (Boulder ranking regression) |
| `484d59a` | 3. Cloud Run-ready image and a real `/health` | SHIP |
| `6336488` | 4a. Python suite runs offline (seeded db, mocked LLM, network guard) | SHIP after 1 fix round (test DB name precedence) |
| `ade3544` | 4b. ESLint (next/core-web-vitals + next/typescript) | SHIP |
| `4a539a2` | 4c. GitHub Actions CI workflow | SHIP (checked in a copy of the tree without `.env`) |
| `d63c529` | 5. `docs/deployment.md` (commands only, nothing run) | SHIP |

## Verifier tables (summary)

**1b migration.** DB state matched the report; 0 cross-source locations; Mesa Trail 11 own segments (3.98 mi); a re-run after a USFS id change leaves no rows under the old id (tested).

**1c-2 geometry.** Mesa Trail by id: 11 paths, 3.98 mi, 30 ms first and 6 ms cached. Legacy `names=Mesa Trail` resolves to `cotrex:28996873`. GPX has one `<trkseg>` per path. GREYROCK returns 502 while USFS is down, and nothing is cached.

**1d-2 frontend (headless Chrome).** Id and legacy-name deep links work, View Route shows 3.98 mi with 204 points, old name favorites migrate to trail_ids, and there are no page errors.

**2 retrieval.**

| Chat | Top 3 (distance from the town) |
|---|---|
| trails near Leadville | Mother Lode Trail (USFS) 11.7 · Glacier Creek/Skinner Hut (USFS) 8.9 · Mt Lincoln Trail (USFS) 11.6 |
| easy hikes near Boulder with views | Wonderland Lake Trail (COTREX) 2.6 · Boulder Valley Ranch Trails (OSM) 4.5 · Flatirons Vista North Trail (COTREX) 6.5 |

The verifier recomputed each distance from the trail's own coordinates, and each matched.

**3 image.** `/health` returned `{"status":"healthy","mongo":"ok","index":{"loaded":true,"vectors":5714},"graph":true}`. The container contains only `ai/`, `backend/` and `requirements-deploy.txt`, with no `.env` and no tests.

**4 CI.** Run in a clean copy without `.env`, in a fresh venv and an empty environment: ai + data_engineering gave 126 passed; backend gave 58 passed (5 live tests deselected); lint 0 errors; build ok. Dev DB counts were unchanged.

## Open issues

1. **OSM backfill (resolved in Stage 2.6: 1,029 of 1,040 OSM trails now have coordinates, 1,004 stored routes; see [stage-2.md](stage-2.md#stage-26-wrap-up-2026-12-22)).** Original note: The 491 OSM trails whose names collide with a COTREX centroid still have no coordinates, and OSM has no stored routes. Overpass returned 502/504 on every attempt on 2026-12-22, including the end-of-stage retry. The main OSM API was not used (owner decision). Re-run when Overpass responds:

   ```bash
   MONGO_URI=mongodb://127.0.0.1:27017 python -m data_engineering.migrations.add_trail_ids --sources osm
   MONGO_URI=mongodb://127.0.0.1:27017 python -m ai.rag.rebuild_index --dry-run   # check coverage
   MONGO_URI=mongodb://127.0.0.1:27017 python -m ai.rag.rebuild_index             # about $0.004
   ```

2. **USFS (resolved in Stage 2.6: all 3,242 USFS trails use trail-number ids with `legacy_trail_ids` aliases, routes stored, index rebuilt; see [stage-2.md](stage-2.md#stage-26-wrap-up-2026-12-22)).** Original note: The USFS EDW query endpoint returned 503/500 all day. USFS trails keep fallback ids (`usfs:n-<slug>`) and same-source name centroids, and have no stored routes. GREYROCK gets a route automatically once USFS answers, because routes are fetched on demand. The re-run is the same command with `--sources usfs`. It switches USFS ids to `usfs:<TRAIL_NO>…` and re-maps reviews, conditions and itineraries (tested), so rebuild the index afterwards.
3. **COTREX grouping.** Grouping by (name, manager) still merges two Colorado Springs "Mesa Trail"s (Red Rock Canyon and Palmer Park). COTREX has no trail-level id.
4. **Elevation profile.** The profile follows only the longest segment of a multi-segment route (for example 1.2 mi of Mesa Trail's 3.98 mi).
5. **Map.** 92 trails are missing from the map because `/featured` keeps only difficulty easy/moderate/hard. This was the cause of audit N4.
6. **Dependencies.** Python dependencies are unpinned (`>=`), so builds are not reproducible.
7. **Image size.** 777 MB, which slows Cloud Run cold starts.
8. **CI.** The workflow has not run on GitHub yet (nothing pushed). It was verified locally with Node 26, not 22.
9. **Lint warnings.** 22 remain (13 `react-hooks/exhaustive-deps`).
10. **Dev DB.** Local test runs before the 4a fix added test sessions, chat_history and itineraries to the dev DB `trailblaze`. They were left in place. `docs/deployment.md` notes reviewing `itineraries` before a restore to Atlas.

## Not pre-approved, not done

No gcloud, Atlas or Vercel changes, no push, no merge, no file deletions.
