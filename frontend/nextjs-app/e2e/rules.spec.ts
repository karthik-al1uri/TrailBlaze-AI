import { test, expect, type Page } from "./fixtures";
import { expectNoSeriousA11y, isMobile, openTrail } from "./helpers";
import { E2E_ADMIN, mockAi, signInAs, stubTiles } from "./mocks";
import { displayManager } from "../src/lib/manager";

// Owner rules: data sources are never shown per trail or as the manager, and build info lives only
// in Me, About and /admin. Trail data comes from the real backend; by-id is patched for the manager.

test.describe("displayManager @ci", () => {
  test("hides sources and placeholders", () => {
    for (const v of [null, undefined, "", "  ", "Unknown", "N/A", "OSM", "OpenStreetMap", "OpenStreetMap Contributors", "COTREX", "USFS", "usfs", "NPS"]) {
      expect(displayManager(v), String(v)).toBeNull();
    }
  });

  test("shows and cleans real managers", () => {
    expect(displayManager("Arapaho & Roosevelt NF")).toBe("Arapaho and Roosevelt National Forests");
    expect(displayManager("Grand Mesa / Uncompahgre / Gunnison NF")).toBe("Grand Mesa, Uncompahgre and Gunnison National Forests");
    expect(displayManager("Routt NF")).toBe("Routt National Forest");
    expect(displayManager("USFS Gunnison Ranger District")).toBe("Gunnison Ranger District");
    expect(displayManager("Rocky Mountain National Park")).toBe("Rocky Mountain National Park");
    expect(displayManager("Boulder County Parks & Open Space")).toBe("Boulder County Parks & Open Space");
    expect(displayManager("City of Boulder OSMP")).toBe("City of Boulder OSMP");
    expect(displayManager("BLM Grand Junction Field Office")).toBe("BLM Grand Junction Field Office");
  });
});

async function openWithManager(page: Page, manager: string | null) {
  await page.route("**/api/trails/by-id/**", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const t = body.trail ?? body;
    t.manager = manager;
    await route.fulfill({ response: res, json: body.trail ? { ...body, trail: t } : t });
  });
  await openTrail(page);
}

test.beforeEach(async ({ page }) => {
  await stubTiles(page);
  await mockAi(page);
});

test.describe("data sources stay out of the trail UI @ci", () => {
  test("the detail header has no source label", async ({ page }) => {
    await openWithManager(page, "Boulder County Parks & Open Space");
    const header = page.getByTestId("trail-detail").locator("header").first();
    await expect(header).toBeVisible();
    for (const label of ["OpenStreetMap", "COTREX", "USFS", "NPS", "Esri", "Waymarked Trails"]) {
      await expect(header).not.toContainText(label);
    }
  });

  test("a source as manager hides the Managed by row", async ({ page }) => {
    await openWithManager(page, "OpenStreetMap Contributors");
    await expect(page.getByTestId("trail-detail").getByText("Elevation gain").or(page.getByText("Length", { exact: true })).first()).toBeVisible();
    await expect(page.getByTestId("trail-detail").getByText("Managed by")).toHaveCount(0);
    await expect(page.getByTestId("trail-detail")).not.toContainText("OpenStreetMap Contributors");
  });

  test("a real manager is shown", async ({ page }) => {
    await openWithManager(page, "Arapaho & Roosevelt NF");
    const detail = page.getByTestId("trail-detail");
    await expect(detail.getByText("Managed by")).toBeVisible();
    await expect(detail).toContainText("Arapaho and Roosevelt National Forests");
  });
});

test.describe("build info placement @ci", () => {
  test("the panel footer has no version", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("app-panel")).toBeVisible();
    await expect(page.getByTestId("app-version")).toHaveCount(0);
  });

  test("Me, About shows the version and the credits; the map credits stay", async ({ page }, testInfo) => {
    await page.goto("/?tab=me");
    await expect(page.getByRole("heading", { name: "About" })).toBeVisible();
    await expect(page.getByTestId("app-version")).toHaveText(/^v\d+\.\d+\.\d+( · [0-9a-f]{7})?$/);
    const credits = page.getByTestId("about-credits");
    for (const t of ["© OpenStreetMap contributors (ODbL)", "COTREX (Colorado Parks and Wildlife)", "USFS", "NPS", "Esri", "Waymarked Trails"]) {
      await expect(credits).toContainText(t);
    }
    await expect(page.getByRole("link", { name: "Privacy notice" })).toBeVisible();
    if (!isMobile(testInfo)) {
      await expect(page.getByTestId("map-attribution")).toBeVisible();
    } else {
      await expect(page.getByTestId("map-attribution")).toBeAttached();
    }
  });

  test("the map credits are visible on Explore", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("map-attribution")).toBeVisible();
    await expect(page.getByTestId("map-attribution")).toContainText("© OpenStreetMap contributors");
    await expect(page.getByTestId("map-credits-button")).toBeVisible();
  });

  for (const theme of ["light", "dark"] as const) {
    test(`Me has no serious accessibility violations (${theme})`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem("trailblaze_theme", t), theme);
      await page.goto("/?tab=me");
      await expect(page.getByTestId("about-credits")).toBeAttached();
      await page.getByTestId("about-credits").scrollIntoViewIfNeeded();
      await expectNoSeriousA11y(page, undefined, true);
    });
  }

  test("/admin shows the build", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    await page.route("**/api/admin/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await page.goto("/admin");
    await expect(page.getByTestId("admin-build")).toHaveText(/^Build v\d+\.\d+\.\d+( · [0-9a-f]{7})?$/);
  });
});
