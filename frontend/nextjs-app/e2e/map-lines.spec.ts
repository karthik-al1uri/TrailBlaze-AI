import { test, expect, type Page } from "./fixtures";
import { searchAndWait } from "./helpers";
import { mockAll } from "./mocks";

// CR-09: at close zoom the map asks for route lines in requests of at most 5 ids (what the server
// accepts), draws every trail it gets a route for, and remembers "no route" only for trails the
// server said it answered. /api/trails/featured and /api/geometry are mocked (the mock behaves
// like the server: first 5 refs only, `processed` / `skipped` in the answer).

const CENTER = { lat: 39.99, lng: -105.3 };
const ids = Array.from({ length: 8 }, (_, i) => `e2e:line-${i}`);
const NO_ROUTE = "e2e:line-3";
const DOWN = "e2e:line-6"; // the server could not reach its source: not answered, not cached

const trails = ids.map((id, i) => ({
  trail_id: id,
  name: `Line Trail ${i}`,
  difficulty: ["easy", "moderate", "hard"][i % 3],
  length_miles: 2 + i,
  source: "osm",
  location: "Boulder",
  lat: CENTER.lat + (i % 4) * 0.0012,
  lng: CENTER.lng + Math.floor(i / 4) * 0.0012,
  review_count: 0,
  trailblaze_score: 90 - i,
}));

function line(id: string) {
  const i = ids.indexOf(id);
  const base = [CENTER.lng + (i % 4) * 0.0012 - 0.0002, CENTER.lat + (i % 4) * 0.0012 - 0.0002];
  const path = [base, [base[0] + 0.0004, base[1] + 0.0004]];
  return { trail_id: id, name: id, paths: [path], coordinates: path, elevation_profile: [] };
}

async function mockServer(page: Page) {
  const requests: string[][] = [];
  await page.route("**/api/trails/featured**", (route) => route.fulfill({ json: { trails, total: trails.length } }));
  await page.route("**/api/geometry?**", (route) => {
    const asked = (new URL(route.request().url()).searchParams.get("ids") ?? "").split(",").filter(Boolean);
    requests.push(asked);
    const took = asked.slice(0, 5);
    const answered = took.filter((id) => id !== DOWN);
    return route.fulfill({
      json: {
        trails: answered.filter((id) => id !== NO_ROUTE).map(line),
        trailheads: [],
        processed: answered,
        skipped: asked.slice(5),
      },
    });
  });
  return requests;
}

const idle = (page: Page) =>
  page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean } }).__map;
    return !!m && !m._animatingZoom && !document.querySelector('[data-testid="trail-map"][data-moving]');
  });

async function grabMap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
    const orig = w.L.Map.prototype.getZoom;
    w.L.Map.prototype.getZoom = function (this: unknown) {
      w.__map = this;
      return orig.call(this as never);
    };
  });
  await page.locator(".leaflet-control-zoom-in").dispatchEvent("click");
  await idle(page);
}

async function setView(page: Page, lat: number, lng: number, zoom: number) {
  await idle(page);
  await page.evaluate(
    ([la, ln, z]) => {
      const m = (window as unknown as { __map: { setView(c: number[], z: number, o: object): void } }).__map;
      m.setView([la, ln], z, { animate: false });
    },
    [lat, lng, zoom] as const,
  );
}

test.describe("map route lines: more than 5 visible trails", () => {
  test.beforeEach(async ({ page }) => {
    await mockAll(page);
  });

  test("every trail with a route gets a line, in requests of at most 5 ids; only answered no-routes are remembered @ci", async ({ page }) => {
    const requests = await mockServer(page);
    await page.goto("/");
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await searchAndWait(page, "Line Trail");
    await expect.poll(async () => Number(await page.getByTestId("trail-map").getAttribute("data-pin-total")), { timeout: 30_000 }).toBeGreaterThan(0);
    const toggle = page.getByTestId("view-map"); // phone: lower the results sheet to show the map
    if (await toggle.isVisible()) {
      await toggle.click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
      await page.waitForTimeout(500);
    }
    await grabMap(page);
    // Pins are laid out and the map is still; the app may re-fit after the first try, so re-apply the
    // view until the lines request is seen.
    await expect(page.locator(".leaflet-marker-icon").first()).toBeAttached({ timeout: 20_000 });
    await expect(async () => {
      await setView(page, CENTER.lat + 0.002, CENTER.lng + 0.0006, 16);
      await expect.poll(() => requests.length, { timeout: 3_000 }).toBeGreaterThan(0);
    }).toPass({ timeout: 25_000 });

    // 8 trails in view: 6 have a route and were answered; 1 has no route; 1 was not answered by the server.
    await expect(page.locator("path.trail-line.route-line")).toHaveCount(6, { timeout: 20_000 });
    expect(requests.length).toBeGreaterThanOrEqual(2);
    for (const r of requests) expect(r.length).toBeLessThanOrEqual(5);
    const first = requests.flat();
    expect(new Set(first)).toEqual(new Set(ids));

    // The no-route trail is remembered (not asked again); the unanswered one is retried on the next move.
    const before = requests.length;
    await setView(page, CENTER.lat + 0.0021, CENTER.lng + 0.0007, 16);
    await expect.poll(() => requests.length, { timeout: 10_000 }).toBeGreaterThan(before);
    const later = requests.slice(before).flat();
    expect(later).toContain(DOWN);
    expect(later).not.toContain(NO_ROUTE);
    await expect(page.locator("path.trail-line.route-line")).toHaveCount(6);
  });
});
