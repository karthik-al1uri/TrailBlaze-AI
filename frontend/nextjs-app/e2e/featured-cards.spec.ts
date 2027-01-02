import { test, expect } from "./fixtures";
import { mockAll } from "./mocks";

// The home's Featured row draws from the small /api/trails/featured/cards answer; the full list
// (/api/trails/featured) loads after it. Real backend, except where a route is delayed or failed.

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

test("@ci the Featured row draws from the small answer while the full list is still loading", async ({ page }) => {
  const order: string[] = [];
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.pathname === "/api/trails/featured/cards") order.push("cards");
    else if (u.pathname === "/api/trails/featured") order.push("full");
  });
  await page.route((u) => u.pathname === "/api/trails/featured", async (route) => {
    await new Promise((r) => setTimeout(r, 6_000)); // a slow full list
    await route.continue().catch(() => undefined);
  });
  await page.goto("/");
  await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
  const cards = page.getByTestId("featured").getByTestId("trail-card");
  await expect(cards.first()).toBeVisible({ timeout: 4_000 }); // well before the 6 s list
  expect(order[0]).toBe("cards");
  await expect.poll(() => order.includes("full"), { timeout: 5_000 }).toBe(true);
  expect(order.indexOf("cards")).toBeLessThan(order.indexOf("full"));
  expect(await cards.count()).toBeLessThanOrEqual(8);
});

test("an older server without /featured/cards: the row fills from the full list", async ({ page }) => {
  await page.route("**/api/trails/featured/cards**", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/");
  await expect(page.getByTestId("featured").getByTestId("trail-card").first()).toBeVisible({ timeout: 20_000 });
});
