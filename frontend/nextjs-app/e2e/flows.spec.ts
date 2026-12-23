import fs from "node:fs";
import { test, expect, type Page } from "./fixtures";
import {
  MESA,
  detailTab,
  expectNoSeriousA11y,
  expectSameCount,
  findCard,
  fullSheet,
  listCount,
  openTrail,
  raiseSheet,
  waitForList,
} from "./helpers";
import { mockAll } from "./mocks";

// The eight user flows (design system section 10), at both viewports, with the AI routes and every
// external service mocked. Each flow asserts the visible outcome and runs axe on the resulting
// screen. They use Mesa Trail (cotrex:28996873), which exists in the dev database and in the CI
// seed, and only counts or properties that hold on both.

const UNAVAILABLE_TEXT = "The assistant is unavailable right now. Try again in a minute.";

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

async function openExplore(page: Page) {
  await page.goto("/");
  await waitForList(page);
  await raiseSheet(page);
}

test.describe("flows @ci", () => {
  test("1 search: 'Mesa' narrows the list, finds Mesa Trail, and the map count equals the list count", async ({ page }) => {
    await openExplore(page);
    const total = await expectSameCount(page);
    await page.getByTestId("explore-search").fill("Mesa");
    await expect.poll(() => listCount(page)).toBeLessThan(total);
    const narrowed = await expectSameCount(page);
    expect(narrowed).toBeGreaterThan(0);
    await expect(await findCard(page, "Mesa Trail")).toBeVisible();
    await expectNoSeriousA11y(page);

    // Clearing the box brings everything back, on both counts.
    await page.getByTestId("explore-search").fill("");
    await expectSameCount(page, total);
  });

  test("2 filter: the Hard chip leaves only Hard trails and updates the count", async ({ page, request }) => {
    await openExplore(page);
    const total = await expectSameCount(page);
    const hard = page.getByTestId("filter-chip-hard");
    await hard.click();
    await expect(hard).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => listCount(page)).toBeLessThan(total);
    const filtered = await expectSameCount(page);
    expect(filtered).toBeGreaterThan(0);

    // The count is exactly the number of Hard trails the API holds.
    const featured = (await (await request.get("/api/trails/featured")).json()) as { trails: { difficulty?: string }[] };
    expect(filtered).toBe(featured.trails.filter((t) => (t.difficulty ?? "").toLowerCase() === "hard").length);

    // Every card that is on screen says Hard.
    const cards = page.getByTestId("trail-card");
    expect(await cards.count()).toBeGreaterThan(0);
    const badges = await cards.getByTestId("difficulty-badge").allTextContents();
    expect(badges.length).toBe(await cards.count());
    expect(badges.every((b) => b === "Hard")).toBe(true);
    await expectNoSeriousA11y(page);

    // Toggling the chip off restores the list.
    await hard.click();
    await expectSameCount(page, total);
  });

  test("3 open trail: a card opens the detail on the Overview tab and puts ?trail= in the URL", async ({ page }) => {
    await openExplore(page);
    const total = await expectSameCount(page);
    await page.getByTestId("explore-search").fill("Mesa");
    await expect.poll(() => listCount(page)).toBeLessThan(total); // the debounced search has been applied
    const card = await findCard(page, "Mesa Trail");
    await card.getByRole("button", { name: "Mesa Trail", exact: true }).click();
    await expect(page.getByTestId("trail-detail")).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail");
    await expect(detailTab(page, "overview")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("detail-panel-overview")).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("trail")).toBe(MESA);
    await expect(page.getByTestId("ai-summary")).toContainText("A mocked two-sentence preview");
    await expectNoSeriousA11y(page);
  });

  test("4 view route: the Route tab shows the elevation profile and the route is drawn on the map", async ({ page }) => {
    await openTrail(page);
    const lines = page.locator(".leaflet-overlay-pane path.leaflet-interactive");
    await detailTab(page, "route").click();
    await expect(detailTab(page, "route")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("detail-panel-route").getByText("Mapped route", { exact: true })).toBeVisible();
    // The selected trail's segments plus the start and end dots are vector layers on the map.
    await expect.poll(() => lines.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    await expectNoSeriousA11y(page);
  });

  test("5 download GPX: the button downloads a .gpx file with track segments", async ({ page }) => {
    await openTrail(page);
    await detailTab(page, "route").click();
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
    await fullSheet(page);
    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("gpx-download").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("Mesa_Trail.gpx");
    const xml = fs.readFileSync(await download.path(), "utf8");
    expect(xml).toContain("<trkseg>");
    expect(xml).toContain("<gpx");
    await expect(page.getByText("Downloaded Mesa_Trail.gpx")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("6 save: the heart saves the trail, the Saved tab lists it, and it survives a reload", async ({ page }) => {
    await openTrail(page);
    const save = page.getByTestId("trail-detail").getByTestId("save-trail");
    await expect(save).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("detail-back").first().click();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await page.getByTestId("tab-saved").click();
    await expect(page).toHaveURL(/tab=saved/);
    const list = page.getByTestId("saved-list");
    await expect(list.getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible();
    await expect(list.getByTestId("save-trail")).toHaveAttribute("aria-pressed", "true");
    await expectNoSeriousA11y(page);

    await page.reload();
    await expect(page.getByTestId("saved-list").getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible({
      timeout: 20_000,
    });
  });

  test("7a ask AI: a mocked answer lists a trail chip and the chip opens that trail", async ({ page }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          answer: "Mesa Trail is a gentle option near Colorado Springs.",
          session_id: "flow-session",
          trails_referenced: [
            { trail_id: MESA, source: "cotrex", name: "Mesa Trail", difficulty: "easy", length_miles: 3.9 },
          ],
        }),
      }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("Which easy trail is near Colorado Springs?");
    await page.getByTestId("chat-send").click();
    const messages = page.getByTestId("chat-message");
    await expect(messages).toHaveCount(3); // greeting, question, answer
    await expect(messages.last()).toContainText("Mesa Trail is a gentle option");
    await expect(messages.nth(1)).toContainText("Which easy trail");
    await expect(page.getByTestId("chat-notice")).toHaveCount(0);
    await expectNoSeriousA11y(page);

    await messages.last().getByRole("button", { name: "Mesa Trail", exact: true }).click();
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail");
    await expect.poll(() => new URL(page.url()).searchParams.get("trail")).toBe(MESA);
    await expectNoSeriousA11y(page);
  });

  test("7b ask AI: an unavailable assistant shows a notice, not an answer", async ({ page }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ detail: "The assistant is unavailable right now.", reason: "assistant_unavailable" }),
      }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("What is a good easy hike?");
    await page.getByTestId("chat-send").click();
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toContainText(UNAVAILABLE_TEXT);
    await expect(notice).toHaveAttribute("data-kind", "unavailable");
    await expect(page.getByTestId("chat-message")).toHaveCount(2); // greeting and the question only
    await expect(notice.getByTestId("chat-retry")).toBeEnabled();
    await expectNoSeriousA11y(page);
  });

  test("8 share link: Share copies a ?trail= link that opens the full trail in a new page", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openTrail(page);
    await page.getByTestId("share-trail").click();
    await expect(page.getByText("Link copied")).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain("?trail=");
    expect(new URL(copied).searchParams.get("trail")).toBe(MESA);

    const other = await context.newPage();
    await mockAll(other);
    await other.goto(copied);
    await expect(other.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(other.getByTestId("detail-title")).toHaveText("Mesa Trail");
    for (const name of ["overview", "route", "conditions", "reviews"] as const) {
      await expect(detailTab(other, name)).toBeVisible();
    }
    await expect(other.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await expectNoSeriousA11y(other);
    await other.close();
  });
});
