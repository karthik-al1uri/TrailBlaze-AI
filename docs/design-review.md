# Design review (December 2026)

## Summary

The desktop layout works and the trail detail panel is information-rich, but the app has several defects that make core screens unusable or misleading:

1. **On mobile, the map paints over the trail list, the trail detail panel and the route modal**, so tapping Search, Saved or a trail shows only the map. On desktop the same stacking problem hides the "View Route" modal behind the map.
2. **Failures are silent or disguised.** When the backend is down the list just says "0 trails found". When the AI service fails, chat shows a canned trail recommendation as if it were a real answer. A shared trail link opens an empty panel.
3. **Several labels promise things the app doesn't do:** "Avalanche Zones" (generic map lines), "Fire Risk" (every request fails), "Dark mode" (no dark styles exist), "Route style: Out & back" (hardcoded).
4. **Readability:** layer-control text is nearly invisible (1.48:1 contrast), and 113 text styles are below 12 px, many in light gray.

There are 27 findings: 6 high, 12 medium and 9 low severity.

## How this review was done

- **Code:** branch `cleanup/dec-2026` at commit `c075660`, frontend run with `npm run dev`.
- **Backend:** run locally against the Docker MongoDB in `docker-compose.yml`, loaded with:
  - the repository's 1,272 COTREX trails (1,180 appear on the map; the rest have unknown difficulty),
  - 19,103 trail centroids from the public COTREX service,
  - the repo's seed scripts (284 sample reviews, 38 sample condition reports).
- **Browser:** headless Google Chrome driven by Playwright at **1440 × 900** and **390 × 844** (device pixel ratio 2).
- **Automated checks:**
  - axe-core 4.10.2.
  - Scripted probes: tap-target sizes, horizontal overflow, computed colors and z-index, `elementFromPoint` hit tests, and network responses.
- **Screenshots:** in [`docs/design-review/`](design-review/). Desktop images are downscaled to 1200 px wide. The black "N" circle at the bottom left is the Next.js development indicator, not part of the app.
- **Backend-down states:** captured with the API server stopped.

**Not seen with real data.** The root `.env` contains only the placeholder values from `.env.example`, and the local database contains only the COTREX subset, so these screens were reviewed in their fallback or error state only:
- real AI chat answers,
- the AI Preview text,
- "Trails Like This" (similar trails),
- NPS alerts (no NPS-managed trails locally),
- trail photos (no Unsplash cache, so placeholders),
- the OpenRouteService drive-time polygon (a circle approximation was shown),
- the full 5,661-trail production dataset.

**Build:** `npm install` and `npm run build` pass. The only build warning is Node's `DEP0205 module.register()` deprecation, which comes from the toolchain, not app code.

## Findings at a glance

| # | Finding | Severity | Where |
|---|---|---|---|
| H1 | Mobile: map covers the list, the detail panel and modals | High | mobile |
| H2 | "View Route" modal is hidden behind the map (desktop too) | High | detail |
| H3 | Backend failure shows "0 trails found" with no explanation or retry | High | sidebar, map |
| H4 | Chat presents a canned recommendation as a real answer when AI fails | High | chat |
| H5 | Shared trail links open an empty detail panel | High | detail |
| H6 | Opening "Live Trail Conditions" pushes search and the whole list off-screen | High | sidebar |
| M1 | Condition times show as negative ("-238m ago") | Medium | conditions feed |
| M2 | Layer-control labels nearly invisible (1.48:1) | Medium | map |
| M3 | "Avalanche Zones" shows generic map lines, not avalanche data | Medium | map |
| M4 | "Fire Risk" overlay never draws (every request returns HTTP 400) | Medium | map |
| M5 | "Dark mode" toggle changes nothing | Medium | header |
| M6 | Drive-time filter narrows the list but not the map | Medium | sidebar, map |
| M7 | Floating chat button covers detail-panel content; loading toast covers the layer control | Medium | detail |
| M8 | Loading a trail's route takes about 50 s | Medium | map, GPX |
| M9 | Unnamed buttons and map markers for screen readers | Medium | chat, map |
| M10 | Small, low-contrast text throughout | Medium | all |
| M11 | Mobile tap targets mostly below 44 px; some below 24 px | Medium | mobile |
| M12 | Sidebar hierarchy: the trail list starts below seven control groups | Medium | sidebar |
| L1 | Itinerary error shown as a "plan" with a Copy button | Low | itinerary |
| L2 | Developer-facing chat error ("…running on port 8000") | Low | chat |
| L3 | Backend-down detail panel blames missing location data | Low | detail |
| L4 | "Route style: Out & back" is hardcoded for every trail | Low | detail |
| L5 | Chat stacks two headers; full-screen mobile chat hides the bottom navigation | Low | chat |
| L6 | Collapsed mobile layer control is a large white box | Low | mobile map |
| L7 | Inconsistent type scale and accent colors | Low | all |
| L8 | `/gpx-preview` uses a different visual style and isn't linked | Low | GPX page |
| L9 | Console errors from expected "no data" responses | Low | all |

---

## High severity

### H1. Mobile: the map covers the trail list, the detail panel and modals

| Search tab | Trail opened | View Route | Saved tab |
|---|---|---|---|
| ![Search tab](design-review/mobile-02-search-tab-list-hidden.jpg) | ![Detail](design-review/mobile-03-detail-hidden.jpg) | ![Route modal](design-review/mobile-04-view-route-modal-hidden.jpg) | ![Saved](design-review/mobile-06-saved-tab.jpg) |

**What happens:** at 390 px, tapping Search or Saved highlights the tab, but the map stays on screen. Opening a trail shows only the map, with the bottom edge of the detail panel's "Daylight" card peeking out under it. The route modal is also hidden.

**Evidence:**
- Leaflet's map pane carries `.leaflet-pane { z-index: 400 }`, and the map wrapper has `z-index: auto` (measured), so the map joins the page's root stacking context at 400.
- The mobile sidebar is `fixed … z-30` (`src/app/page.tsx:368`) and the detail panel is `fixed … z-40` (`src/components/TrailDetail.tsx:448`), so both sit underneath.
- Leaflet tiles have `pointer-events: none`, so `elementFromPoint` returns the hidden sidebar or detail elements under blank map areas. Taps can therefore hit invisible buttons.
- The 140 × 64 px layer control (z-index 1000) also sits over the hidden header buttons. Scripted taps on "Fitness Profile" and "Plan My Hike" timed out for this reason.

**Fix:** give the map wrapper its own stacking context, for example `className="flex-1 h-full relative z-0 isolate"` on the wrapper in `page.tsx` (around line 623), so Leaflet's internal z-indexes stay inside the map. Then re-test every mobile tab and overlay.

### H2. "View Route" modal is hidden behind the map (desktop too)

![View Route modal behind the map](design-review/desktop-13-view-route-modal-behind-map.jpg)

**What happens:** on desktop, clicking "View Route" dims the sidebar and the detail panel, but the map stays bright on top, and the modal's map, stats and chart are not visible.

**Evidence:**
- `GpxViewerModal` uses `fixed inset-0 z-[9999]` (`src/components/GpxViewerModal.tsx:131`), but it renders inside `TrailDetail`.
- `TrailDetail`'s root is a flex item with `md:z-20`. A flex item with a z-index creates a stacking context even when it is statically positioned, so the modal is capped at 20, below the map pane's 400.

**Fix:** the H1 fix, plus rendering modals through a portal (`createPortal(…, document.body)`) so they never inherit a parent's stacking context.

### H3. Backend failure shows "0 trails found" with no explanation

| Desktop | Mobile |
|---|---|
| ![Backend down: empty list](design-review/desktop-03-backend-down-empty-list.jpg) | ![Backend down: mobile](design-review/mobile-07-backend-down.jpg) |

**What happens:** with the API unreachable, the sidebar says "0 TRAILS FOUND" and the map "0 trails on map". There is no message, no retry, and nothing that distinguishes "server down" from "no matches". The public site is in this state: its trail API returned 502 when checked on 2026-12-19.

**Evidence:**
- `fetchFeaturedTrails(…).catch(() => {})` swallows the error (`src/app/page.tsx:150-154` and `:306-308`).
- There is no loading flag for the initial trail load, so a slow backend also shows "0 trails found" until data arrives (first paint: [desktop-02](design-review/desktop-02-first-paint-loading.jpg)).

**Fix:** track `loading` and `error` states for the trail fetch. Show a skeleton list while loading, and on error a message such as "Can't reach TrailBlaze right now" with a Retry button. Keep "No trails match your filters" for a successful empty result.

### H4. Chat presents a canned recommendation as a real answer

| Desktop | Mobile |
|---|---|
| ![Chat fallback](design-review/desktop-15-chat-fallback-answer.jpg) | ![Chat fallback mobile](design-review/mobile-05-chat.jpg) |

**What happens:** with no working OpenAI key, "Easy hike near Boulder" gets: "I recommend the Royal Arch Trail near Boulder. It's a 3.4-mile moderate hike with 1,400 ft elevation gain…". Nothing tells the user that the AI is unavailable or that this is a fixed reply. It recommends a moderate trail for an "easy" request.

**Evidence:**
- `_MOCK_RESPONSES` in `backend/app/routes/chat.py` is returned whenever the LangGraph pipeline is missing or raises.
- The only signal is `quality_check.status = "mock"`, which the UI doesn't show.

**Fix:** return an explicit "assistant unavailable" response (or HTTP 503), and show it as a system message with a retry, never as a trail recommendation. (Backend part tracked for Phase 3.)

### H5. Shared trail links open an empty detail panel

![Shared link with backend up](design-review/desktop-14-shared-link.jpg)

**What happens:** "Share" copies a `?trail=<name>` link. Opening it, with the backend up and 1,180 trails loaded, shows difficulty "Unknown", dashes for every stat, and "Location data not available — weather cannot be loaded". The same trail opened from its card shows full data ([desktop-10](design-review/desktop-10-detail-top.jpg)).

**Evidence:**
- The deep-link effect sets `setSelectedTrail({ name: trailParam, review_count: 0 })` at mount, before trails load (`src/app/page.tsx:83-88`).
- `TrailDetail` never fetches the trail record by name.

**Fix:** after `featuredTrails` loads, resolve the deep-link name to the full trail (as `handleCardClick` already does), or fetch it by name. Show a loading state until it resolves.

### H6. "Live Trail Conditions" pushes search, filters and the list off-screen

| Feed open | After focusing the search box |
|---|---|
| ![Feed open](design-review/desktop-06-conditions-feed-pushes-list.jpg) | ![Page shifted](design-review/desktop-07-page-shifts-after-focus.jpg) |

**What happens:** expanding the feed grows the sidebar's fixed sections to 1,370 px in a 900 px window. The trail list's height drops to 0, and the search box moves to y = 1,257, off-screen. Scrolling the mouse wheel over the sidebar does nothing. Tabbing to the search box scrolls the whole page up 470 px, leaving a blank band under the map.

**Evidence:** measured `scrollHeight 1370` / `clientHeight 900`, `overflow-y: visible` on the sidebar, list height `0`, and root `scrollTop 470` after focus. The sidebar is `flex-col` (`page.tsx:366-370`) with only the list set to `overflow-y-auto` (`page.tsx:591`).

**Fix:** cap the feed (for example `max-h-64 overflow-y-auto`), or make the whole control stack scroll independently of the map. Also see M12.

---

## Medium severity

### M1. Condition times show as negative ("-238m ago")

![Conditions feed](design-review/desktop-06-conditions-feed-pushes-list.jpg)

**What happens:** recent reports read "-238m ago", "-178m ago" and so on.

**Evidence:**
- The backend stores `datetime.now(timezone.utc)` (`backend/app/routes/conditions.py:42`), but MongoDB returns naive datetimes, so `isoformat()` sends `"reported_at": "2026-12-19T23:41:39.491000"` with no `Z`.
- The browser (America/Denver) parses that as local time, 7 hours in the future.
- `timeAgo()` in `src/components/ConditionsFeed.tsx:16-23` prints negative minutes.
- This affects real reports, not just seeded ones.

**Fix:** serialize timestamps with a UTC offset (tz-aware Motor client, or append `Z`) and clamp negative ages to "just now". Check the review timestamps too.

### M2. Layer-control labels are nearly invisible

![Layer control](design-review/desktop-01-map-and-list.jpg)

**Evidence:**
- `globals.css:151-187` styles `.leaflet-control-layers` as a dark panel (`rgba(15,23,42,0.92)`) with light text (`#cbd5e1`).
- Leaflet's own stylesheet, loaded later from unpkg (`src/app/layout.tsx:18-28`), sets the panel background back to white, but nothing resets the label color.
- Measured: text `rgb(203,213,225)` on `rgb(255,255,255)`, contrast **1.48:1** (WCAG AA needs 4.5:1).

**Fix:** either drop the custom dark colors or make them win, for example `.leaflet-control-layers.leaflet-control-layers-expanded { background: … }`. Then check contrast. Related: L6.

### M3. "Avalanche Zones" shows generic map lines

![Avalanche overlay on](design-review/desktop-08-avalanche-overlay.jpg)

**Evidence:** `TrailMap.tsx:188-191` loads `tiles.stadiamaps.com/tiles/stamen_toner_lines`, a generic road and boundary line layer at 30% opacity; the comment names CAIC but no avalanche source is used. With it on, the map gains faint gray lines and no zones or legend.

**Fix:** remove the overlay, or wire a real Colorado Avalanche Information Center source and add a legend and date. Until then, don't label generic tiles as a safety layer.

### M4. "Fire Risk" overlay never draws

![Fire overlay on](design-review/desktop-09-fire-overlay.jpg)

**Evidence:** `TrailMap.tsx:176-186` creates `L.tileLayer.wms` against an ArcGIS **FeatureServer query** URL, which is not a WMS service. All 25 tile requests captured returned **HTTP 400 (text/html)**, and the map shows nothing. "Fire Risk" and "Crowd Density" also share the 🔥 icon.

**Fix:** fetch the FeatureServer as GeoJSON (`…/query?where=1=1&f=geojson`) into `L.geoJSON` (no new package needed), or remove the overlay. Use a distinct icon for crowd density.

### M5. "Dark mode" toggle changes nothing

![Dark mode toggled](design-review/desktop-19-dark-mode-toggled.jpg)

**Evidence:**
- No component uses a `dark:` class (grep count 0).
- The toggle only adds `dark bg-gray-950` to the root `div` (`page.tsx:364`), which is visible only in the strip under the map.
- Tailwind 4's `dark:` variant follows the OS setting unless the CSS declares a class-based variant, and `globals.css` doesn't.

**Fix:** remove the toggle, or implement dark mode properly: `@custom-variant dark (&:where(.dark, .dark *));` in `globals.css` plus `dark:` styles.

### M6. Drive-time filter narrows the list but not the map

![Drive-time filter](design-review/desktop-18-drive-time-filter.jpg)

**What happens:** the sidebar says "Showing 14 trails within 60 min drive", but the map still shows every cluster and "1180 trails on map".

**Fix:** pass the filtered trails to `TrailMap`, or dim pins outside the polygon, and update the map count. When the polygon is a circle approximation, say "approximate radius" near the shape, not only in the sidebar.

### M7. Floating chat button covers detail content; loading toast covers the layer control

| Detail top | Detail bottom |
|---|---|
| ![Detail top](design-review/desktop-10-detail-top.jpg) | ![Detail bottom](design-review/desktop-12-detail-bottom.jpg) |

**Evidence:**
- The chat button is `fixed bottom-6 right-6 z-[9999]` and stays in place when the detail panel opens (`page.tsx:818-828`).
- `elementFromPoint` inside the panel's lower right returns the button's icon. It covers the Daylight card, review text, the "Out & back" value and part of "View Route".
- The chat panel already shifts with `md:right-[356px]`; the button doesn't.
- The "Loading trail…" toast (`TrailMap.tsx:519`) appears in the top-right corner over the layer control ([desktop-17](design-review/desktop-17-surprise-me.jpg)).

**Fix:**
- Offset or hide the button while a trail is selected, or dock it in the panel header.
- Show route loading inside the map's bottom bar instead of over the controls.

### M8. Loading a trail's route takes about 50 seconds

![GPX preview loading](design-review/desktop-23-gpx-preview-page.jpg)

**Evidence:**
- `GET /api/geometry?names=Mesa%20Trail` took **51.4 s** (measured with curl against the local backend).
- During that time the map shows "Loading trail…" and `/gpx-preview` shows "Loading route…".
- The endpoint queries COTREX and then USGS elevation points live on every request.

**Fix:**
- Backend: cache geometry and elevation per trail, and fetch elevation points concurrently.
- UI: show progress, and let the user keep working (the toast must not block controls; see M7).

### M9. Unnamed controls for screen readers

**Evidence (axe-core):**
- **Critical** `button-name`: the chat panel's close (✕) and send buttons have no accessible name (`page.tsx:674`, `ChatPanel.tsx`).
- **Serious** `aria-command-name`: 28 map markers and clusters on desktop (23 on mobile) are interactive with no accessible name.
- **Moderate:** no `<main>` landmark, no `<h1>` on mobile, and heading levels skip in trail cards.

The header icon buttons are named through `title` and pass.

**Fix:**
- Add `aria-label`s to the icon-only buttons.
- Set `title`/`alt` on Leaflet markers, and name clusters (for example "12 trails").
- Wrap the page content in `<main>`, and use an `<h1>` for the app name.

### M10. Small, low-contrast text throughout

**Evidence:**
- **113** text styles are below 12 px (`text-[10px]` 61, `text-[11px]` 30, `text-[9px]` 21, `text-[8px]` 1), and `text-gray-300`/`text-gray-400` appears 99 times.
- axe measured **2.48:1** for 10 px timestamps in the detail panel (`#99a1af` on `#f9fafb`) and **2.6:1** for the mobile bottom-nav labels.
- The conditions feed's 9 px `text-gray-300` times are lighter still (`ConditionsFeed.tsx:88`).
- See the section labels ("BROWSE BY REGION", "WITHIN DRIVE TIME") in [desktop-01](design-review/desktop-01-map-and-list.jpg).

**Fix:** set a minimum of 12 px for supporting text and 11 px only for badges, and use gray-500/600 (or darker) for text on white.

### M11. Mobile tap targets

**Evidence (390 px, measured):**

| Screen | Controls under 44 px | Controls under 24 px |
|---|---|---|
| Map tab | 18 of 29 | 1 |
| Search overlay | 46 of 57 | 4 |
| Detail | 42 of 47 | 4 |

Examples below 24 px: the save-trail heart (18 × 18), "Sort by Score" (86 × 21), and the Leaflet attribution link (51 × 14).

**Fix:** at least 44 × 44 px hit areas for primary actions (hearts, filters, region chips, chat buttons; padding is enough), and never below 24 px (WCAG 2.2 AA, 2.5.8).

### M12. Sidebar hierarchy: the trail list starts below seven control groups

![Map and list](design-review/desktop-01-map-and-list.jpg)

**What happens:** above the list come the header, Saved and region chips, the conditions feed toggle, a large purple-gradient "Surprise Me!" button, the drive-time block, search, difficulty pills, and two count rows. The first trail card starts at about y = 640 of 900, and search, the most common action, is in the sixth group. The strongest color on the page is the Surprise Me gradient, not search or the results.

**Fix:**
- Put search and filters at the top and the results directly below.
- Move drive time, Surprise Me and the conditions feed into a collapsible "Explore" section or a tab.
- Use one primary accent color.

---

## Low severity

### L1. Itinerary error shown as a plan

![Itinerary error](design-review/desktop-16-itinerary-error.jpg)

"Unable to generate itinerary at this time." appears under the heading "Your 3-Day Colorado Hike Plan" with a **Copy** button (`ItineraryBuilder.tsx`).

**Fix:** use an error style with a retry, and hide Copy.

### L2. Developer-facing chat error

![Chat error with backend down](design-review/desktop-04-backend-down-chat-error.jpg)

"Sorry, I had trouble connecting. Make sure the backend server is running on port 8000." is shown to end users.

**Fix:** use user-facing wording ("The assistant is offline right now. Try again in a minute.") with a retry.

### L3. Backend-down detail panel blames missing location

![Detail with backend down](design-review/desktop-05-backend-down-detail.jpg)

With the API down, the panel says "Location data not available — weather cannot be loaded" and still offers condition-report buttons.

**Fix:** distinguish network errors from missing data, and disable submit actions while offline.

### L4. "Route style: Out & back" is hardcoded

Every trail shows "Out & back" (`TrailDetail.tsx:1420`), including loops; see [desktop-12](design-review/desktop-12-detail-bottom.jpg).

**Fix:** remove the row, or derive it from data.

### L5. Chat stacks two headers; mobile chat hides the bottom navigation

The chat wrapper adds an "AI Trail Assistant" bar (`page.tsx:670-677`) above ChatPanel's own "TrailBlaze AI / Colorado Trail Guide" header ([desktop-15](design-review/desktop-15-chat-fallback-answer.jpg), [mobile-05](design-review/mobile-05-chat.jpg)). On mobile the full-screen chat (`z-[9999]`) covers the bottom navigation (`z-[9998]`, measured with `elementFromPoint`), leaving an empty `pb-14` band under the input; the only way out is ✕.

**Fix:** use one header, and keep the bottom navigation visible above the chat on mobile.

### L6. Collapsed mobile layer control is a large white box

![Mobile map](design-review/mobile-01-map-tab.jpg)

The collapsed control measures 140 × 64 px (white) around a 44 × 44 px dark toggle. Same root cause as M2. The "1180 trails on map" pill also overlaps the Leaflet attribution.

### L7. Inconsistent type scale and accent colors

- **Type:** 9 arbitrary pixel sizes (8, 9, 10, 11, 12, 13, 14, 16, 18 px; 125 uses) alongside Tailwind's `text-xs`/`sm`/`base`/`lg`/`2xl`.
- **Color:** 12 accent families appear in background, text, gradient and border classes (emerald 94, amber 55, red 43, green 36, blue 28, indigo 15, orange 7, sky 6, cyan 4, violet 3, purple 3, yellow 1). Emerald and green are both used as the brand green.
- `globals.css` defines brand tokens (`--color-primary` and others) that the components don't use.

**Fix:** a small type scale (12/14/16/20/24) and a token-based palette (one brand color plus semantic success, warning and danger).

### L8. `/gpx-preview` looks like a different product

![GPX preview](design-review/desktop-23-gpx-preview-page.jpg)

The page is dark slate with its own button style, while the app is light. Nothing in the app links to it (see the architecture doc), yet it holds the only "Download GPX" button.

**Fix:** move the download into the View Route modal (once H2 is fixed) and remove or restyle this page.

### L9. Console errors from expected "no data" cases

The browser console logged 53 errors while browsing. Most come from expected cases:
- `GET /api/reviews/<trail>/summary` returns **404** for trails without reviews (requested for the first 10 cards in the list).
- `/api/trails/similar/<trail>` returns **502** when the AI service is unavailable.

**Fix:** return 200 with empty data for "no reviews", and handle the similar-trails failure quietly.

---

## Checks that passed

- No horizontal page overflow at 390 px: `scrollWidth` equals `clientWidth` (390) on the map, search and detail screens. The trail-card carousel scrolls horizontally inside its own container by design.
- Keyboard focus is visible: Tab moves through the header buttons, Saved and the region chips with the browser's focus ring ([desktop-20](design-review/desktop-20-keyboard-focus.jpg)).
- The fitness panel ([desktop-21](design-review/desktop-21-fitness-panel.jpg)), itinerary form ([desktop-22](design-review/desktop-22-itinerary-modal.jpg)) and Surprise Me ([desktop-17](design-review/desktop-17-surprise-me.jpg)) open and lay out correctly on desktop.
- With the backend up, the detail panel's weather, daylight, crowd, seasonal and review sections render clearly ([desktop-10](design-review/desktop-10-detail-top.jpg), [desktop-11](design-review/desktop-11-detail-reviews.jpg)).
