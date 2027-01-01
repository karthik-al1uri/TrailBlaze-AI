import { test, expect } from "@playwright/test";
import { searchAndWait, waitForList } from "./helpers";

// Read-only production smoke test (.github/workflows/prod-smoke.yml, every 6 hours).
// Tagged @prod-smoke: playwright.config.ts leaves it out of every normal run; only the workflow
// (E2E_PROD_SMOKE=1, E2E_BASE_URL=<production site>) runs it. It never signs in, never uses the
// test auth hook and never writes: the two POST routes a page could fire on its own (client
// errors, feedback) are answered locally so not even an error report reaches production data.

test.beforeEach(async ({ page }) => {
  await page.route("**/api/client-errors", (route) => route.fulfill({ status: 204 }));
  await page.route("**/api/feedback", (route) => route.fulfill({ status: 204 }));
});

test.describe("production smoke @prod-smoke", () => {
  test("home loads and shows trails", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await waitForList(page);
  });

  test("search 'Mesa' returns results and a trail opens", async ({ page }) => {
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "Mesa");
    const card = page.getByTestId("trail-card").first();
    await expect(card).toBeVisible({ timeout: 20_000 });
    // A single match is selected by the search itself; otherwise pick the first card.
    const title = page.getByTestId("pin-card-title");
    await title.waitFor({ timeout: 3_000 }).catch(() => undefined);
    if (!(await title.isVisible())) await card.getByRole("button").first().click();
    await expect(title).toBeVisible();
    await page.getByTestId("pin-card-view").click();
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
  });

  test("signed-out Ask AI shows the sign-in prompt", async ({ page }) => {
    await page.goto("/?tab=ask");
    await expect(page.getByTestId("ai-signin")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("chat-input")).toHaveCount(0);
  });

  test("/privacy loads", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { level: 1, name: "Privacy notice" })).toBeVisible();
  });

  test("backend health: /api/health (same handler as /health) and /api/health/deep return 200", async ({ request }) => {
    const health = await request.get("/api/health");
    expect(health.status(), await health.text()).toBe(200);
    const deep = await request.get("/api/health/deep");
    expect(deep.status(), await deep.text()).toBe(200);
    expect((await deep.json()).status).toMatch(/healthy|starting/);
  });
});
