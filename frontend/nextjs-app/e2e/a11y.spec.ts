import { test, expect, type Page } from "./fixtures";
import { MESA, detailTab, expectNoSeriousA11y, isMobile, openTrail, raiseSheet, searchAndWait, waitForList } from "./helpers";
import { mockAll, signedOut } from "./mocks";
import AxeBuilder from "@axe-core/playwright";

/** Stricter than the sweep: 0 violations of any impact inside the open dialog (the page behind it is covered by the sweep). */
async function expectNoViolations(page: Page) {
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  const results = await new AxeBuilder({ page }).include("[role=dialog]").analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
}

// The axe sweep (design system section 9): 0 critical and 0 serious violations on every screen,
// at both viewports. AI and external services are mocked; the trail data is the real backend's.

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

/** No spinner or skeleton status left in `scope`: the data has arrived (or failed in its own words). */
async function loaded(page: Page, scope: string) {
  await expect(page.locator(`${scope} [role="status"]`).filter({ hasText: /^Loading/ })).toHaveCount(0, { timeout: 20_000 });
}

test.describe("a11y sweep @ci", () => {
  test("Explore", async ({ page }) => {
    await page.goto("/");
    await waitForList(page);
    await raiseSheet(page);
    await expectNoSeriousA11y(page);
  });

  test("Explore results: a place, a specific trail with its card and suggestions, a duplicate name, no match", async ({ page }, testInfo) => {
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "easy dog-friendly near Boulder");
    await expectNoSeriousA11y(page);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await expect(page.getByTestId("suggestions")).toBeVisible({ timeout: 20_000 });
    await expectNoSeriousA11y(page);
    await searchAndWait(page, "Cottonwood Trail");
    await expect(page.getByTestId("which-one")).toBeVisible();
    await expectNoSeriousA11y(page);
    await searchAndWait(page, "Mesa Trailx Qqq");
    await expect(page.getByTestId("no-match")).toBeVisible();
    await expectNoSeriousA11y(page);
    if (isMobile(testInfo)) {
      await searchAndWait(page, "Mesa Trail");
      await page.getByTestId("view-map").click();
      await expect(page.getByTestId("pin-card")).toBeVisible();
      await expectNoSeriousA11y(page);
    }
  });

  test("Explore while the list is loading", async ({ page }) => {
    await page.route("**/api/trails/featured**", async (route) => {
      await new Promise((r) => setTimeout(r, 4000));
      await route.continue().catch(() => undefined);
    });
    await page.goto("/");
    await expect(page.getByTestId("trail-list-loading")).toBeVisible();
    await raiseSheet(page);
    await expect(page.getByTestId("trail-list-loading")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("Explore with 'Explore more' open", async ({ page }) => {
    await page.goto("/");
    await waitForList(page);
    await raiseSheet(page);
    const more = page.getByTestId("explore-more");
    await more.locator("summary").click();
    await expect(more).toHaveAttribute("open", "");
    await expectNoSeriousA11y(page);
  });

  for (const name of ["overview", "route", "conditions", "reviews"] as const) {
    test(`trail detail: ${name} tab`, async ({ page }) => {
      await openTrail(page, MESA);
      if (name === "overview") await expect(page.getByTestId("ai-summary")).toContainText("A mocked two-sentence preview");
      await detailTab(page, name).click();
      await expect(detailTab(page, name)).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId(`detail-panel-${name}`)).toBeVisible();
      if (name === "route") await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
      // Overview keeps lazy placeholders below the fold; the other tabs must have finished loading.
      if (name !== "overview") await loaded(page, `[data-testid="detail-panel-${name}"]`);
      await expectNoSeriousA11y(page);
    });
  }

  test("Ask AI with a mocked answer", async ({ page }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          answer: "Try **Mesa Trail** for an easy walk.",
          session_id: "a11y",
          trails_referenced: [{ trail_id: MESA, source: "cotrex", name: "Mesa Trail", difficulty: "easy", length_miles: 3.9 }],
        }),
      }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("An easy hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-message")).toHaveCount(3);
    await expectNoSeriousA11y(page);
  });

  test("Ask AI with an unavailable notice", async ({ page }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "unavailable", reason: "assistant_unavailable" }),
      }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("An easy hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-notice")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("Saved, empty", async ({ page }) => {
    await page.goto("/?tab=saved");
    await expect(page.getByText("No saved trails yet")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("Saved, with items", async ({ page }) => {
    await page.addInitScript(([key, ids]) => localStorage.setItem(key, JSON.stringify(ids)), ["trailblaze_favorites", [MESA]] as const);
    await page.goto("/?tab=saved");
    await expect(page.getByTestId("saved-list").getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible({ timeout: 20_000 });
    await expectNoSeriousA11y(page);
  });

  test("Me", async ({ page }) => {
    await page.goto("/?tab=me");
    await expect(page.getByTestId("report-problem")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("Report a problem dialog", async ({ page }) => {
    await page.goto("/?tab=me");
    await page.getByTestId("report-problem").click();
    await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
    await expectNoSeriousA11y(page);
    await expectNoViolations(page);
    await page.getByLabel("What went wrong?").fill("Something odd.");
    await expectNoSeriousA11y(page);
    await expectNoViolations(page);
  });

  test("Sign-in sheet", async ({ page }) => {
    await signedOut(page);
    await page.goto("/?tab=me");
    await page.getByTestId("me-signin").click();
    await expect(page.getByRole("dialog", { name: "Sign in" })).toBeVisible();
    await expectNoSeriousA11y(page);
    await expectNoViolations(page);
  });

  test("Layers sheet (mobile)", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "the Layers sheet is mobile only; the desktop layer bar is on every other screen");
    await page.goto("/");
    await waitForList(page);
    await expect(page.getByTestId("trail-map")).toBeVisible();
    await page.getByTestId("layers-button").click();
    await expect(page.getByTestId("layers-sheet")).toBeVisible();
    await expectNoSeriousA11y(page);
  });
});
