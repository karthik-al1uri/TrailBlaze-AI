import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "./fixtures";
import { MESA, detailTab, isMobile, openTrail, searchAndWait, waitForList } from "./helpers";
import { mockAll } from "./mocks";

// Phase 8 FIX round 1: one honest distance (N5), the route clear of the sheet (N6), heading order (N9),
// one itinerary message (N10) and the Saved tab with the backend down (N11). AI is mocked; trail data is the real backend's.

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

const miles = (text: string | null) => Number((text ?? "").match(/([\d.]+)\s*mi/)?.[1]);

test.describe("distance labels @ci", () => {
  test("Overview says Listed length, Route says Mapped route, and the note appears iff they differ by more than 25%", async ({ page }) => {
    await openTrail(page);
    const overview = page.getByTestId("detail-panel-overview");
    await expect(overview.getByText("Listed length", { exact: true })).toBeVisible();
    await expect(overview.getByText("Distance", { exact: true })).toHaveCount(0);
    const listed = miles(await overview.locator("dt", { hasText: "Listed length" }).locator("xpath=following-sibling::dd[1]").textContent());
    await expect(overview.getByText("from listed length")).toBeVisible();

    await detailTab(page, "route").click();
    const route = page.getByTestId("detail-panel-route");
    await expect(route.getByText("Mapped route", { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(route.getByText("Distance", { exact: true })).toHaveCount(0);
    await expect(route.getByText("from mapped route")).toBeVisible();
    const mapped = miles(await route.locator("dt", { hasText: "Mapped route" }).locator("xpath=following-sibling::dd[1]").textContent());
    expect(listed).toBeGreaterThan(0);
    expect(mapped).toBeGreaterThan(0);

    const note = route.getByTestId("length-note");
    // Compared on the rounded values shown; the app compares the unrounded ones (a borderline case could differ by 0.05 mi).
    const differs = Math.abs(mapped - listed) / listed > 0.25;
    if (differs) {
      await expect(note).toHaveText(
        `The mapped route (${mapped.toFixed(1)} mi) differs from the listed length (${listed.toFixed(1)} mi). It may combine nearby sections with the same name.`,
      );
    } else if (Math.abs(Math.abs(mapped - listed) / listed - 0.25) > 0.05) {
      await expect(note).toHaveCount(0);
    }
  });
});

/**
 * Union of the selected trail's route lines' boxes, in viewport pixels. A trail drawn in two pieces
 * far apart frames its main piece, so a piece entirely off screen is not counted.
 */
async function routeBox(page: Page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll("path.route-selected")].filter((e) => {
      const x = e.getBoundingClientRect();
      return x.right > 0 && x.left < innerWidth && x.bottom > 0 && x.top < innerHeight;
    });
    if (!els.length) return null;
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const e of els) {
      const x = e.getBoundingClientRect();
      l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom);
    }
    return { l, t, r, b };
  });
}

/** Wait for the sheet and the map to stop moving, then return the route box. */
async function settledRoute(page: Page) {
  await expect.poll(() => routeBox(page), { timeout: 20_000 }).not.toBeNull();
  let prev = "";
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(450);
    const cur = JSON.stringify([await routeBox(page), await page.getByTestId("app-panel").boundingBox()]);
    if (cur === prev) break;
    prev = cur;
  }
  return (await routeBox(page))!;
}

async function expectRouteClear(page: Page, testInfo: { project: { name: string } }) {
  const box = await settledRoute(page);
  const panel = (await page.getByTestId("app-panel").boundingBox())!;
  if (isMobile(testInfo)) {
    expect(panel.height).toBeGreaterThan(300); // the half sheet
    const controls = await page.getByTestId("layers-button").boundingBox();
    expect(box.b, "route is above the sheet's top edge").toBeLessThanOrEqual(panel.y);
    expect(box.t, "route is below the map controls").toBeGreaterThanOrEqual((controls?.y ?? 0) + (controls?.height ?? 0));
  } else {
    expect(box.l, "route is right of the panel").toBeGreaterThanOrEqual(panel.x + panel.width);
  }
}

test.describe("the route is clear of the panel after opening a trail @ci", () => {
  test("opened from a card", async ({ page }, testInfo) => {
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "Mesa Trail");
    const card = page.getByTestId("result-trail").getByTestId("trail-card");
    await card.getByRole("button").first().click();
    await expect(page.getByTestId("trail-detail")).toBeVisible();
    await expectRouteClear(page, testInfo);
  });

  test("opened from a shared link", async ({ page }, testInfo) => {
    await openTrail(page, MESA);
    await expectRouteClear(page, testInfo);
  });
});

test.describe("states @ci", () => {
  test("not-found and backend-down details have no heading-order violation", async ({ page }) => {
    await page.goto("/?trail=cotrex:0000000000");
    await expect(page.getByRole("heading", { level: 2, name: "We couldn't find that trail" })).toBeVisible({ timeout: 20_000 });
    let results = await new AxeBuilder({ page }).include('[data-testid="detail-panel"]').withRules(["heading-order"]).analyze();
    expect(results.violations).toEqual([]);

    await page.unroute("**/api/**").catch(() => undefined);
    await page.route("**/api/trails/by-id/**", (route) => route.abort("connectionrefused"));
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("detail-panel").getByRole("heading", { level: 2, name: "Can't reach TrailBlaze" })).toBeVisible({ timeout: 20_000 });
    results = await new AxeBuilder({ page }).include('[data-testid="detail-panel"]').withRules(["heading-order"]).analyze();
    expect(results.violations).toEqual([]);
  });

  test("the itinerary error shows its message once", async ({ page }) => {
    await page.route("**/api/itineraries/generate", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "boom" }) }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("plan-trip").click();
    await page.getByTestId("itinerary-generate").click();
    const err = page.getByRole("alert").filter({ hasText: "Couldn't build the itinerary" });
    await expect(err).toBeVisible();
    await expect(page.getByText(/Couldn't build the itinerary/)).toHaveCount(1);
  });

  test("Saved with the backend down shows an error and no fake Unrated rows, then recovers on Retry", async ({ page }) => {
    await page.addInitScript(([key, ids]) => localStorage.setItem(key, JSON.stringify(ids)), ["trailblaze_favorites", ["cotrex:28996873", "osm:999999"]] as const);
    let down = true;
    await page.route("**/api/trails/by-id/**", (route) => (down ? route.abort("connectionrefused") : route.fallback()));
    await page.route("**/api/trails/featured**", (route) => (down ? route.abort("connectionrefused") : route.fallback()));
    await page.goto("/?tab=saved");
    const saved = page.getByTestId("app-panel");
    await expect(saved.getByRole("heading", { name: "Can't reach TrailBlaze" })).toBeVisible({ timeout: 20_000 });
    await expect(saved.getByTestId("error-retry")).toBeVisible();
    await expect(saved.getByText("Unrated")).toHaveCount(0);
    await expect(saved.getByText("cotrex:28996873")).toHaveCount(0);
    await expect(saved.getByTestId("trail-card")).toHaveCount(0);
    await expect(saved.getByText("No saved trails yet")).toHaveCount(0);
    down = false;
    await saved.getByTestId("error-retry").click();
    await expect(saved.getByTestId("saved-list").getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(saved.getByRole("heading", { name: "Can't reach TrailBlaze" })).toHaveCount(0);
  });
});
