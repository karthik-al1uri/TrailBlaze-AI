# TrailBlaze AI — Complete Feature Documentation

---

## 1. Frontend Features

### 1.1 Interactive Trail Map
**What the user sees:** A full-screen topographic map of Colorado centered at 39.55°N, 105.78°W. All trails with GPS coordinates are plotted as emerald-green pins. At lower zoom levels, nearby pins collapse into numbered cluster bubbles. A trail count overlay in the bottom-left shows how many trails are currently visible.

**Component:** `TrailMap.tsx`

**API called:** `GET /api/trails/featured?limit=10000` on page load

**Data displayed:** Trail name, difficulty, distance, nearby city, and wildlife alert status on hover tooltip. The map has 4 switchable base layers (Street, Topo, Satellite, USGS Topo) plus overlays for Hiking Routes, 3D Terrain, Fire Risk, Avalanche Zones, Trail Pins, and Crowd Density heatmap — all togglable from the top-right layer control.

---

### 1.2 Trail Pins and Cluster Behavior
**What the user sees:** Each trail is represented by a small emerald pin with a white dot center. When trails are too close together, they group into a numbered green circle (cluster). Hovering a pin shows a tooltip. Clicking a pin opens the Trail Detail panel. Clicking a small cluster (≤5 trails) opens a slide-up drawer. Clicking a large cluster loads all those trails into the sidebar list.

**Component:** `TrailMap.tsx` (uses `leaflet.markercluster`)

**API called:** None additional — uses the same featured trails data already loaded.

**Data displayed:** Cluster count, trail name, difficulty (color-coded in tooltip), distance, wildlife alert warning if present.

---

### 1.3 Crowd Density Heatmap
**What the user sees:** An optional overlay layer called "Crowd Density" available in the map layer control. When enabled, semi-transparent amber circles appear over trails, sized proportionally to each trail's review count. Trails with more reviews get larger circles, indicating higher foot traffic.

**Component:** `TrailMap.tsx`

**API called:** Uses `review_count` already present in the featured trails response.

**Data displayed:** Relative crowd popularity based on review volume.

---

### 1.4 Route Polyline and Trailheads
**What the user sees:** When a trail is selected, the map fetches and draws the actual GPS trail route as a colored polyline (green = easy, amber = moderate, red = hard). A white outline behind the line adds contrast. The start point is shown as a hollow circle and the end point as a filled circle. Blue "P" markers show parking/trailhead locations. The map auto-fits to show the full route.

**Component:** `TrailMap.tsx`

**API called:** `GET /api/geometry?names=<trail_name>`

**Data displayed:** Full trail path coordinates, elevation profile data (passed to `TrailDetail`), trailhead names and GPS positions.

---

### 1.5 AI-Highlighted Trails on Map
**What the user sees:** After the user asks the AI a question, the recommended trails are highlighted on the map as colored polylines drawn simultaneously. The map zooms to fit all highlighted trails.

**Component:** `TrailMap.tsx`

**API called:** `GET /api/geometry?names=<trail1>,<trail2>,<trail3>`

**Data displayed:** Color-coded route lines for each recommended trail.

---

### 1.6 Isochrone / Drive-Time Filter
**What the user sees:** In the left sidebar, a "Within drive time" section with 4 preset buttons (30 min, 1 hr, 1.5 hr, 2 hr), a text input for an address, and a "Show trails" button. After submitting, a blue-tinted polygon appears on the map showing the reachable area. The sidebar trail list is filtered to only show trails inside that polygon.

**Component:** `page.tsx` (logic) → `TrailMap.tsx` (polygon render)

**API called:**
1. `https://nominatim.openstreetmap.org/search` — geocodes the user's address (external, no key)
2. `GET /api/isochrone?lat=&lng=&duration_minutes=` — computes drive-time polygon

**Data displayed:** Polygon boundary, count of trails within range, approximate mode warning if ORS API key is not set.

---

### 1.7 Region Chips
**What the user sees:** A row of clickable region chips below the sidebar header: Rocky Mountains, Boulder, Denver Foothills, Colorado Springs, Aspen, Telluride, Steamboat Springs. Clicking one zooms the map to that region and loads only trails from that area.

**Component:** `page.tsx`

**API called:** `GET /api/trails/by-region/<region>?limit=200&difficulty=`

**Data displayed:** Filtered trail list for the selected region, with map viewport jumping to predefined bounding box.

---

### 1.8 Search Bar
**What the user sees:** A text input with a magnifying glass icon labeled "Search trails...". Typing filters the sidebar trail list in real time by trail name or nearby city name. No API call is made — filtering is client-side against the already-loaded trail list.

**Component:** `page.tsx`

**API called:** None (client-side filter)

**Data displayed:** Filtered trail cards matching the search query.

---

### 1.9 Difficulty Filter
**What the user sees:** Four pill buttons below the search bar: All, Easy, Moderate, Hard. Selecting one re-fetches all trails with that difficulty applied at the API level, updating both the sidebar and the map pins.

**Component:** `page.tsx`

**API called:** `GET /api/trails/featured?limit=10000&difficulty=<value>`

**Data displayed:** Only trails matching the selected difficulty in both the map and sidebar.

---

### 1.10 Fitness Profile / Matching
**What the user sees:** A settings gear icon in the header opens a side panel titled "My Fitness Profile". The user sets their fitness level (Beginner / Intermediate / Advanced), max distance (slider 1–30 mi), max elevation gain (slider 0–5,000 ft), and surface preference (any / paved / dirt / gravel). A toggle switch enables "Filter trails to my level". When enabled, trails that exceed the profile's limits are grayed out in the sidebar and tagged "Outside your level". Matching trails show "✓ Matches your profile" and a personalized hike-time estimate.

**Component:** `page.tsx` (settings panel) + `TrailCards.tsx` (matching logic)

**API called:** None (client-side filtering against loaded trails)

**Data displayed:** Fitness match indicator, personalized estimated hike time based on user's pace.

---

### 1.11 Surprise Me
**What the user sees:** A purple gradient button labeled "🎲 Surprise Me!" in the sidebar. Clicking it fetches a random trail recommendation, highlights it on the map, opens the trail detail panel, and shows a tagline in the sidebar.

**Component:** `page.tsx`

**API called:** `GET /api/trails/surprise?difficulty=<optional>`

**Data displayed:** A randomly selected trail with an AI-generated tagline. The trail is highlighted on the map and its detail panel opens automatically.

---

### 1.12 Saved Trails (Favorites)
**What the user sees:** A heart button on each trail card. Clicking it saves the trail to local browser storage. A "Saved (N)" pill button at the top of the sidebar filters the list to show only favorited trails. Heart icons in the TrailDetail panel also toggle favorites. State persists across page reloads via `localStorage`.

**Component:** `page.tsx` (state) + `TrailCards.tsx` + `TrailDetail.tsx`

**API called:** None (localStorage only)

**Data displayed:** Saved trail count in the sidebar chip, heart icon state on all cards.

---

### 1.13 Trail Cards
**What the user sees:** A scrollable list of trail cards in the left sidebar. Each card shows a thumbnail photo (lazy-loaded), trail name, location, difficulty badge (color-coded), distance, elevation gain, star rating with review count, and TrailBlaze score badge. Cards are horizontally scrollable on mobile and vertically stacked on desktop.

**Component:** `TrailCards.tsx`

**API called:**
- `GET /api/photos?name=&location=` — thumbnail photo for first 10 trails
- `GET /api/reviews/<trail>/summary` — star rating for first 10 trails

**Data displayed:** Photo, name, city, difficulty, distance (mi), elevation gain (ft), avg rating, total reviews, TrailBlaze score, fitness match status.

---

### 1.14 Sort by TrailBlaze Score
**What the user sees:** A "Sort by Score" button appears in the trail cards header when any trail has a TrailBlaze score. Toggling it re-sorts the visible list from highest to lowest score.

**Component:** `TrailCards.tsx`

**API called:** None (client-side sort)

**Data displayed:** Trails reordered by composite TrailBlaze score.

---

### 1.15 Trail Detail Panel
**What the user sees:** A 340px wide panel that slides in from the right when a trail is clicked. Contains: hero photo, trail name, location, difficulty badge, weather-adjusted difficulty warning, TrailBlaze score, REI Hiking Project rating, summary, stats grid (distance, estimated time, elevation gain, surface), elevation chart, AI narrative, current weather, hiking advisory, sunrise/sunset, NPS alerts, crowd prediction, seasonal heatmap, conditions feed, conditions submission form, wildlife grid, reviews section, review submission form, nearby trails, similar trails, and a GPX export button.

**Component:** `TrailDetail.tsx`

**API called:** (all triggered on trail selection)
- `GET /api/photos?name=&location=`
- `GET /api/weather?lat=&lng=&location=`
- `GET /api/geometry?names=`
- `GET /api/trails/nearby?lat=&lng=&radius_miles=5`
- `GET /api/conditions/<trail_name>`
- `GET /api/trails/best-day/<trail_name>`
- `GET /api/trails/crowd/<trail_name>`
- `GET /api/trails/seasonal/<trail_name>`
- `GET /api/reviews/<trail_name>?limit=5`
- `GET /api/reviews/<trail_name>/summary`
- `POST /api/trails/narrate`
- `GET /api/nps/alerts?park_code=romo` (NPS trails only)
- `GET /api/sun?lat=&lng=`
- `GET /api/trails/similar/<trail_name>?limit=4`
- `https://api.inaturalist.org/v1/observations` (direct, no key)

**Data displayed:** Everything about a trail in one scrollable panel.

---

### 1.16 Weather Display
**What the user sees:** A blue-gradient card inside TrailDetail showing current temperature (°F), feels-like temperature, weather icon/description, wind speed (mph), humidity (%), UV index, a Weather Safety Score (Good / Fair / Poor / Dangerous), and a hiking advisory message. Below it is a 4-day forecast grid.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/weather?lat=&lng=&location=`

**Data displayed:** Real-time conditions from Open-Meteo API. Advisory auto-generates based on snow, cold, wind, and storm conditions.

---

### 1.17 Weather-Adjusted Difficulty
**What the user sees:** When weather conditions are severe (deep snow, extreme cold, high winds, heavy rain), an amber badge appears next to the difficulty badge reading e.g. "⚠️ Hard Today — deep snow, high winds". The base difficulty is bumped up by 1–2 levels depending on conditions.

**Component:** `TrailDetail.tsx` (`adjustDifficulty()` function)

**API called:** Uses already-loaded weather data

**Data displayed:** Adjusted difficulty label and comma-separated list of contributing weather factors.

---

### 1.18 Elevation Chart
**What the user sees:** A line chart below the stats grid showing the elevation profile of the trail — distance on the x-axis, elevation in feet on the y-axis. Includes start/end elevation markers and a gradient fill.

**Component:** `ElevationProfile.tsx` (embedded in `TrailDetail.tsx`)

**API called:** `GET /api/geometry?names=` (uses `elevation_profile` field from response)

**Data displayed:** Elevation (ft) sampled at distance intervals along the trail route.

---

### 1.19 AI Trail Narrator
**What the user sees:** A purple-tinted card labeled "🤖 AI Preview" near the top of the trail detail panel. Shows a 2–3 sentence AI-written description of the trail, incorporating current weather and the current month/season. While loading, a pulsing skeleton placeholder is shown.

**Component:** `TrailDetail.tsx`

**API called:** `POST /api/trails/narrate` with `{ trail_name, weather_summary, season }`

**Data displayed:** A grounded, factual narrative generated by GPT-4o-mini in 150 tokens or fewer.

---

### 1.20 Sunrise / Sunset
**What the user sees:** An amber card labeled "☀️ Daylight" showing Sunrise time, Sunset time, and total Day Length. Uses the trail's actual GPS coordinates for precision.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/sun?lat=&lng=`

**Data displayed:** Sunrise, sunset, solar noon, golden hour start, and day length — all in local Mountain Time.

---

### 1.21 NPS Park Alerts
**What the user sees:** For trails managed by the National Park Service (e.g. Rocky Mountain NP), a section called "NPS Park Alerts" shows up to 3 current alerts. Danger alerts are red, Caution alerts are amber, informational alerts are blue. Each alert has a title, description excerpt, and a "More info →" link.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/nps/alerts?park_code=romo`

**Data displayed:** Active NPS alerts from the NPS API (requires NPS_API_KEY in backend env).

---

### 1.22 Crowd Prediction
**What the user sees:** A violet card showing expected crowd level for today (Quiet / Moderate / Busy / Very Busy), the best time to visit, and a 7-day mini calendar showing crowd forecasts for each day of the week.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/trails/crowd/<trail_name>`

**Data displayed:** Rule-based crowd score derived from day of week, month, trail difficulty, trail length, US holidays, and weather forecast.

---

### 1.23 Seasonal Heatmap
**What the user sees:** A 12-month grid inside the trail detail panel. Each month cell is color-coded from red (poor) to green (excellent) based on how suitable that month typically is for hiking the trail. Best and worst months are highlighted separately.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/trails/seasonal/<trail_name>`

**Data displayed:** Monthly suitability scores (0–100) based on elevation, region, difficulty, and typical Colorado weather patterns.

---

### 1.24 Reviews Section
**What the user sees:** A star rating summary card (average rating, total reviews, 5-star breakdown bar chart, difficulty-felt breakdown), followed by individual review cards showing rating, title, body, hike date, difficulty felt, and time since submission. A "Load more" button fetches 5 more at a time. A "Write a Review" form lets users submit star rating, title, body, hike date, and how hard they found the trail.

**Component:** `TrailDetail.tsx`

**API called:**
- `GET /api/reviews/<trail_name>?limit=5&sort=newest`
- `GET /api/reviews/<trail_name>/summary`
- `POST /api/reviews` (on submission)

**Data displayed:** Community-submitted star ratings, review text, difficulty felt, sentiment themes (views, dogs, parking, wildlife, steep, conditions).

---

### 1.25 Trail Conditions Feed (Sidebar)
**What the user sees:** A collapsible section in the left sidebar labeled "Live Trail Conditions". When expanded, shows the most recently submitted condition reports across all trails (trail name, condition type, note, time ago). Clicking a trail name opens its detail panel.

**Component:** `ConditionsFeed.tsx`

**API called:** `GET /api/conditions/recent?limit=15`

**Data displayed:** Most recent crowdsourced condition reports: Clear, Muddy, Snow, Icy, Downed Tree, Washed Out.

---

### 1.26 Trail Conditions Submission (Detail Panel)
**What the user sees:** Inside the trail detail panel, a row of condition type buttons (Clear, Muddy, Snow, Icy, Downed Tree, Washed Out). Clicking one submits a report and shows a green "Report submitted!" toast. The conditions list updates immediately.

**Component:** `TrailDetail.tsx`

**API called:** `POST /api/conditions/report` then `GET /api/conditions/<trail_name>`

**Data displayed:** Updated condition history for the trail after submission.

---

### 1.27 Wildlife Grid
**What the user sees:** A grid of wildlife species recently observed within 2 miles of the trail. Each entry shows a species photo, common name, scientific name, taxon emoji (🦌 for mammals, 🐦 for birds, etc.), and observation date.

**Component:** `TrailDetail.tsx`

**API called:** `https://api.inaturalist.org/v1/observations` (called directly from frontend, no key required)

**Data displayed:** Up to 6 unique species from research-grade iNaturalist observations in the last 30 days near the trail.

---

### 1.28 Nearby Trails
**What the user sees:** A section titled "Nearby Trails" showing up to 5 trails within a 5-mile radius. Each entry is a clickable chip showing trail name and distance. Clicking one loads that trail's detail panel.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/trails/nearby?lat=&lng=&radius_miles=5&exclude_name=<current>`

**Data displayed:** Trail name, difficulty, distance, elevation gain for trails geographically close to the selected trail.

---

### 1.29 Similar Trails (AI-Powered)
**What the user sees:** A section titled "Trails Like This" showing 4 semantically similar trails found via FAISS vector search. Each is a clickable card with difficulty and distance shown.

**Component:** `TrailDetail.tsx`

**API called:** `GET /api/trails/similar/<trail_name>?limit=4`

**Data displayed:** Trail name, difficulty, distance, elevation gain, city for the 4 most semantically similar trails from the FAISS index.

---

### 1.30 GPX Export
**What the user sees:** A "GPX" button in the trail detail header. Clicking opens a GPX Viewer Modal showing the trail on a mini Leaflet map, the GPX file stats (distance, elevation gain/loss, min/max elevation, waypoint count), an elevation chart, and a "Download GPX" button.

**Component:** `GpxViewerModal.tsx` (loaded dynamically)

**API called:** `GET /api/geometry/gpx-data?names=<trail_name>`

**Data displayed:** GPX track data, statistics, downloadable `.gpx` file.

---

### 1.31 Share Trail Link
**What the user sees:** A share icon button in the trail detail hero area. Clicking it copies a deep-link URL to the clipboard (e.g. `https://trailblaze.ai/?trail=Bear+Peak+Trail`). A "Link copied to clipboard!" toast appears for 2.5 seconds. Opening the URL directly auto-selects that trail.

**Component:** `page.tsx`

**API called:** None (uses `navigator.clipboard` and URL params)

**Data displayed:** Toast confirmation, URL deep-link in clipboard.

---

### 1.32 Trail Comparison
**What the user sees:** A "Compare" button (two-arrow icon) in the trail detail panel. Clicking it adds the trail to a comparison bar that slides up from the bottom of the screen. Up to 4 trails can be added. The comparison panel shows all selected trails side-by-side with their key stats (difficulty, distance, elevation gain, TrailBlaze score, surface).

**Component:** `TrailComparison.tsx`

**API called:** None (uses already-loaded trail data)

**Data displayed:** Side-by-side stats for up to 4 selected trails.

---

### 1.33 Itinerary Builder
**What the user sees:** A calendar icon button in the sidebar header opens the Itinerary Builder modal. The user sets number of days (1–7), difficulty preference, region, and interests. Clicking "Generate" calls the AI to create a multi-day hiking plan. The result is shown as a formatted markdown itinerary.

**Component:** `ItineraryBuilder.tsx`

**API called:** `POST /api/itineraries/generate` with `{ days, difficulty, region, interests }`

**Data displayed:** AI-generated day-by-day hiking itinerary with trail suggestions and notes.

---

### 1.34 AI Chat Panel
**What the user sees:** A floating chat panel (full-screen on mobile, 380×540px floating card on desktop). Shows a conversation history with the TrailBlaze AI. The user types questions about trails, weather, or conditions. The AI responds in markdown format. Referenced trails are highlighted on the map. Supports multi-turn conversation history.

**Component:** `ChatPanel.tsx`

**API called:** `POST /api/chat` with `{ query, session_id, language }`

**Data displayed:** AI-generated answer with markdown formatting, trail highlights on map, weather context banner in sidebar.

---

### 1.35 Voice Input
**What the user sees:** A microphone button next to the chat input field. Clicking it activates the browser's Web Speech API (webkit). The button turns red and pulses while listening. Speech is transcribed and appended to the current input field.

**Component:** `ChatPanel.tsx`

**API called:** Browser `webkitSpeechRecognition` (no backend call)

**Data displayed:** Transcribed text inserted into the chat input.

---

### 1.36 Language Toggle (English / Spanish)
**What the user sees:** A "EN / ES" pill button in the chat panel header. Toggling it switches the AI response language. When set to Spanish, the entire AI response is generated in Spanish.

**Component:** `ChatPanel.tsx`

**API called:** `POST /api/chat` with `language: "es"` or `"en"`

**Data displayed:** AI response rendered in the selected language.

---

### 1.37 Dark Mode
**What the user sees:** A moon/sun icon button in the sidebar header. Clicking it toggles the app between light and dark color themes. The preference is persisted in `localStorage` and restored on next visit.

**Component:** `page.tsx`

**API called:** None

**Data displayed:** Dark background applied to the full page via Tailwind `dark:` classes.

---

### 1.38 Mobile Navigation
**What the user sees:** On mobile devices, a bottom navigation bar with 4 tabs: Map, Search, Chat, Saved. Tapping each switches the active view. The sidebar becomes a full-screen overlay on mobile when Search or Saved is selected.

**Component:** `page.tsx`

**API called:** None

**Data displayed:** Appropriate view component for each tab.

---

## 2. Backend API Endpoints

### 2.1 Trail Endpoints

**`GET /api/trails/featured`**
- Returns all trails with GPS coordinates from MongoDB
- Params: `limit` (default 10000), `difficulty` (easy/moderate/hard)
- Returns: Array of MapTrail objects with name, difficulty, distance, elevation, lat/lng, manager, review count, TrailBlaze score, wildlife alert status
- Called by: `page.tsx` on load and when difficulty filter changes

**`GET /api/trails`**
- Paginated trail list
- Params: `page`, `page_size`, `difficulty`, `surface`, `dogs`, `manager`
- Returns: `TrailListResponse` with trails array and pagination metadata
- Called by: `api.ts → fetchTrails()`

**`GET /api/trails/search/{name}`**
- Full-text search for trails by name
- Params: `page_size`
- Returns: `TrailListResponse`
- Called by: `api.ts → searchTrails()`

**`GET /api/trails/by-region/{region}`**
- Trails filtered to a named Colorado region
- Params: `difficulty`, `source`, `limit`
- Returns: Array of trail objects
- Called by: `page.tsx → handleRegionClick()`

**`GET /api/trails/nearby`**
- Trails within a radius of a coordinate
- Params: `lat`, `lng`, `radius_miles` (default 5), `limit` (default 5), `exclude_name`
- Returns: Array of nearby trail objects
- Called by: `TrailDetail.tsx` on trail selection

**`GET /api/trails/featured`** (same endpoint, used for map)
- See above

**`GET /api/trails/similar/{trail_name}`**
- FAISS-powered semantic similarity search
- Params: `limit` (default 5)
- Returns: `{ similar_trails: SimilarTrail[] }`
- Called by: `TrailDetail.tsx`

**`GET /api/trails/surprise`**
- Returns a random trail with a tagline
- Params: `difficulty` (optional)
- Returns: `{ trail: TrailReference, tagline: string }`
- Called by: `page.tsx → handleSurpriseMe()`

**`GET /api/trails/best-day/{trail_name}`**
- Predicts the best hiking day in the next 7 days based on weather + crowd score
- Returns: `{ best_date, score, reason, daily_scores }`
- Called by: `TrailDetail.tsx`

**`GET /api/trails/crowd/{trail_name}`**
- Predicts crowd level for today and the next 7 days
- Params: `date` (optional, ISO format)
- Returns: `{ level, score, best_time, weekly_forecast }`
- Called by: `TrailDetail.tsx`

**`GET /api/trails/seasonal/{trail_name}`**
- Returns monthly suitability scores for the full year
- Returns: `{ best_months, worst_months, monthly_scores }`
- Called by: `TrailDetail.tsx`

**`POST /api/trails/narrate`**
- Generates an AI narrative description for a trail
- Body: `{ trail_name, weather_summary, season }`
- Returns: `{ narrative: string }`
- Called by: `TrailDetail.tsx` on every trail selection

---

### 2.2 Chat Endpoint

**`POST /api/chat`**
- Main AI orchestration entry point
- Body: `{ query, session_id (optional), language (en/es) }`
- Returns: `{ answer, route, trails_referenced, weather_context, session_id, quality_check }`
- Called by: `ChatPanel.tsx → sendChat()`
- Internally: Runs the full LangGraph pipeline (Router → Vector → Weather → Synthesizer)

---

### 2.3 Weather Endpoint

**`GET /api/weather`**
- Current weather + 4-day forecast for any GPS coordinate
- Params: `lat`, `lng`, `location` (display name)
- Returns: `{ current, forecast, safety_notes, hiking_advisory }`
- Called by: `TrailDetail.tsx` on trail selection, AI weather agent internally
- External API: Open-Meteo (free, no key)

---

### 2.4 Reviews Endpoints

**`POST /api/reviews`**
- Submit a user review for a trail
- Body: `{ trail_name, rating (1–5), title, body, hike_date, difficulty_felt }`
- Returns: Created review document with ID
- Called by: `TrailDetail.tsx → handleReviewSubmit()`

**`GET /api/reviews/{trail_name}`**
- Fetch reviews for a trail
- Params: `limit` (default 10, max 50), `sort` (newest/oldest)
- Returns: Array of review objects
- Called by: `TrailDetail.tsx` and `TrailCards.tsx`

**`GET /api/reviews/{trail_name}/summary`**
- Aggregated review statistics
- Returns: `{ average_rating, total_reviews, rating_breakdown, difficulty_breakdown, sentiment_summary }`
- Called by: `TrailDetail.tsx` and `TrailCards.tsx`

---

### 2.5 Conditions Endpoints

**`POST /api/conditions/report`**
- Submit a trail condition report
- Body: `{ trail_name, condition, note }`
- Valid conditions: Clear, Muddy, Snow, Icy, Downed Tree, Washed Out
- Returns: Created report document
- Called by: `TrailDetail.tsx → handleConditionSubmit()`

**`GET /api/conditions/recent`**
- Most recent condition reports across all trails
- Params: `limit` (default 15)
- Returns: Array of condition reports sorted by newest first
- Called by: `ConditionsFeed.tsx`

**`GET /api/conditions/{trail_name}`**
- Condition history for a specific trail
- Params: `limit` (default 5)
- Returns: Array of condition reports
- Called by: `TrailDetail.tsx`

---

### 2.6 Geometry Endpoint

**`GET /api/geometry`**
- GPS route coordinates and elevation profile for one or more trails
- Params: `names` (comma-separated trail names)
- Returns: `{ trails: [{ name, coordinates, elevation_profile }], trailheads: [{ name, latitude, longitude }] }`
- Called by: `TrailMap.tsx` and `TrailDetail.tsx`

**`GET /api/geometry/gpx-data`**
- GPX file data for a trail
- Params: `names`
- Returns: `{ gpx, stats, elevation_profile }`
- Called by: `GpxViewerModal.tsx`

---

### 2.7 Isochrone Endpoint

**`GET /api/isochrone`**
- Computes drive-time reachable area polygon
- Params: `lat`, `lng`, `duration_minutes`
- Returns: `{ polygon (GeoJSON), duration_minutes, center, approximate, message }`
- Uses ORS API if key is set, otherwise falls back to radius approximation
- Called by: `page.tsx → handleIsochroneSearch()`

---

### 2.8 Photos Endpoint

**`GET /api/photos`**
- Trail thumbnail photos from Wikimedia Commons
- Params: `name`, `location`
- Returns: `{ trail_name, photos: [{ title, url, thumb_url, description }] }`
- Called by: `TrailDetail.tsx` and `TrailCards.tsx`

---

### 2.9 Itinerary Endpoint

**`POST /api/itineraries/generate`**
- AI-generated multi-day hiking itinerary
- Body: `{ days, difficulty, region, interests }`
- Returns: `{ itinerary: string, days: number }`
- Called by: `ItineraryBuilder.tsx` and `ChatPanel.tsx` (calendar button)

---

### 2.10 NPS Alerts Endpoint

**`GET /api/nps/alerts`**
- Active National Park Service alerts for a park
- Params: `park_code` (default: romo for Rocky Mountain NP)
- Returns: `{ alerts: [{ title, description, category, url }], park_code }`
- Called by: `TrailDetail.tsx` (only for NPS-managed trails)
- Requires: `NPS_API_KEY` in backend environment

---

### 2.11 Sun Times Endpoint

**`GET /api/sun`**
- Sunrise, sunset, solar noon, golden hour for a coordinate
- Params: `lat`, `lng`
- Returns: `{ sunrise, sunset, solar_noon, day_length, golden_hour_start }`
- Called by: `TrailDetail.tsx`
- External API: sunrise-sunset.org (free, no key)

---

### 2.12 Similar Trails Endpoint

**`GET /api/trails/similar/{trail_name}`**
- FAISS embedding search for semantically similar trails
- Params: `limit` (default 5)
- Returns: `{ similar_trails: SimilarTrail[] }`
- Called by: `TrailDetail.tsx`
- Internally: Embeds the target trail description and runs cosine similarity search against the 5,661-trail FAISS index

---

## 3. AI Pipeline — How It Works

### 3.1 State Object
Every request flows through a shared typed state dictionary (`TrailBlazeState`) containing: `user_query`, `chat_history` (last 3 turns), `route`, `retrieved_docs`, `trail_context`, `weather_context`, `source_filter`, `region_filter`, `language`, and `answer`.

### 3.2 LangGraph Nodes (in execution order)

**Node 1 — Router Agent**
Receives the user query and conversation history. First checks for Rocky Mountain National Park keywords (`rmnp`, `estes park`, `bear lake`, `trail ridge`, etc.) — if found, immediately sets route to `national_park` with NPS source filter and Rocky Mountains region filter without any LLM call.

For all other queries, calls GPT-4o-mini with a classification prompt and the last 4 messages of conversation history. Returns one of four routes:
- `trail` — trail recommendations only → go to Vector Agent
- `weather` — weather/conditions only → go to Weather Agent
- `both` — trail + weather → go to Vector Agent, then Weather Agent
- `national_park` — NPS-filtered trail search → go to Vector Agent with source_filter=["NPS"]

**Node 2 — Vector Agent**
Uses the `retrieve_context()` function from `ai/rag/retriever.py` to search the FAISS index of 5,661 Colorado trails. Returns the top-3 most semantically similar trail documents.

If `source_filter` or `region_filter` are set (national park route), it fetches a large candidate pool (top-k × 40, max 300) and filters to matching documents before returning the best 3.

If the user mentioned a location name (e.g. "Boulder", "Rocky Mountains", "Aspen"), the `resolve_location_managers()` function maps the location to the relevant land manager(s) (e.g. Boulder Open Space and Mountain Parks). The query is then stripped of location terms and enriched with a region description before searching, to prevent FAISS from matching trail names instead of the activity type.

If no filtered results are found, a fallback search returns general results with a note prepended to the first document.

**Node 3 — Weather Agent**
Only invoked when route is `weather`, `both`, or `national_park`. Extracts actual GPS coordinates from the retrieved trail documents (prefers the first trail's lat/lng). Falls back to parsing the user's query text if no coords are available.

Calls the Open-Meteo API with the exact coordinates, retrieving:
- Current conditions (temperature, wind, weather code)
- 4-day daily forecast (highs/lows, precipitation, snowfall, wind)

Appends safety alerts (ice, extreme cold, thunderstorms, dangerous winds) to the weather context string.

**Node 4 — Synthesizer Agent**
Receives the combined trail context (formatted document list) and weather context. Builds a message array with:
1. A strict system prompt with 9 rules (no hallucination, use exact facts, weather-aware recommendations, language compliance)
2. The last 6 messages of chat history (3 turns) for multi-turn coherence
3. The current user query plus the retrieved context as a HumanMessage

Calls GPT-4o-mini (temperature=0 for consistency). Returns the final answer as markdown text, along with the list of trail names referenced (extracted from retrieved docs) and the weather context summary.

### 3.3 What RAG Is (and Is Not) in This Project
This project uses **standard vector-similarity RAG** — not HyDE (Hypothetical Document Embeddings). The user's actual query is embedded directly and searched against FAISS. There is no intermediate "generate a hypothetical answer, then embed it" step.

There is also no BM25 keyword index or re-ranker. The pipeline is:
1. Embed user query → cosine similarity search on FAISS → top-3 docs
2. Apply location/source/region filters post-retrieval
3. Format docs as text context → inject into LLM prompt

### 3.4 Supported Intent Types
| Route | Trigger | Agents invoked |
|-------|---------|----------------|
| `trail` | Trail rec questions | Router → Vector → Synthesizer |
| `weather` | Weather-only questions | Router → Weather → Synthesizer |
| `both` | Trail + weather questions | Router → Vector → Weather → Synthesizer |
| `national_park` | RMNP keywords detected | Router → Vector (NPS-filtered) → Weather → Synthesizer |

---

## 4. How Components Connect

```
page.tsx
  ├── TrailMap.tsx
  │     Props: featuredTrails, selectedTrail, highlightedTrails,
  │            onTrailClick, onClusterClick, mapBounds, isochronePolygon
  │     Calls: fetchGeometry() → GET /api/geometry
  │
  ├── TrailCards.tsx
  │     Props: trails, weatherContext, title, onTrailClick,
  │            fitnessProfile, favorites, onToggleFavorite
  │     Calls: fetchPhotos()        → GET /api/photos
  │            fetchReviewSummary() → GET /api/reviews/{trail}/summary
  │
  ├── TrailDetail.tsx
  │     Props: trail, onClose, onTrailClick, isFavorite,
  │            onToggleFavorite, onShare, onCompare, isComparing
  │     Calls: fetchPhotos()            → GET /api/photos
  │            fetchWeather()           → GET /api/weather
  │            fetchGeometry()          → GET /api/geometry
  │            fetchNearbyTrails()      → GET /api/trails/nearby
  │            fetchTrailConditions()   → GET /api/conditions/{name}
  │            submitTrailCondition()   → POST /api/conditions/report
  │            fetchBestDayPrediction() → GET /api/trails/best-day/{name}
  │            fetchCrowdPrediction()   → GET /api/trails/crowd/{name}
  │            fetchSeasonalHeatmap()   → GET /api/trails/seasonal/{name}
  │            fetchReviews()           → GET /api/reviews/{name}
  │            fetchReviewSummary()     → GET /api/reviews/{name}/summary
  │            submitReview()           → POST /api/reviews
  │            fetchNarrative()         → POST /api/trails/narrate
  │            fetchNPSAlerts()         → GET /api/nps/alerts
  │            fetchSunTimes()          → GET /api/sun
  │            fetchSimilarTrails()     → GET /api/trails/similar/{name}
  │            fetchWildlifeNearTrail() → iNaturalist API (direct)
  │            fetchGpxData()           → GET /api/geometry/gpx-data
  │
  ├── ChatPanel.tsx
  │     Props: onTrailsReferenced, sessionId, onSessionCreated
  │     Calls: sendChat()         → POST /api/chat
  │            generateItinerary() → POST /api/itineraries/generate
  │
  ├── TrailComparison.tsx
  │     Props: trails, onRemove, onClose
  │     Calls: None (uses already-loaded trail data)
  │
  ├── ItineraryBuilder.tsx
  │     Props: onClose
  │     Calls: generateItinerary() → POST /api/itineraries/generate
  │
  └── ConditionsFeed.tsx
        Props: onTrailClick
        Calls: fetchRecentConditions() → GET /api/conditions/recent
```

### Backend → Service → External API Map

```
GET /api/trails/featured
  → MongoDB (trails + trail_centroids collections)
  → scoring.calculate_trailblaze_score()
  → ai.services.geography.get_region_for_manager()

GET /api/trails/crowd/{name}
  → services/crowd_predictor.predict_crowd()
  → Open-Meteo API (for forecast day context)

GET /api/trails/seasonal/{name}
  → services/seasonal_analyzer.analyze_seasonal_scores()
  → MongoDB (trail document)

GET /api/trails/similar/{name}
  → ai/rag/retriever.retrieve_context()
  → FAISS index (5,661 trail vectors)

POST /api/chat
  → ai/langgraph/graph.build_graph()
  → Node: router_agent      → OpenAI GPT-4o-mini
  → Node: vector_agent      → FAISS index
  → Node: weather_agent     → Open-Meteo API
  → Node: synthesizer_agent → OpenAI GPT-4o-mini

GET /api/weather
  → Open-Meteo API (free, no key)

GET /api/photos
  → Wikimedia Commons API (free, no key)

GET /api/nps/alerts
  → NPS API (requires NPS_API_KEY)

GET /api/isochrone
  → ORS (OpenRouteService) API if key set, else radius approximation

GET /api/sun
  → sunrise-sunset.org API (free, no key)

GET /api/trails/narrate
  → OpenAI GPT-4o-mini (requires OPENAI_API_KEY)
```

---

## 5. Data Flow — End to End

### A. User Clicks a Trail on the Map

1. User clicks an emerald pin on `TrailMap`
2. `marker.on("click")` fires → calls `onTrailClick(trail)` prop
3. `page.tsx → handleMapPinClick()` sets `selectedTrail` state
4. React re-renders: `TrailDetail` component mounts with the selected trail
5. `TrailDetail` runs 13+ parallel `useEffect` hooks:
   - Fetches photos → sets `photos` state
   - Fetches weather at trail coordinates → sets `weather` state
   - Fetches geometry → sets `elevationData` state
   - Fetches nearby trails → sets `nearbyTrails` state
   - Fetches conditions → sets `conditions` state
   - Fetches best day prediction → sets `bestDay` state
   - Fetches crowd prediction → sets `crowdPrediction` state
   - Fetches seasonal heatmap → sets `seasonalHeatmap` state
   - Fetches reviews (limit 5) → sets `reviews` state
   - Fetches review summary → sets `reviewSummary` state
   - Fetches AI narrative (POST) → sets `narrative` state
   - Fetches sun times → sets `sunTimes` state
   - Fetches similar trails → sets `similarTrails` state
   - Fetches NPS alerts (if NPS trail) → sets `npsAlerts` state
6. `TrailMap` also reacts to `selectedTrail` changing:
   - Removes old selected pin, adds a larger teal animated pin
   - Fetches trail geometry → draws colored polyline with start/end dots and trailhead "P" markers
   - Map pans to center on the trail
7. Panel renders progressively as each fetch resolves

---

### B. User Types in the AI Chat

1. User types a query in `ChatPanel` and presses Enter or the Send button
2. `handleSend()` appends user message to the messages array
3. `sendChat(query, sessionId, language)` calls `POST /api/chat`
4. Backend `chat.py` route receives the request
5. Loads the LangGraph compiled graph (built on startup with FAISS index)
6. Invokes the graph with `TrailBlazeState`:
   ```
   { user_query: "...", chat_history: [...], language: "en" }
   ```
7. **Router Agent** runs: classifies intent, returns route
8. **Vector Agent** runs: FAISS cosine search → top-3 trail documents → formatted context string
9. **Weather Agent** runs (if route includes weather): Open-Meteo API call → weather context
10. **Synthesizer Agent** runs: builds prompt with trail + weather context → GPT-4o-mini response
11. Backend extracts `trails_referenced` from retrieved doc names
12. Returns `{ answer, route, trails_referenced, weather_context, session_id }`
13. `ChatPanel` appends the assistant message to conversation history
14. `onTrailsReferenced()` callback fires in `page.tsx`
15. `highlightedTrails` state updates → `TrailCards` shows "AI Recommendations" section
16. `TrailMap` fetches geometry for all referenced trails → draws colored polylines → auto-fits bounds

---

### C. User Submits a Review

1. User opens TrailDetail, scrolls to Reviews section, clicks "Write a Review"
2. Review form expands (star rating, title, body, hike date, difficulty felt)
3. User fills form and clicks "Submit"
4. `handleReviewSubmit()` calls `submitReview({ trail_name, rating, title, body, hike_date, difficulty_felt })`
5. `POST /api/reviews` → validates rating range (1–5) and difficulty_felt enum
6. MongoDB `reviews` collection: `insert_one(doc)` with UTC timestamp
7. Backend returns the created review document
8. On success: form resets, `fetchReviews()` and `fetchReviewSummary()` re-fetch
9. Updated review list and summary statistics render immediately in the panel

---

### D. User Clicks Surprise Me

1. User clicks the "🎲 Surprise Me!" button in the sidebar
2. `handleSurpriseMe()` sets `surpriseLoading = true`, button shows spinner
3. `fetchSurpriseTrail(filterDifficulty)` calls `GET /api/trails/surprise`
4. Backend selects a random trail from MongoDB filtered by difficulty
5. Generates a short tagline for the trail
6. Returns `{ trail: TrailReference, tagline: string }`
7. `highlightedTrails` state set to `[result.trail]`
8. `weatherContext` set to the tagline (shown as banner in TrailCards)
9. `handleCardClick(result.trail)` called → sets `selectedTrail`
10. TrailDetail panel opens for the surprise trail
11. Map geometry for the trail is fetched and drawn

---

### E. User Sets Drive Time Filter

1. User types "Denver, CO" in the isochrone address input
2. Selects "1 hr" duration button (`isoDuration = 60`)
3. Clicks "Show trails" or presses Enter
4. `handleIsochroneSearch()` runs:
   a. Calls Nominatim `geocode` → returns lat/lng for Denver
   b. Calls `fetchIsochrone(lat, lng, 60)` → `GET /api/isochrone`
   c. Backend calls ORS API (if key set) or computes circular radius approximation
   d. Returns GeoJSON polygon representing the 1-hour drive zone
5. `isoPolygon` state updates
6. `TrailMap` renders the blue-tinted polygon on the map, auto-fits bounds
7. `filteredByIsochrone` computed: uses `pointInPolygon()` ray-casting to test each trail's lat/lng against the polygon ring
8. `sidebarTrails` updates to only show trails inside the polygon
9. Sidebar header shows "Showing N trails within 60 min drive"
10. If ORS key is not set, an amber warning banner shows "Using distance approximation"

---

## 6. External APIs Used

| API | Endpoint | Used For | Component / Service | Key Required | Notes |
|-----|----------|----------|--------------------|--------------|-------|
| **Open-Meteo** | `https://api.open-meteo.com/v1/forecast` | Current weather + 4-day forecast for trail GPS | `weather.py`, `weather_agent` in LangGraph | No | Free, 10,000 calls/day |
| **OpenAI GPT-4o-mini** | `https://api.openai.com/v1/chat/completions` | Chat responses, route classification, AI narrative, itinerary generation | `agents.py`, `narrate.py`, `itineraries.py` | Yes (`OPENAI_API_KEY`) | Paid; ~$0.15 per 1M input tokens |
| **iNaturalist** | `https://api.inaturalist.org/v1/observations` | Wildlife species observed near trail | `api.ts → fetchWildlifeNearTrail()` (frontend direct) | No | Free; 100 req/min |
| **Nominatim (OpenStreetMap)** | `https://nominatim.openstreetmap.org/search` | Address geocoding for isochrone feature | `page.tsx → handleIsochroneSearch()` | No | Free; 1 req/sec limit |
| **OpenRouteService (ORS)** | `https://api.openrouteservice.org/v2/isochrones` | Drive-time polygon calculation | `isochrone.py` | Yes (`ORS_API_KEY`, optional) | Falls back to radius approximation without key |
| **NPS API** | `https://developer.nps.gov/api/v1/alerts` | Active national park safety alerts | `nps.py` | Yes (`NPS_API_KEY`) | Free with registration; 1,000 req/hr |
| **sunrise-sunset.org** | `https://api.sunrise-sunset.org/json` | Sunrise, sunset, day length for trail coordinates | `sun.py` | No | Free, no rate limit published |
| **Wikimedia Commons** | `https://en.wikipedia.org/w/api.php` | Trail thumbnail photos | `photos.py` | No | Free; 500 req/hr recommended |
| **WaymarkedTrails** | `https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png` | Hiking route overlay on map | `TrailMap.tsx` (tile layer) | No | Free tile server |
| **ESRI World Imagery** | `https://server.arcgisonline.com/...` | Satellite map base layer | `TrailMap.tsx` | No | Free for non-commercial use |
| **USGS National Map** | `https://basemap.nationalmap.gov/...` | USGS topographic base layer | `TrailMap.tsx` | No | Free, US government |
| **Stadia Maps (Stamen)** | `https://tiles.stadiamaps.com/...` | 3D terrain hillshade overlay | `TrailMap.tsx` | No | Free tier available |
| **Mapbox** | `https://api.mapbox.com/styles/...` | High-res satellite-streets layer | `TrailMap.tsx` | Yes (`NEXT_PUBLIC_MAPBOX_TOKEN`, optional) | Only rendered if token is present |
| **MongoDB Atlas** | Internal (Motor async driver) | All trail data, reviews, conditions, sessions, centroids | All backend routes | Yes (`MONGO_URI`) | Primary database |

---

*Files read: 20*
*Sections written: 6*
*Document saved: YES*
*Word count: approximately 4,800 words*
