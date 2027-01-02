import { test, expect, type Page } from "./fixtures";
import { BOULDER, expectSameCount, isMobile, listCount, mapCount, miles, realTrails, searchAndWait, settle, type ApiTrail } from "./helpers";
import { stubTiles } from "./mocks";

// Explore (Stage 3.5): the search-first home, the search outcomes, pins and preview cards.
// Real backend for trails and route previews. Only Nominatim and /api/isochrone are mocked (drive time);
// tiles are stubbed so no traffic leaves the machine.

const PLACEHOLDER = "Search trails, towns, or 'easy dog-friendly near Boulder'";

async function open(page: Page) {
  await stubTiles(page);
  await page.goto("/");
  await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
}

type LeafletMap = {
  setView(center: number[], zoom: number, options: object): void;
  getMaxZoom(): number;
};

/** Leaflet exports window.L; capture the map instance the first time it reports its zoom, then return a handle to it. */
async function grabMap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
    const proto = w.L.Map.prototype;
    const orig = proto.getZoom;
    proto.getZoom = function (this: unknown) {
      w.__map = this;
      return orig.call(this as never);
    };
  });
  // dispatchEvent: on a phone the sheet covers the buttons, and this one only needs the map to report its zoom.
  await page.locator(".leaflet-control-zoom-in").dispatchEvent("click");
  // Wait for the zoom-in animation to finish, or it would override the next setView.
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean } }).__map;
    return !!m && !m._animatingZoom;
  });
}

async function setView(page: Page, lat: number, lng: number, zoom: number | "max") {
  // A search flies the map; let that animation end first or it would override this view.
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean; _panAnim?: { _inProgress?: boolean } } }).__map;
    return !!m && !m._animatingZoom && !m._panAnim?._inProgress && !document.querySelector('[data-testid="trail-map"][data-moving]');
  });
  await page.waitForTimeout(500);
  await page.evaluate(
    ([la, ln, z]) => {
      const m = (window as unknown as { __map: LeafletMap }).__map;
      m.setView([la as number, ln as number], z === "max" ? m.getMaxZoom() : (z as number), { animate: false });
    },
    [lat, lng, zoom] as const,
  );
}

async function openExploreMore(page: Page) {
  const details = page.getByTestId("explore-more");
  await details.scrollIntoViewIfNeeded();
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator("summary").click();
}

/** Trails the pin layer holds, in view or not (an invisible hook: the app never shows this number). */
const pinCount = (page: Page) => mapCount(page);

/** The pin layer settles a moment after the result card shows: poll the hook instead of reading it once. */
const expectPins = (page: Page, n: number) => expect.poll(() => pinCount(page), { timeout: 10_000 }).toBe(n);

/** Request log for this app's own /api/* calls. */
function trackApi(page: Page) {
  const calls: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/api/")) calls.push(u.pathname + u.search);
  });
  return { calls, count: (re: RegExp) => calls.filter((c) => re.test(c)).length };
}

/**
 * A card on screen whose trail has a spot of its own on the map (one trail of that name, nothing else
 * within about 200 m), so its pin is a single pin at max zoom and not part of a cluster.
 */
async function lonePin(page: Page, trails: ApiTrail[]) {
  const names = (await page.getByTestId("trail-card").evaluateAll((els) => els.slice(0, 15).map((el) => el.querySelector("h3")?.textContent ?? ""))).map((n) => n.trim());
  for (const name of names) {
    const same = trails.filter((x) => x.name === name);
    if (same.length !== 1) continue;
    const t = same[0];
    const crowded = trails.some((o) => o !== t && Math.abs(o.lat - t.lat) < 0.002 && Math.abs(o.lng - t.lng) < 0.002);
    if (!crowded) return { name, t };
  }
  return null;
}

const pinFor = (page: Page, name: string) =>
  page.locator(`.leaflet-marker-icon.custom-trail-icon[aria-label^="${name.replace(/"/g, '\\"')},"]`).first();

test.describe("explore home", () => {
  test("@ci the home: the spec's search box, chips, region cards and a featured row; nothing drawn on the map", async ({ page }) => {
    const api = trackApi(page);
    await open(page);
    await expect(page.getByTestId("explore-search")).toHaveAttribute("placeholder", PLACEHOLDER);
    for (const label of ["Near me", "Easy", "Dog-friendly", "Under 5 mi", "Waterfalls", "Popular"]) {
      await expect(page.getByTestId("quick-chips").getByRole("button", { name: label, exact: true })).toBeVisible();
    }
    await expect(page.getByTestId("region-card").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Featured trails", level: 3 })).toBeVisible();
    await expect(page.getByTestId("featured").getByTestId("trail-card").first()).toBeVisible({ timeout: 20_000 });
    // Home draws no pins: the map says so, in words.
    await expect(page.getByTestId("map-count")).toHaveText("Search to see trails on the map");
    await expect(page.locator(".custom-trail-icon")).toHaveCount(0);
    await expect(page.getByTestId("map-legend")).toHaveCount(0);
    // Route pictures for the whole row came from ONE request, at most 12 ids.
    await expect.poll(() => api.count(/\/api\/geometry\/previews/)).toBe(1);
    const req = api.calls.find((c) => c.includes("/api/geometry/previews"))!;
    const ids = (new URL(req, "http://x").searchParams.get("ids") ?? "").split(",");
    expect(ids.length).toBeLessThanOrEqual(12);
    expect(api.count(/\/api\/geometry(\?|$)/)).toBe(0);
  });

  test("@ci region cards show a name and a blurb, never a number; one opens its trails, list and map in sync", async ({ page }) => {
    await open(page);
    const cards = page.getByTestId("region-card");
    expect(await cards.count()).toBeGreaterThanOrEqual(6);
    for (const text of await cards.allTextContents()) expect(text).not.toMatch(/\d/);
    const target = cards.filter({ hasText: "Front Range" });
    await target.click();
    await expect(page.getByTestId("results-title")).toHaveText("Trails in Front Range");
    expect(await expectSameCount(page)).toBeGreaterThan(0);
  });

  test("no source label anywhere in the results: no OpenStreetMap, USFS, COTREX or NPS per trail", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy");
    const text = (await page.getByTestId("trail-list").textContent()) ?? "";
    expect(text).not.toMatch(/OpenStreetMap|USFS|COTREX|\bNPS\b|National Forest|\bNF\b/i);
  });
});

test.describe("explore search", () => {
  test("@ci a specific trail (typo allowed): only that trail on the map, its card open, suggestions apart", async ({ page }, testInfo) => {
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "Mesa Trial");
    await expect(page.getByTestId("result-trail")).toBeVisible();
    await expect(page.getByTestId("result-trail").getByRole("heading", { name: "Mesa Trail" })).toBeVisible();
    // The preview card is open with name, difficulty, length, score and the route picture.
    const card = page.getByTestId("pin-card");
    await expect(card).toBeVisible();
    await expect(page.getByTestId("pin-card-title")).toHaveText("Mesa Trail");
    await expect(card.getByTestId("difficulty-badge")).toHaveText("Easy");
    // The card shows the trail's own length, as the API sends it (the mapped length can differ from the listed one on
    // the full database; the CI seed has 0.7 mi), formatted like the app does: one decimal.
    const ref = await card.getAttribute("data-ref");
    const own = (await realTrails(page)).find((t) => t.trail_id === ref);
    expect(typeof own?.length_miles, "Mesa Trail has a length in /api/trails/featured").toBe("number");
    await expect(card).toContainText(`${own!.length_miles!.toFixed(1)} mi`);
    await expect(card.getByTestId("score-ring")).toBeVisible();
    // The little route picture is on the desktop card only: on a phone the card is compact so the real route stays readable above the sheet.
    if (testInfo.project.name !== "mobile") {
      await expect(card.getByTestId("route-preview").or(card.getByTestId("route-preview-empty"))).toBeVisible();
    }
    await expect(card.getByTestId("pin-card-view")).toBeVisible();
    // The map holds exactly one pin, and its route is drawn.
    await expectPins(page, 1);
    await expect(page.locator(".route-line").first()).toBeAttached({ timeout: 20_000 });
    // Suggestions load after the result and are not on the map.
    await expect(page.getByTestId("suggestions")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("heading", { name: "Suggested nearby" })).toBeVisible();
    await expectPins(page, 1);
  });

  test("a specific trail: 3 to 6 similar trails nearby, drawn on the map only when asked", async ({ page }) => {
    await open(page);
    const trails = await realTrails(page);
    test.skip(trails.length < 1000, "needs the full trail database");
    await grabMap(page);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("result-trail")).toBeVisible();
    await expect(page.getByTestId("suggestions-list")).toBeVisible({ timeout: 20_000 });
    const rows = page.getByTestId("suggestions-list").getByTestId("trail-card");
    const n = await rows.count();
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(6);
    expect(await pinCount(page)).toBe(1);
    await page.getByTestId("suggestions-on-map").scrollIntoViewIfNeeded();
    await page.getByTestId("suggestions-on-map").click();
    await expect.poll(() => pinCount(page)).toBe(1 + n);
    await expect(page.getByTestId("suggestions-on-map")).toHaveText("Hide suggestions on map");
    await page.getByTestId("suggestions-on-map").click();
    await expect.poll(() => pinCount(page)).toBe(1);
  });

  test("@ci trails that share a name: Which one? with area and length; picking one opens it", async ({ page }) => {
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "Cottonwood Trail");
    const which = page.getByTestId("which-one");
    await expect(which.getByRole("heading", { name: "Which one?" })).toBeVisible();
    const rows = which.getByTestId("trail-card");
    const n = await rows.count();
    expect(n).toBeGreaterThanOrEqual(2);
    for (const text of await rows.allTextContents()) expect(text).toMatch(/\d+\.\d mi|Length not listed/);
    // Only the trails of that name are on the map.
    await expect.poll(() => pinCount(page)).toBeLessThanOrEqual(n);
    await rows.first().getByRole("button").first().click();
    await expect(page.getByTestId("result-trail")).toBeVisible();
    await expect(page.getByTestId("pin-card")).toBeVisible();
    expect(await pinCount(page)).toBeLessThanOrEqual(1);
  });

  test("@ci a place: only trails within 15 miles of it, list and map in sync", async ({ page }) => {
    await open(page);
    const trails = await realTrails(page);
    const expected = trails.filter((t) => miles(BOULDER, t) <= 15).length;
    test.skip(expected === 0, "no trails near Boulder in this database");
    await grabMap(page);
    await searchAndWait(page, "Boulder");
    await expect(page.getByTestId("results-title")).toContainText("Boulder");
    expect(await expectSameCount(page)).toBe(expected);
    expect(await pinCount(page)).toBe(expected);
    // "in Boulder, CO" says the same thing.
    await searchAndWait(page, "trails in Boulder, CO");
    expect(await expectSameCount(page)).toBe(expected);
  });

  test("a place with filters narrows to what matches, and nothing else", async ({ page }) => {
    await open(page);
    const trails = await realTrails(page);
    const dogs = (d?: string) => (d ?? "").startsWith("yes") || d === "yea" || (d ?? "").includes("leash");
    const expected = trails.filter(
      (t) => miles(BOULDER, t) <= 15 && t.difficulty === "easy" && dogs(t.dogs) && (t.length_miles ?? 99) < 5,
    ).length;
    await searchAndWait(page, "easy dog-friendly under 5 mi near Boulder");
    if (expected === 0) {
      await expect(page.getByTestId("no-match")).toBeVisible();
      return;
    }
    expect(await expectSameCount(page)).toBe(expected);
    for (const label of ["Easy", "Dogs allowed", "Under 5 mi", "Near Boulder"]) {
      await expect(page.getByTestId("filter-row").getByRole("button", { name: `Remove filter: ${label}` })).toBeVisible();
    }
    const badges = await page.getByTestId("trail-list").getByTestId("difficulty-badge").allTextContents();
    expect(badges.length).toBeGreaterThan(0);
    expect(new Set(badges)).toEqual(new Set(["Easy"]));
    // Removing a filter runs the rest again.
    await page.getByRole("button", { name: "Remove filter: Dogs allowed" }).click();
    await expect.poll(() => listCount(page)).toBeGreaterThanOrEqual(expected);
    await expect(page.getByRole("button", { name: "Remove filter: Dogs allowed" })).toHaveCount(0);
  });

  test("@ci filters only: the matching trails in the map area, list and map in sync", async ({ page }, testInfo) => {
    await open(page);
    const trails = await realTrails(page);
    const dogs = (d?: string) => (d ?? "").startsWith("yes") || d === "yea" || (d ?? "").includes("leash");
    await searchAndWait(page, "easy dog-friendly under 5 mi");
    const shown = await expectSameCount(page);
    expect(shown).toBeGreaterThan(0);
    if (testInfo.project.name === "desktop") {
      // The desktop map shows all of Colorado, so the area holds every match.
      expect(shown).toBe(trails.filter((t) => t.difficulty === "easy" && dogs(t.dogs) && (t.length_miles ?? 99) < 5).length);
    }
    const badges = await page.getByTestId("trail-list").getByTestId("difficulty-badge").allTextContents();
    expect(new Set(badges)).toEqual(new Set(["Easy"]));
  });

  test("@ci a trail search, then a filters-only search: list and map describe the same area, also once the sheet has settled", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy hikes near boulder");
    await expectSameCount(page);
    await searchAndWait(page, "mesa trial");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    // Let the map finish framing Mesa Trail before the next search. The card appears at once, but the
    // route (and the fly to it) arrives later; a filters-only search keeps whatever view the map has,
    // so searching before that left the map statewide (where every pin is a cluster) in about 1 run in 10,
    // and zoomed in on Mesa (single pins) in the rest.
    await expect.poll(() => page.locator(".leaflet-overlay-pane path.route-selected").count(), { timeout: 20_000 }).toBeGreaterThan(0);
    await expect(page.locator('[data-testid="trail-map"][data-moving]')).toHaveCount(0);
    await searchAndWait(page, "dog friendly under 5 mi");
    const shown = await expectSameCount(page);
    expect(shown).toBeGreaterThan(0);
    // The stale re-fly used to start about 320 ms after the result and last 500 ms: wait it out, twice.
    for (let i = 0; i < 2; i++) {
      await page.waitForTimeout(1200);
      await expect(page.locator('[data-testid="trail-map"][data-moving]')).toHaveCount(0);
    }
    await expectSameCount(page, shown);
    // Every pin the map holds is a result: the markers on screen are for the listed trails, and there are some.
    const seen = () =>
      page.evaluate(() => {
        const box = document.querySelector('[data-testid="trail-map"]')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon.custom-trail-icon")].filter((el) => {
          const r = el.getBoundingClientRect();
          return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom;
        }).length;
      });
    await expect.poll(seen, { message: "the map shows pins for the filtered list", timeout: 10_000 }).toBeGreaterThan(0);
  });

  test("@ci a specific trail: its route is readable and clear of the panel, sheet, card and controls", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "mesa trial");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    // Only the selected trail's route (class route-selected), not the neighbouring trails' lines.
    const lines = page.locator(".leaflet-overlay-pane path.route-selected");
    await expect.poll(() => lines.count(), { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1500); // the fit, the sheet and the card have settled
    await expect(page.locator('[data-testid="trail-map"][data-moving]')).toHaveCount(0);
    const covers = await Promise.all(["app-panel", "pin-card"].map(async (id) => (await page.getByTestId(id).boundingBox())!));
    const vp = page.viewportSize()!;
    // A trail drawn in two far-apart pieces frames its main piece: the pieces on screen are the framed route.
    const boxes = (
      await lines.evaluateAll((els) =>
        els.map((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
        }),
      )
    ).filter((b) => b.right > 0 && b.x < vp.width && b.bottom > 0 && b.y < vp.height);
    expect(boxes.length).toBeGreaterThan(0);
    const route = {
      x: Math.min(...boxes.map((b) => b.x)),
      y: Math.min(...boxes.map((b) => b.y)),
      right: Math.max(...boxes.map((b) => b.right)),
      bottom: Math.max(...boxes.map((b) => b.bottom)),
    };
    expect(route.x).toBeGreaterThanOrEqual(0);
    expect(route.y).toBeGreaterThanOrEqual(0);
    expect(route.right).toBeLessThanOrEqual(vp.width);
    expect(route.bottom).toBeLessThanOrEqual(vp.height);
    const larger = Math.max(route.right - route.x, route.bottom - route.y);
    expect(larger, `the route is ${Math.round(larger)} px across: too small to read`).toBeGreaterThanOrEqual(100);
    for (const c of covers) {
      const overlaps = route.x < c.x + c.width && route.right > c.x && route.y < c.y + c.height && route.bottom > c.y;
      expect(overlaps, `the route ${JSON.stringify(route)} is under a panel or card at ${JSON.stringify(c)}`).toBe(false);
    }
    // Not under the map controls (layers and zoom buttons, top right) or the attribution strip.
    for (const sel of [".trail-map-controls", ".leaflet-control-zoom"]) {
      const c = await page.locator(sel).first().boundingBox();
      if (!c) continue;
      const overlaps = route.x < c.x + c.width && route.right > c.x && route.y < c.y + c.height && route.bottom > c.y;
      expect(overlaps, `the route ${JSON.stringify(route)} is under ${sel} at ${JSON.stringify(c)}`).toBe(false);
    }
  });

  test("waterfalls: only trails that say so in their name or summary", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "waterfalls");
    const names = await page
      .getByTestId("trail-card")
      .evaluateAll((els) => els.map((el) => el.querySelector("h3")?.textContent ?? ""));
    test.skip(names.length === 0, "no waterfall trails in this database");
    for (const n of names) expect(n).toMatch(/falls?|waterfall/i);
  });

  test("@ci no match: said plainly, close spellings offered, nothing unrelated on the list or map", async ({ page }) => {
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "Mesa Trailx Qqq");
    await expect(page.getByTestId("no-match")).toBeVisible();
    await expect(page.getByTestId("no-match-message")).toContainText("No trail or place matches");
    await expect(page.getByTestId("results-count")).toHaveText("No matches");
    expect(await page.getByTestId("spelling").count()).toBeLessThanOrEqual(3);
    // The result list and the map are empty: the cards below are only suggestions.
    await expect(page.getByTestId("trail-list")).toHaveCount(0);
    expect(await pinCount(page)).toBe(0);
    await expect(page.getByRole("heading", { name: "Popular trails" })).toBeVisible({ timeout: 20_000 });
    // A spelling runs as a search.
    if ((await page.getByTestId("spelling").count()) > 0) {
      const first = page.getByTestId("spelling").first();
      const label = ((await first.textContent()) ?? "").trim();
      await first.click();
      await expect(page.getByTestId("explore-search")).toHaveValue(label);
    }
  });

  test("@ci no match for a misspelled town offers the town", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "Steemboat Springs");
    await expect(page.getByTestId("no-match")).toBeVisible();
    await expect(page.getByTestId("spelling").filter({ hasText: "Steamboat Springs" }).first()).toBeVisible();
    await page.getByTestId("spelling").filter({ hasText: "Steamboat Springs" }).first().click();
    await expect(page.getByTestId("results-title")).toContainText("Steamboat Springs");
  });

  test("an unknown place after 'near' says so", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy near Zzzzzzz");
    await expect(page.getByTestId("no-match-message")).toContainText("No place called");
  });

  test("@ci Near me denied: an honest message, no trails shown as if they were near", async ({ page, context }) => {
    await context.clearPermissions();
    await context.addInitScript(() => {
      // Chrome without a prompt answers PERMISSION_DENIED; pin that down so the test never waits on a prompt.
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition: (_ok: unknown, err: (e: { code: number; PERMISSION_DENIED: number }) => void) =>
            err({ code: 1, PERMISSION_DENIED: 1 }),
        },
      });
    });
    await open(page);
    await page.getByTestId("quick-near-me").click();
    await expect(page.getByTestId("no-match")).toBeVisible();
    await expect(page.getByTestId("no-match-message")).toContainText("Location is turned off");
    await expect(page.getByTestId("trail-list")).toHaveCount(0);
    expect(await pinCount(page)).toBe(0);
    await expect(page.getByTestId("suggestions")).toHaveCount(0);
  });

  test("Near me allowed: trails within 15 miles of where the browser says you are", async ({ page, context }) => {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation({ latitude: BOULDER.lat, longitude: BOULDER.lng });
    await open(page);
    const trails = await realTrails(page);
    const expected = trails.filter((t) => miles(BOULDER, t) <= 15).length;
    test.skip(expected === 0, "no trails near Boulder in this database");
    await page.getByTestId("quick-near-me").click();
    await expect(page.getByTestId("results-title")).toContainText("near you");
    expect(await expectSameCount(page)).toBe(expected);
  });

  test("the chips run normal searches", async ({ page }) => {
    await open(page);
    await page.getByTestId("quick-easy").click();
    await expect(page.getByTestId("explore-search")).toHaveValue("easy");
    await expect(page.getByTestId("results-title")).toContainText("Easy trails");
    await page.getByTestId("explore-clear").click();
    await expect(page.getByTestId("explore-home")).toBeVisible();
    await expect(page.getByTestId("explore-search")).toHaveValue("");
    await page.getByTestId("quick-popular").click();
    await expect(page.getByTestId("results-title")).toContainText("opular");
    await expectSameCount(page);
  });
});

test.describe("explore map", () => {
  test("pins are colored by difficulty with a Difficulty chip, and have accessible names", async ({ page }, testInfo) => {
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "easy");
    // On a phone the list sheet covers the map: lower it to see the chip.
    if (isMobile(testInfo)) await page.getByTestId("view-map").click();
    await expect(page.getByTestId("legend-chip")).toHaveText("Difficulty");
    await page.getByTestId("legend-chip").click();
    for (const label of ["Easy", "Moderate", "Hard", "Unrated"]) await expect(page.getByTestId("legend-list")).toContainText(label);
    await expect(page.locator(".leaflet-marker-icon").first()).toBeAttached({ timeout: 20_000 });
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon")]
        .filter((el) => !(el.getAttribute("aria-label") || el.title || "").trim()).length,
    );
    expect(unnamed).toBe(0);
    // The pin layer holds exactly the list.
    expect(await pinCount(page)).toBe(await listCount(page));
  });

  test("@ci tapping a pin opens its preview card; View trail opens the trail", async ({ page }, testInfo) => {
    await open(page);
    const trails = await realTrails(page);
    await grabMap(page);
    await searchAndWait(page, "Estes Park");
    await expect(page.getByTestId("trail-card").first()).toBeVisible();
    const lone = await lonePin(page, trails);
    test.skip(!lone, "no trail with a spot of its own among the first results");
    const { name, t } = lone!;
    await setView(page, t.lat, t.lng, "max");
    const pin = pinFor(page, name);
    await expect(pin).toBeAttached({ timeout: 15_000 });
    await expect(page.getByTestId("pin-card")).toHaveCount(0);
    // On a phone the pins are tapped in the Map view (the list sheet covers them).
    if (testInfo.project.name === "mobile") await page.getByTestId("view-map").click();
    await pin.dispatchEvent("click");
    await expect(page.getByTestId("pin-card-title")).toHaveText(name);
    await expect(page.getByTestId("pin-card").getByTestId("score-ring")).toBeVisible();
    // The detail has not opened yet.
    await expect(page.getByTestId("trail-detail")).toHaveCount(0);
    await page.getByTestId("pin-card-view").click();
    await expect(page.getByTestId("trail-detail")).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText(name);
    // Back: the detail closes and the card is there again.
    await page.getByTestId("detail-back").first().click();
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await page.getByTestId("pin-card-close").click();
    await expect(page.getByTestId("pin-card")).toHaveCount(0);
  });

  test("list hover marks the pin and pin hover marks the row", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "hover is a pointer thing");
    await open(page);
    const trails = await realTrails(page);
    await grabMap(page);
    await searchAndWait(page, "Estes Park");
    const lone = await lonePin(page, trails);
    test.skip(!lone, "no trail with a spot of its own among the first results");
    const { name, t } = lone!;
    const row = page.getByTestId("trail-card").filter({ has: page.getByRole("heading", { name, exact: true }) }).first();
    await setView(page, t.lat, t.lng, "max");
    const pin = pinFor(page, name);
    await expect(pin).toBeAttached({ timeout: 15_000 });
    // Row -> pin: the hovered row's pin grows and gets a ring.
    await row.hover();
    await expect(row).toHaveAttribute("data-highlighted", "true");
    await expect(page.locator(".pin.is-hot")).toHaveCount(1);
    await page.mouse.move(900, 20);
    await expect(page.locator(".pin.is-hot")).toHaveCount(0);
    // Pin -> row.
    await pin.dispatchEvent("mouseover");
    await expect(row).toHaveAttribute("data-highlighted", "true");
    await pin.dispatchEvent("mouseout");
    await expect(row).not.toHaveAttribute("data-highlighted", "true");
  });

  test("Search this area appears when the map is moved, and searches what is shown", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "dragging the map is checked on desktop");
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "easy");
    await expect(page.getByTestId("search-this-area")).toHaveCount(0);
    const before = await listCount(page);
    await setView(page, BOULDER.lat, BOULDER.lng, 10);
    await expect(page.getByTestId("search-this-area")).toHaveCount(0); // not moved by the user
    await page.mouse.move(900, 450);
    await page.mouse.down();
    await page.mouse.move(1000, 480, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId("search-this-area")).toBeVisible();
    await page.getByTestId("search-this-area").click();
    await expect(page.getByTestId("search-this-area")).toHaveCount(0);
    await expect.poll(() => listCount(page)).toBeLessThan(before);
    await expectSameCount(page);
  });

  test("tapping a spot where several trails share one point lists those trails", async ({ page }) => {
    await open(page);
    await grabMap(page);
    await searchAndWait(page, "easy");
    const trails = await realTrails(page);
    const seen = new Map<string, number>();
    for (const t of trails.filter((x) => x.difficulty === "easy")) seen.set(`${t.lat},${t.lng}`, (seen.get(`${t.lat},${t.lng}`) ?? 0) + 1);
    const stack = [...seen.entries()].find(([, n]) => n >= 2);
    test.skip(!stack, "no two easy trails share a point in this database");
    const [lat, lng] = (stack as [string, number])[0].split(",").map(Number);
    await setView(page, lat, lng, "max");
    const cluster = page.locator(".leaflet-marker-icon.is-stack").first();
    await expect(cluster).toBeAttached({ timeout: 15_000 });
    await cluster.dispatchEvent("click");
    await expect(page.getByTestId("scope-chip")).toContainText("in this area");
    expect(await expectSameCount(page)).toBeGreaterThanOrEqual(2);
    await page.getByTestId("scope-chip").click();
    await expect(page.getByTestId("explore-home")).toBeVisible();
  });
});

test.describe("explore mobile", () => {
  test("@ci phone: results are a list with a Map / List toggle; Map shows the map and the preview card", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "phone layout");
    await open(page);
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "half"); // the home: the map peeks above it
    await expect(page.getByTestId("view-toggle")).toHaveCount(0); // none on the home
    await searchAndWait(page, "easy");
    await expect(panel).toHaveAttribute("data-snap", "full");
    await expect(page.getByTestId("view-toggle")).toBeVisible();
    await expect(page.getByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    expect((await page.getByTestId("view-map").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByTestId("trail-card").first()).toBeVisible();
    await page.getByTestId("view-map").click();
    await expect(panel).toHaveAttribute("data-snap", "peek");
    await expect(page.getByTestId("view-map")).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(500); // the sheet slides for 300 ms
    // Search and count are inside the peek sheet; the way back to the list is a button on the map.
    const p = (await panel.boundingBox())!;
    for (const id of ["explore-search", "results-count"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.y).toBeGreaterThanOrEqual(p.y - 1);
      expect(b.y + b.height).toBeLessThanOrEqual(p.y + p.height + 1);
    }
    const back = page.getByTestId("map-show-list");
    await expect(back).toBeVisible();
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await back.click();
    await expect(panel).toHaveAttribute("data-snap", "full");
    await expect(page.getByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("map-show-list")).toHaveCount(0);
    expect(await page.evaluate(() => (document.scrollingElement as HTMLElement).scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("@ci phone: a specific trail shows its card above the sheet, not under it", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "phone layout");
    await open(page);
    await searchAndWait(page, "Mesa Trail");
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "half");
    await settle(page); // the card slides up for a moment
    const card = (await page.getByTestId("pin-card").boundingBox())!;
    const sheet = (await panel.boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(sheet.y + 1);
    expect(card.y).toBeGreaterThanOrEqual(0);
    await page.getByTestId("view-map").click();
    await expect(panel).toHaveAttribute("data-snap", "peek");
    await page.waitForTimeout(400);
    await settle(page);
    const card2 = (await page.getByTestId("pin-card").boundingBox())!;
    const sheet2 = (await panel.boundingBox())!;
    expect(card2.y + card2.height).toBeLessThanOrEqual(sheet2.y + 1);
  });
});

test.describe("explore list", () => {
  test("the list is virtualized: few DOM rows, scrolling swaps them, Tab keeps working", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy");
    const total = await listCount(page);
    test.skip(total < 500, "needs the full trail database (thousands of results)");
    const cards = page.getByTestId("trail-card");
    expect(await cards.count()).toBeLessThanOrEqual(40);
    expect(await cards.count()).toBeGreaterThan(3);

    const firstBefore = await cards.first().getByRole("heading").textContent();
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 200_000;
    });
    await expect.poll(async () => (await cards.first().getByRole("heading").textContent()) !== firstBefore).toBe(true);
    expect(await cards.count()).toBeLessThanOrEqual(40);

    // Keyboard: Tab through the rows; focus keeps landing on later rows as they render.
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 0;
    });
    // The virtualizer re-renders a moment after the scroll: wait for row 0 so focus does not start on a stale row.
    await expect
      .poll(() => page.evaluate(() => Math.min(...[...document.querySelectorAll("#results li[data-index]")].map((li) => Number(li.getAttribute("data-index"))))))
      .toBe(0);
    await cards.first().getByRole("button").first().focus();
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(40);
    }
    const index = await page.evaluate(() => Number(document.activeElement?.closest("li[data-index]")?.getAttribute("data-index") ?? -1));
    expect(index).toBeGreaterThanOrEqual(25);
    expect(await cards.count()).toBeLessThanOrEqual(40);
  });

  test("sort changes the order", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy");
    test.skip((await listCount(page)) < 20, "needs a longer result");
    const names = async () =>
      page.getByTestId("trail-card").evaluateAll((els) => els.slice(0, 8).map((el) => el.querySelector("h3")?.textContent ?? ""));
    await page.getByTestId("explore-sort").selectOption("name");
    await expect.poll(async () => (await names())[0]).toBe((await names()).slice().sort((a, b) => a.localeCompare(b))[0]);
    const byName = await names();
    expect([...byName].sort((a, b) => a.localeCompare(b))).toEqual(byName);
    await page.getByTestId("explore-sort").selectOption("length");
    await expect.poll(async () => JSON.stringify(await names())).not.toBe(JSON.stringify(byName));
  });

  for (const target of [40_000, 12_000]) {
    test(`scroll position survives opening a trail and Back: same first row (scrollTop ${target})`, async ({ page }) => {
      await open(page);
      await searchAndWait(page, "easy");
      test.skip((await listCount(page)) < 500, "needs the full trail database");
      const firstRow = () =>
        page.locator("#results").evaluate((scroller) => {
          const top = scroller.getBoundingClientRect().top;
          const li = [...scroller.querySelectorAll<HTMLElement>("li[data-index]")]
            .sort((x, y) => Number(x.dataset.index) - Number(y.dataset.index))
            .find((el) => el.getBoundingClientRect().bottom > top + 1);
          return Number(li?.dataset.index ?? -1);
        });
      await page.locator("#results").evaluate((el, t) => {
        el.scrollTop = t;
      }, target);
      await page.waitForTimeout(400);
      const before = await firstRow();
      expect(before).toBeGreaterThan(100);
      const index = await page.locator("#results").evaluate((scroller) => {
        const box = scroller.getBoundingClientRect();
        const li = [...scroller.querySelectorAll<HTMLElement>("li[data-index]")].find((el) => {
          const r = el.getBoundingClientRect();
          const mid = (r.top + r.bottom) / 2;
          return mid >= box.top + 8 && mid <= box.bottom - 8;
        });
        return li?.dataset.index;
      });
      expect(index).toBeDefined();
      await page.locator(`li[data-index="${index}"]`).click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      await page.waitForTimeout(400);
      await page.getByTestId("detail-back").first().click();
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
      await page.waitForTimeout(400);
      expect(await firstRow()).toBe(before);

      if (target === 40_000) {
        // Leave the tab and come back: the list remounts and lands on the same row.
        await page.getByTestId("tab-saved").click();
        await expect(page.getByRole("heading", { name: "Saved", level: 2 })).toBeVisible();
        await page.getByTestId("tab-explore").click();
        await expect(page.getByTestId("trail-card").first()).toBeAttached();
        await page.waitForTimeout(400);
        expect(await firstRow()).toBe(before);
      }
    });
  }
});

test.describe("explore more", () => {
  test("Explore more is collapsed; conditions show at most 5 with See all", async ({ page }) => {
    await open(page);
    const details = page.getByTestId("explore-more");
    expect(await details.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await expect(page.getByRole("button", { name: "Surprise me" })).toBeHidden();
    await openExploreMore(page);
    await expect(page.getByRole("button", { name: "Surprise me" })).toBeVisible();
    const feed = page.getByTestId("conditions-feed");
    await expect(feed.or(page.getByText("No trail conditions reported yet."))).toBeVisible({ timeout: 15_000 });
    if (await feed.isVisible()) {
      expect(await feed.locator("li").count()).toBeLessThanOrEqual(5);
      const ages = await feed.locator("li").evaluateAll((els) => els.map((el) => el.textContent ?? ""));
      for (const t of ages) expect(t).not.toMatch(/-\d+[mhd] ago/);
      const seeAll = page.getByTestId("conditions-see-all");
      if (await seeAll.isVisible()) {
        const before = await feed.locator("li").count();
        await seeAll.click();
        expect(await feed.locator("li").count()).toBeGreaterThan(before);
      }
    }
  });

  test("drive time lists the trails in the area, labels it, and clears from the tag", async ({ page }) => {
    // Mocked: the geocoder (Nominatim) and the routing service. A box around Denver.
    await page.route("https://nominatim.openstreetmap.org/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify([{ lat: "39.7392", lon: "-104.9903" }]),
      }),
    );
    await page.route("**/api/isochrone**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          polygon: {
            type: "Polygon",
            coordinates: [[[-105.4, 39.4], [-104.6, 39.4], [-104.6, 40.1], [-105.4, 40.1], [-105.4, 39.4]]],
          },
          duration_minutes: 60,
          center: { lat: 39.7392, lng: -104.9903 },
          approximate: true,
        }),
      }),
    );
    await open(page);
    await openExploreMore(page);
    await page.getByTestId("drive-address").fill("Denver, CO");
    await page.getByTestId("drive-submit").click();

    const chip = page.getByTestId("scope-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Within 60 min of Denver");
    await expect(page.getByTestId("map-approximate")).toHaveText("Approximate area");
    const inArea = await expectSameCount(page);
    expect(inArea).toBeGreaterThan(0);

    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId("map-approximate")).toHaveCount(0);
    await expect(page.getByTestId("explore-home")).toBeVisible();
  });

  test("a failed place lookup says so in plain words", async ({ page }) => {
    await page.route("https://nominatim.openstreetmap.org/**", (route) => route.abort());
    await open(page);
    await openExploreMore(page);
    await page.getByTestId("drive-address").fill("Denver");
    await page.getByTestId("drive-submit").click();
    await expect(page.getByTestId("drive-error")).toHaveText("Couldn't look up that place. Check your connection and try again.");
    await expect(page.getByTestId("scope-chip")).toHaveCount(0);
  });

  test("Saved: a trail added to compare from its detail can be cleared", async ({ page }) => {
    await open(page);
    await page.getByTestId("trail-card").first().getByRole("button").first().click();
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    await page.getByRole("button", { name: "Add to compare" }).click();
    await page.getByTestId("detail-back").first().click();
    await page.getByTestId("tab-saved").click();
    await expect(page.getByTestId("saved-compare-toggle")).toHaveCount(1);
    await expect(page.getByTestId("saved-compare-toggle")).toBeChecked();
    await page.getByTestId("saved-compare-clear").click();
    await expect(page.getByTestId("saved-compare-toggle")).toHaveCount(0);
    await expect(page.getByText("No saved trails yet")).toBeVisible();
  });
});

test.describe("shared links", () => {
  test("@ci a shared trail link opens the trail, never the search home, and loads no home pictures", async ({ page }) => {
    await stubTiles(page);
    const api = trackApi(page);
    await page.goto("/?trail=cotrex%3A28996873");
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail");
    await page.waitForLoadState("networkidle");
    // The home sits under the detail (inert), and has asked for nothing.
    expect(api.count(/\/api\/geometry\/previews/)).toBe(0);
    expect(await page.getByTestId("explore-home").evaluate((el) => !!el.closest("[inert]"))).toBe(true);
    // Back goes to the home (its pictures load now).
    await page.getByTestId("detail-back").first().click();
    await expect(page.getByTestId("explore-home")).toBeVisible();
  });

  test("@ci a shared link by name opens that trail", async ({ page }) => {
    await stubTiles(page);
    await page.goto("/?trail=Mesa%20Trail");
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
  });
});
