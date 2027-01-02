import AxeBuilder from "@axe-core/playwright";
import type { Locator } from "@playwright/test";
import { test, expect, type Page } from "./fixtures";
import { mockAi, mockExternal, stubTiles } from "./mocks";

// Map layers and accessibility (Stage 3 phase 6). Real backend for the trail list; AI mocked;
// tiles stubbed but every request is still observable through page.on("request").

const LAYERS_KEY = "trailblaze_map_layers";

/** Every URL the page requests, so a spec can assert on tile hosts. */
function recordRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  return urls;
}

async function open(page: Page, path = "/") {
  await stubTiles(page);
  await mockAi(page);
  await mockExternal(page);
  await page.goto(path);
  await expect(page.getByTestId("trail-map")).toBeVisible();
  if (path === "/") {
    // The home draws no pins: search for something so there are markers to test. On a phone the list
    // covers the map, so switch to the map view.
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("explore-search").fill("easy");
    await page.getByTestId("explore-search").press("Enter");
    await expect(page.getByTestId("results-count")).toHaveText("Trails in this area", { timeout: 30_000 });
    if ((page.viewportSize()?.width ?? 1440) < 768) {
      await page.getByTestId("view-map").click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
      await page.waitForTimeout(500); // the sheet slides for 300 ms
    }
  }
  await expect(page.locator(".leaflet-marker-icon").first()).toBeAttached({ timeout: 30_000 });
  // Put the keyboard back at the top of the page, as on a fresh load (the search left focus on a button).
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
  });
}

const isMobile = (testInfo: { project: { name: string } }) => testInfo.project.name === "mobile";

/** The scope holding the layer controls: the bar on desktop, the Layers sheet (opened) on mobile. */
async function openControls(page: Page, mobile: boolean): Promise<Locator> {
  if (!mobile) return page.getByTestId("layer-bar");
  const sheet = page.getByTestId("layers-sheet");
  if (!(await sheet.isVisible())) await page.getByTestId("layers-button").click();
  await expect(sheet).toBeVisible();
  return sheet;
}

async function closeControls(page: Page, mobile: boolean) {
  if (!mobile) return;
  await page.getByTestId("layers-close").click();
  await expect(page.getByTestId("layers-sheet")).toHaveCount(0);
}

async function chooseBase(page: Page, mobile: boolean, id: "map" | "topo" | "satellite") {
  const scope = await openControls(page, mobile);
  await scope.getByTestId(`base-${id}`).click();
  await closeControls(page, mobile);
}

async function toggleOverlay(page: Page, mobile: boolean, id: "trails" | "routes" | "crowds") {
  const scope = await openControls(page, mobile);
  await scope.getByTestId(`overlay-${id}`).click();
  await closeControls(page, mobile);
}

/** Capture the Leaflet map instance (the app does not expose it); returns after the zoom animation ends. */
async function grabMap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
    const orig = w.L.Map.prototype.getZoom;
    w.L.Map.prototype.getZoom = function (this: unknown) {
      w.__map = this;
      return orig.call(this as never);
    };
  });
  await page.locator(".leaflet-control-zoom-in").click();
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean } }).__map;
    return !!m && !m._animatingZoom;
  });
}

const mapZoom = (page: Page) =>
  page.evaluate(() => (window as unknown as { __map: { getZoom(): number } }).__map.getZoom());

const markerCount = (page: Page) => page.locator(".leaflet-marker-icon").count();

test.describe("map layers @ci", () => {
  test("Fire, Avalanche, Mapbox and 3D Terrain are gone, with Leaflet's own layer control", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    const urls = recordRequests(page);
    await open(page);
    await expect(page.locator(".leaflet-control-layers")).toHaveCount(0);
    // Turn everything on, in every base map, then look for the removed layers.
    for (const base of ["topo", "satellite", "map"] as const) await chooseBase(page, mobile, base);
    await toggleOverlay(page, mobile, "routes");
    await toggleOverlay(page, mobile, "crowds");
    const scope = await openControls(page, mobile);
    const text = (await page.locator("#map").innerText()) + (await scope.innerText());
    expect(text).not.toMatch(/fire|avalanche|mapbox|3d terrain|dark mode/i);
    await closeControls(page, mobile);
    expect(urls.filter((u) => /stadiamaps|mapbox|FeatureServer|NIFC/i.test(u))).toEqual([]);
    // No dark-mode or theme control anywhere.
    await expect(page.getByRole("button", { name: /dark|theme/i })).toHaveCount(0);
  });

  test("defaults: Topo base, Trails on, Routes and Crowds off, no stored value yet", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    const urls = recordRequests(page);
    await open(page);
    expect(await page.evaluate((k) => localStorage.getItem(k), LAYERS_KEY)).toBeNull();
    const scope = await openControls(page, mobile);
    await expect(scope.getByRole("radiogroup", { name: "Base map" })).toBeVisible();
    await expect(scope.getByRole("radio", { name: "Topo" })).toBeChecked();
    await expect(scope.getByRole("button", { name: "Trails" })).toHaveAttribute("aria-pressed", "true");
    await expect(scope.getByRole("button", { name: "Routes" })).toHaveAttribute("aria-pressed", "false");
    await expect(scope.getByRole("button", { name: "Crowds" })).toHaveAttribute("aria-pressed", "false");
    await closeControls(page, mobile);
    expect(urls.some((u) => /tile\.opentopomap\.org/.test(u))).toBe(true);
    expect(urls.some((u) => /waymarkedtrails/.test(u))).toBe(false);
    expect(urls.some((u) => /tile\.openstreetmap\.org|arcgisonline/.test(u))).toBe(false);
    expect(await markerCount(page)).toBeGreaterThan(0);
    await expect(page.locator(".crowd-dot")).toHaveCount(0);
  });

  test("the base switch changes the tile host", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    const urls = recordRequests(page);
    await open(page);
    await chooseBase(page, mobile, "satellite");
    await expect.poll(() => urls.some((u) => /server\.arcgisonline\.com\/.*World_Imagery/.test(u))).toBe(true);
    await chooseBase(page, mobile, "topo");
    await expect.poll(() => urls.some((u) => /tile\.opentopomap\.org/.test(u))).toBe(true);
    // Only one base layer is on the map at a time.
    const hosts = await page.evaluate(() => {
      const out = new Set<string>();
      document.querySelectorAll<HTMLImageElement>(".leaflet-tile-pane img.leaflet-tile").forEach((i) => out.add(new URL(i.src).host));
      return [...out];
    });
    expect(hosts.every((h) => /opentopomap\.org$/.test(h))).toBe(true);
  });

  test("the Routes chip adds Waymarked Trails tiles and removes them again", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    const urls = recordRequests(page);
    await open(page);
    expect(urls.some((u) => /waymarkedtrails/.test(u))).toBe(false);
    await toggleOverlay(page, mobile, "routes");
    await expect.poll(() => urls.some((u) => /tile\.waymarkedtrails\.org\/hiking/.test(u))).toBe(true);
    await expect(page.locator('.leaflet-tile-pane img[src*="waymarkedtrails"]').first()).toBeAttached();
    await toggleOverlay(page, mobile, "routes");
    await expect(page.locator('.leaflet-tile-pane img[src*="waymarkedtrails"]')).toHaveCount(0);
  });

  test("the Trails chip hides and shows the markers", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    expect(await markerCount(page)).toBeGreaterThan(0);
    await toggleOverlay(page, mobile, "trails");
    await expect.poll(() => markerCount(page)).toBe(0);
    await toggleOverlay(page, mobile, "trails");
    await expect.poll(() => markerCount(page)).toBeGreaterThan(0);
  });

  /** Serve the real trail list with every review_count set, so the Crowds layer does not depend on the dev DB. */
  async function setReviewCounts(page: Page, count: number) {
    await page.route("**/api/trails/featured**", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      for (const t of body.trails ?? []) t.review_count = count;
      await route.fulfill({ response: res, json: body });
    });
  }

  test("the Crowds chip toggles the estimated-crowds layer when real reviews exist", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await setReviewCounts(page, 5);
    await open(page);
    const dots = page.locator(".leaflet-overlay-pane path.crowd-dot");
    const notice = page.getByTestId("crowds-empty");
    await expect(dots).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await toggleOverlay(page, mobile, "crowds");
    await expect.poll(() => dots.count()).toBeGreaterThan(0);
    await expect(notice).toHaveCount(0);
    await toggleOverlay(page, mobile, "crowds");
    await expect(dots).toHaveCount(0);
  });

  test("the Crowds chip shows an honest notice, and no dots, when no trail has real reviews", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await setReviewCounts(page, 0);
    await open(page);
    const dots = page.locator(".leaflet-overlay-pane path.crowd-dot");
    const notice = page.getByTestId("crowds-empty");
    await expect(notice).toHaveCount(0); // layer off: nothing to say
    await toggleOverlay(page, mobile, "crowds");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText("No crowd reports here yet");
    await expect(dots).toHaveCount(0);
    await toggleOverlay(page, mobile, "crowds");
    await expect(notice).toHaveCount(0);
  });

  test("the selection persists across a reload", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    await chooseBase(page, mobile, "satellite");
    await toggleOverlay(page, mobile, "routes");
    await toggleOverlay(page, mobile, "trails");
    expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), LAYERS_KEY)) as string)).toEqual({
      base: "satellite",
      trails: false,
      routes: true,
      crowds: false,
    });
    const urls = recordRequests(page);
    await page.reload();
    await expect(page.getByTestId("trail-map")).toBeVisible();
    const scope = await openControls(page, mobile);
    await expect(scope.getByRole("radio", { name: "Satellite" })).toBeChecked();
    await expect(scope.getByRole("button", { name: "Routes" })).toHaveAttribute("aria-pressed", "true");
    await expect(scope.getByRole("button", { name: "Trails" })).toHaveAttribute("aria-pressed", "false");
    await closeControls(page, mobile);
    await expect.poll(() => urls.some((u) => /arcgisonline/.test(u))).toBe(true);
    // The default base map never loaded on the reload.
    expect(urls.some((u) => /tile\.openstreetmap\.org/.test(u))).toBe(false);
    expect(await markerCount(page)).toBe(0);
  });

  test("a broken stored value falls back to the defaults", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await page.addInitScript((k) => localStorage.setItem(k, '{"base":"mapbox","trails":"yes"}'), LAYERS_KEY);
    await open(page);
    const scope = await openControls(page, mobile);
    await expect(scope.getByRole("radio", { name: "Topo" })).toBeChecked();
    await expect(scope.getByRole("button", { name: "Trails" })).toHaveAttribute("aria-pressed", "true");
  });

  test("a saved Map choice wins over the Topo default", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    const urls = recordRequests(page);
    await page.addInitScript(
      (k) => localStorage.setItem(k, JSON.stringify({ base: "map", trails: true, routes: false, crowds: false })),
      LAYERS_KEY,
    );
    await open(page);
    const scope = await openControls(page, mobile);
    await expect(scope.getByRole("radio", { name: "Map" })).toBeChecked();
    await closeControls(page, mobile);
    expect(urls.some((u) => /tile\.openstreetmap\.org/.test(u))).toBe(true);
    expect(urls.some((u) => /opentopomap/.test(u))).toBe(false);
  });

  test("radio group: arrow keys move the base map", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "keyboard arrows on the desktop bar");
    await open(page);
    const bar = page.getByTestId("layer-bar");
    await bar.getByRole("radio", { name: "Map" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(bar.getByRole("radio", { name: "Topo" })).toBeChecked();
    await page.keyboard.press("ArrowRight");
    await expect(bar.getByRole("radio", { name: "Satellite" })).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(bar.getByRole("radio", { name: "Topo" })).toBeChecked();
  });
});

test.describe("mobile Layers sheet @ci", () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!isMobile(testInfo), "mobile only");
  });

  test("a 44px Layers button opens a sheet with 44px controls; Esc and Close shut it", async ({ page }) => {
    await open(page);
    const button = page.getByTestId("layers-button");
    await expect(button).toHaveAccessibleName("Layers");
    const b = await button.boundingBox();
    expect(b?.width).toBeGreaterThanOrEqual(44);
    expect(b?.height).toBeGreaterThanOrEqual(44);
    // The desktop bar is not on the page at this size.
    await expect(page.getByTestId("layer-bar")).toHaveCount(0);

    await button.click();
    const sheet = page.getByTestId("layers-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Map layers", level: 2 })).toBeVisible();
    const small = await sheet.evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>("button, label")]
        .map((c) => {
          const r = c.getBoundingClientRect();
          return { name: c.textContent?.trim() || c.getAttribute("aria-label"), w: r.width, h: r.height };
        })
        .filter((c) => c.w < 43.5 || c.h < 43.5),
    );
    expect(small).toEqual([]);

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(button).toBeFocused();

    await button.click();
    await expect(sheet).toBeVisible();
    await page.getByTestId("layers-close").click();
    await expect(sheet).toHaveCount(0);
  });

  test("the sheet keeps Tab inside it", async ({ page }) => {
    await open(page);
    await page.getByTestId("layers-button").click();
    const sheet = page.getByTestId("layers-sheet");
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press("Tab");
      expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }
  });

  test("the map controls stay above the sheet at peek and half", async ({ page }) => {
    await open(page);
    const panel = page.getByTestId("app-panel");
    for (const snap of ["peek", "half"] as const) {
      if (snap === "half") await page.getByTestId("sheet-handle").click();
      await expect(panel).toHaveAttribute("data-snap", snap);
      await page.waitForTimeout(400);
      const top = (await panel.boundingBox())?.y as number;
      for (const sel of ['[data-testid="layers-button"]', ".leaflet-control-zoom"]) {
        const box = await page.locator(sel).boundingBox();
        expect(box, sel).not.toBeNull();
        expect((box?.y ?? 0) + (box?.height ?? 0), `${sel} at ${snap}`).toBeLessThanOrEqual(top);
      }
      const zoom = await page.locator(".leaflet-control-zoom a").evaluateAll((els) =>
        els.map((e) => ({ w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height, name: e.getAttribute("aria-label") })),
      );
      expect(zoom).toEqual([
        { w: 44, h: 44, name: "Zoom in" },
        { w: 44, h: 44, name: "Zoom out" },
      ]);
    }
  });
});

for (const width of [1440, 800]) {
  test.describe(`desktop layer bar at ${width}px @ci`, () => {
    test.use({ viewport: { width, height: 800 } });
    test.beforeEach(({}, testInfo) => {
      test.skip(isMobile(testInfo), "desktop only");
    });

    test("the bar and zoom buttons sit right of the panel; the zoom buttons are named", async ({ page }) => {
      await open(page);
      const panel = (await page.getByTestId("app-panel").boundingBox()) as { x: number; width: number };
      const panelRight = panel.x + panel.width;
      for (const sel of ['[data-testid="layer-bar"]', ".leaflet-control-zoom"]) {
        const box = (await page.locator(sel).boundingBox()) as { x: number };
        expect(box.x, sel).toBeGreaterThanOrEqual(panelRight);
      }
      await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
    });
  });
}

test.describe("attribution @ci", () => {
  test("a compact one-line credit per base layer, 12px or larger, on an opaque card", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    const credit = page.getByTestId("map-attribution");
    await expect(credit).toBeVisible();
    await expect(page.getByText(/^Map tiles:/)).toHaveCount(0);
    // The full list is closed until asked for: the line carries the base map's own credit only.
    await expect(page.getByTestId("map-credits-list")).toHaveCount(0);
    await expect(credit).not.toContainText("Trail data");
    await expect(credit).not.toContainText("Waymarked");

    // Topo is the default.
    await expect(credit).toContainText("© OpenStreetMap contributors");
    await expect(credit).toContainText("© OpenTopoMap");
    await chooseBase(page, mobile, "map");
    await expect(credit).toHaveText("© OpenStreetMap contributors");
    await chooseBase(page, mobile, "satellite");
    await expect(credit).toHaveText("© Esri, Maxar · © OpenStreetMap contributors");
    await toggleOverlay(page, mobile, "routes");
    await expect(credit).not.toContainText("Waymarked"); // overlays are listed under Credits

    // One line on both viewports (a 12px line is under 20px tall), fully inside the screen, never cut off.
    const box = (await credit.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(20);
    const fits = await page.getByTestId("map-attribution").evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
    const bb = (await page.getByTestId("map-credits-button").boundingBox())!;
    expect(bb.x + bb.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    const style = await credit.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { size: parseFloat(cs.fontSize), bg: getComputedStyle(el.parentElement as HTMLElement).backgroundColor };
    });
    expect(style.size).toBeGreaterThanOrEqual(12);
    // Opaque card, so the contrast does not depend on the tiles (or satellite imagery) under it.
    expect(style.bg).not.toMatch(/rgba\(.*, 0\)|transparent/);
    const links = await credit.getByRole("link").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
    expect(links.some((h) => h.includes("openstreetmap.org/copyright"))).toBe(true);
  });

  test("Credits is a 44px button that opens the full list, Escape closes it and returns focus", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    const button = page.getByTestId("map-credits-button");
    const list = page.getByTestId("map-credits-list");
    await expect(button).toHaveText("Credits");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    const b = (await button.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);

    await chooseBase(page, mobile, "satellite");
    await toggleOverlay(page, mobile, "routes");
    await button.focus();
    const before = (await button.boundingBox())!;
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(list).toBeVisible();
    for (const t of ["Imagery © Esri, Maxar, Earthstar Geographics", "Routes © Waymarked Trails", "Trail data: COTREX, USFS, OpenStreetMap, NPS"]) {
      await expect(list).toContainText(t);
    }
    // It floats: opening it moves neither the strip nor the button.
    expect((await button.boundingBox())!.y).toBe(before.y);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(button).toBeFocused();

    // Pointer or touch toggles it too.
    await (mobile ? button.tap() : button.click());
    await expect(list).toBeVisible();
    await (mobile ? button.tap() : button.click());
    await expect(list).toHaveCount(0);

    // Without Routes, the list does not name Waymarked Trails; the base layer changes its first line.
    await toggleOverlay(page, mobile, "routes");
    await chooseBase(page, mobile, "topo");
    await button.click();
    await expect(list).toContainText("© OpenTopoMap");
    await expect(list).toContainText("SRTM");
    await expect(list).not.toContainText("Waymarked");
    await expect(list).toContainText("Trail data: COTREX, USFS, OpenStreetMap, NPS");
    await page.mouse.click(mobile ? 200 : 900, mobile ? 300 : 300);
    await expect(list).toHaveCount(0);
  });

  test("the open list has no serious accessibility violations (light and dark, over satellite)", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    for (const theme of ["light", "dark"]) {
      await page.addInitScript((t) => localStorage.setItem("trailblaze_theme", t), theme);
      await open(page);
      await chooseBase(page, mobile, "satellite");
      await page.getByTestId("map-credits-button").click();
      await expect(page.getByTestId("map-credits-list")).toBeVisible();
      const res = await new AxeBuilder({ page })
        .include('[data-testid="map-attribution"]')
        .include('[data-testid="map-credits-list"]')
        .analyze();
      expect(res.violations.filter((v) => v.impact === "serious" || v.impact === "critical"), theme).toEqual([]);
      expect(res.violations, theme).toEqual([]);
    }
  });

  test("does not overlap the controls, the panel, the sheet or the nav", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    await chooseBase(page, mobile, "satellite");
    await toggleOverlay(page, mobile, "routes");
    const boxes = await page.evaluate(() => {
      const r = (el: Element | null) => {
        const b = el?.getBoundingClientRect();
        return b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null;
      };
      return {
        credit: r(document.querySelector('[data-testid="map-attribution"]')),
        others: [
          ["layers button / bar", r(document.querySelector('[data-testid="layers-button"], [data-testid="layer-bar"]'))],
          ["zoom", r(document.querySelector(".leaflet-control-zoom"))],
          ["panel", r(document.querySelector('[data-testid="app-panel"]'))],
          ["nav", r(document.querySelector('nav[aria-label="Main"].fixed'))],
          ["count", r(document.querySelector('[data-testid="map-count"]'))],
        ] as Array<[string, { x: number; y: number; w: number; h: number } | null]>,
      };
    });
    const c = boxes.credit as { x: number; y: number; w: number; h: number };
    expect(c.w).toBeGreaterThan(0);
    for (const [name, o] of boxes.others) {
      if (!o) continue;
      const overlap = c.x < o.x + o.w && o.x < c.x + c.w && c.y < o.y + o.h && o.y < c.y + c.h;
      expect(overlap, `attribution overlaps ${name}`).toBe(false);
    }
    // And it is on screen.
    const vw = page.viewportSize() as { width: number; height: number };
    expect(c.x).toBeGreaterThanOrEqual(0);
    expect(c.x + c.w).toBeLessThanOrEqual(vw.width);
    expect(c.y + c.h).toBeLessThanOrEqual(vw.height);
  });
});

test.describe("map accessibility @ci", () => {
  test("the map is a focusable, named group inside <main>; headings do not skip", async ({ page }) => {
    await open(page);
    const map = page.getByTestId("trail-map");
    await expect(map).toHaveAttribute("tabindex", "0");
    await expect(map).toHaveAccessibleName("Trail map");
    await expect(page.getByRole("main")).toHaveCount(1);
    expect(await page.evaluate(() => !!document.querySelector("main #map"))).toBe(true);
    const levels = await page.evaluate(() =>
      [...document.querySelectorAll("h1, h2, h3, h4")].filter((h) => (h as HTMLElement).offsetParent !== null || h.closest("header")).map((h) => Number(h.tagName[1])),
    );
    expect(levels[0]).toBe(1);
    levels.forEach((l, i) => {
      if (i > 0) expect(l - levels[i - 1], `heading order ${levels.join(",")}`).toBeLessThanOrEqual(1);
    });
  });

  test("keyboard path: Skip to map, the map, the layer controls, the zoom buttons, then a marker", async ({ page }, testInfo) => {
    const mobile = isMobile(testInfo);
    await open(page);
    await page.getByTestId("trail-map").evaluate((el) => (el as HTMLElement).blur());
    const active = () =>
      page.evaluate(() => {
        const a = document.activeElement as HTMLElement | null;
        return {
          label: a?.getAttribute("aria-label") ?? a?.textContent?.trim() ?? "",
          testid: a?.getAttribute("data-testid") ?? "",
          cls: a?.className?.toString() ?? "",
          type: (a as HTMLInputElement | null)?.type ?? "",
        };
      });

    await page.keyboard.press("Tab");
    expect((await active()).label).toBe("Skip to content");
    await page.keyboard.press("Tab");
    expect((await active()).label).toBe("Skip to map");
    await page.keyboard.press("Tab");
    expect((await active()).testid).toBe("trail-map");
    // Focus ring on the map.
    expect(await page.getByTestId("trail-map").evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");

    await page.keyboard.press("Tab");
    const first = await active();
    if (mobile) expect(first.testid).toBe("layers-button");
    else {
      expect(first.type).toBe("radio");
      for (const name of ["Trails", "Routes", "Crowds"]) {
        await page.keyboard.press("Tab");
        expect((await active()).label).toBe(name);
      }
    }
    await page.keyboard.press("Tab");
    expect((await active()).label).toBe("Zoom in");
    await page.keyboard.press("Tab");
    expect((await active()).label).toBe("Zoom out");
    await page.keyboard.press("Tab");
    const marker = await active();
    expect(marker.cls).toContain("leaflet-marker-icon");
    expect(marker.label.length).toBeGreaterThan(0);
    // Visible focus ring on the marker.
    expect(await page.evaluate(() => getComputedStyle(document.activeElement as HTMLElement).outlineStyle)).toBe("solid");
  });

  test("focusing markers never scrolls the map and always lands in the visible map area", async ({ page }) => {
    await open(page);
    const map = page.getByTestId("trail-map");
    await map.focus();
    // Past the layer controls and zoom buttons to the markers.
    let markers = 0;
    for (let i = 0; i < 14 && markers < 4; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const a = document.activeElement as HTMLElement;
        if (!a.classList.contains("leaflet-marker-icon")) return null;
        const c = document.querySelector('[data-testid="trail-map"]') as HTMLElement;
        const panel = (document.querySelector('[data-testid="app-panel"]') as HTMLElement).getBoundingClientRect();
        const mapBox = c.getBoundingClientRect();
        const r = a.getBoundingClientRect();
        const zoom = (document.querySelector(".leaflet-control-zoom-in") as HTMLElement).getBoundingClientRect();
        const desktop = window.innerWidth >= 768;
        return {
          box: [r.left, r.top, r.right, r.bottom].map(Math.round),
          area: [mapBox.left, mapBox.top, mapBox.right, mapBox.bottom, panel.top].map(Math.round),
          scroll: [c.scrollLeft, c.scrollTop],
          inside:
            r.left >= (desktop ? panel.right : mapBox.left) - 1 &&
            r.right <= mapBox.right + 1 &&
            r.top >= mapBox.top - 1 &&
            r.bottom <= (desktop ? mapBox.bottom : panel.top) + 1,
          zoomOnScreen: zoom.left >= 0 && zoom.right <= window.innerWidth,
          ring: getComputedStyle(a).outlineStyle,
          label: a.getAttribute("aria-label"),
        };
      });
      if (!info) continue;
      markers += 1;
      expect(info.scroll, `marker ${markers} ${info.label}`).toEqual([0, 0]);
      expect(info.inside, `marker ${markers} ${info.label} is visible: marker ${info.box} in map/panel ${info.area}`).toBe(true);
      expect(info.zoomOnScreen).toBe(true);
      expect(info.ring).toBe("solid");
    }
    expect(markers).toBeGreaterThanOrEqual(3);
  });

  test("the map says the pins are hidden when Trails is off, and says nothing (no count) when they are on", async ({ page }, testInfo) => {
    await open(page);
    await expect(page.getByTestId("map-count")).toHaveCount(0);
    await toggleOverlay(page, isMobile(testInfo), "trails");
    await expect(page.getByTestId("map-count")).toHaveText("Trail pins hidden");
    await expect.poll(() => markerCount(page)).toBe(0);
    await toggleOverlay(page, isMobile(testInfo), "trails");
    await expect(page.getByTestId("map-count")).toHaveCount(0);
    await expect.poll(() => markerCount(page)).toBeGreaterThan(0);
  });

  test("the Skip to map link moves focus to the map", async ({ page }) => {
    await open(page);
    await page.getByRole("link", { name: "Skip to map" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("trail-map")).toBeFocused();
  });

  test("keys in the layer bar do not pan the map; arrow keys on the map do", async ({ page }, testInfo) => {
    test.skip(isMobile(testInfo), "desktop bar");
    await open(page);
    const pane = page.locator(".leaflet-map-pane");
    const pos = () => pane.evaluate((el) => el.style.transform);
    await page.getByTestId("layer-bar").getByRole("radio", { name: "Map" }).focus();
    const before = await pos();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(400);
    expect(await pos()).toBe(before);
    await page.getByTestId("trail-map").focus();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(pos).not.toBe(before);
  });

  test("Enter on a focused trail marker opens its preview card", async ({ page }) => {
    await open(page);
    // Zoom to one trail so its marker is a pin, not a cluster.
    const trails = (await (await page.request.get("/api/trails/featured")).json()).trails as Array<{ lat: number; lng: number; name: string; difficulty?: string }>;
    // open() searched "easy", so the pins are the easy trails.
    const t = trails.find((x) => x.difficulty === "easy" && x.lat > 37 && x.lat < 41 && x.lng > -109 && x.lng < -102) as { lat: number; lng: number };
    await grabMap(page);
    await page.evaluate(
      ([la, ln]) => {
        const m = (window as unknown as { __map: { setView(c: number[], z: number, o: object): void } }).__map;
        m.setView([la, ln], 16, { animate: false });
      },
      [t.lat, t.lng] as const,
    );
    const pin = page.locator(".leaflet-marker-icon.custom-trail-icon").first();
    await expect(pin).toBeAttached({ timeout: 15_000 });
    // Tab from the map to the first trail pin.
    await page.getByTestId("trail-map").focus();
    let reached = false;
    for (let i = 0; i < 20 && !reached; i++) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => document.activeElement?.classList.contains("custom-trail-icon") ?? false);
    }
    expect(reached).toBe(true);
    await page.keyboard.press("Enter");
    // Enter opens the pin's preview card (its route is drawn); "View trail" on the card opens the trail.
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    // The selected pin keeps its name.
    await expect(page.locator('.leaflet-marker-icon[aria-label$=", selected"]')).toHaveCount(1);
    await page.getByTestId("pin-card-view").click();
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("trail")).not.toBeNull();
  });

  test("Enter on a focused cluster zooms in", async ({ page }) => {
    await open(page);
    await grabMap(page);
    const cluster = page.locator('.leaflet-marker-icon.pin-cluster:not(.is-stack)[aria-label="Trails in this area"]').first();
    await expect(cluster).toBeAttached();
    const before = await mapZoom(page);
    await cluster.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => mapZoom(page)).toBeGreaterThan(before);
  });

  for (const state of ["default", "satellite and routes"] as const) {
    test(`axe: no critical or serious violations on the map (${state})`, async ({ page }, testInfo) => {
      const mobile = isMobile(testInfo);
      await open(page);
      if (state !== "default") {
        await chooseBase(page, mobile, "satellite");
        await toggleOverlay(page, mobile, "routes");
        await toggleOverlay(page, mobile, "crowds");
      }
      const results = await new AxeBuilder({ page }).include("#map").analyze();
      const bad = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
    });
  }

  test("axe: the mobile Layers sheet has no critical or serious violations", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "mobile only");
    await open(page);
    await openControls(page, true);
    const results = await new AxeBuilder({ page }).include('[data-testid="layers-sheet"]').analyze();
    const bad = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});
