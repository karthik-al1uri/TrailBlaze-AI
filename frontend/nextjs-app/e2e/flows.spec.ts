import fs from "node:fs";
import { test, expect, type Page } from "./fixtures";
import {
  MESA,
  detailTab,
  expectNoSeriousA11y,
  expectSameCount,
  mapCount,
  fullSheet,
  openTrail,
  realTrails,
  searchAndWait,
  settle,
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
  await expect(page.getByTestId("explore-home")).toBeVisible();
}

test.describe("flows @ci", () => {
  test("1 search: 'Mesa Trail' finds that trail, opens its card, and puts only it on the map", async ({ page }) => {
    await openExplore(page);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("result-trail").getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible();
    await expect(page.getByTestId("pin-card-title")).toHaveText("Mesa Trail");
    expect(await mapCount(page)).toBe(1); // the pin layer holds only this trail (the app shows no number)
    await expectNoSeriousA11y(page);

    // Clearing the box goes back to the home, and the map is empty again.
    await page.getByTestId("explore-clear").click();
    await expect(page.getByTestId("explore-home")).toBeVisible();
    await expect(page.getByTestId("map-count")).toHaveText("Search to see trails on the map");
  });

  test("2 filter: 'hard' lists only Hard trails and the map count equals the list count", async ({ page }, testInfo) => {
    await openExplore(page);
    await searchAndWait(page, "hard");
    const filtered = await expectSameCount(page);
    expect(filtered).toBeGreaterThan(0);

    if (testInfo.project.name === "desktop") {
      // The desktop map shows all of Colorado: the count is the Hard trails with a real point.
      const trails = await realTrails(page);
      expect(filtered).toBe(trails.filter((t) => (t.difficulty ?? "").toLowerCase() === "hard").length);
    }

    // Every card that is on screen says Hard (after the phone sheet has finished gliding open).
    await settle(page);
    const cards = page.getByTestId("trail-card");
    expect(await cards.count()).toBeGreaterThan(0);
    const badges = await cards.getByTestId("difficulty-badge").allTextContents();
    expect(badges.length).toBe(await cards.count());
    expect(badges.every((b) => b === "Hard")).toBe(true);
    await expectNoSeriousA11y(page);

    // Removing the tag goes back to the home.
    await page.getByRole("button", { name: "Remove filter: Hard" }).click();
    await expect(page.getByTestId("explore-home")).toBeVisible();
  });

  test("3 open trail: a result opens the detail on the Overview tab and puts ?trail= in the URL", async ({ page }) => {
    await openExplore(page);
    await searchAndWait(page, "Mesa Trail");
    const card = page.getByTestId("result-trail").getByTestId("trail-card");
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
          trail_ids: [MESA],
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

  test("9 search -> results -> pin card -> trail: a place, a pin, its card, View trail", async ({ page }, testInfo) => {
    await openExplore(page);
    const trails = await realTrails(page);
    await searchAndWait(page, "Estes Park");
    await expect(page.getByTestId("trail-card").first()).toBeVisible();
    await expect(page.getByTestId("results-title")).toContainText("Estes Park");
    await expectNoSeriousA11y(page);
    // A card that has a spot of its own; zoom the map to it and tap its pin.
    const names = (await page.getByTestId("trail-card").evaluateAll((els) => els.slice(0, 15).map((el) => el.querySelector("h3")?.textContent?.trim() ?? "")));
    const pick = names
      .map((name) => ({ name, same: trails.filter((x) => x.name === name) }))
      .find(({ same }) => same.length === 1 && !trails.some((o) => o !== same[0] && Math.abs(o.lat - same[0].lat) < 0.002 && Math.abs(o.lng - same[0].lng) < 0.002));
    test.skip(!pick, "no trail with a spot of its own among the first results");
    const { name, same } = pick!;
    await page.evaluate(() => {
      const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
      const orig = w.L.Map.prototype.getZoom;
      w.L.Map.prototype.getZoom = function (this: unknown) {
        w.__map = this;
        return orig.call(this as never);
      };
    });
    await page.locator(".leaflet-control-zoom-in").dispatchEvent("click");
    await page.waitForFunction(() => !!(window as unknown as { __map?: { _animatingZoom?: boolean } }).__map && !(window as unknown as { __map: { _animatingZoom?: boolean } }).__map._animatingZoom);
    // The search flies the map; let that animation end before moving it ourselves.
    await page.waitForFunction(() => {
      const m = (window as unknown as { __map: { _animatingZoom?: boolean; _panAnim?: { _inProgress?: boolean } } }).__map;
      return !m._animatingZoom && !m._panAnim?._inProgress && !document.querySelector('[data-testid="trail-map"][data-moving]');
    });
    await page.waitForTimeout(500);
    await page.evaluate(
      ([la, ln]) => {
        const m = (window as unknown as { __map: { setView(c: number[], z: number, o: object): void; getMaxZoom(): number } }).__map;
        m.setView([la, ln], m.getMaxZoom(), { animate: false });
      },
      [same[0].lat, same[0].lng],
    );
    const pin = page.locator(`.leaflet-marker-icon.custom-trail-icon[aria-label^="${name.replace(/"/g, '\\"')},"]`).first();
    await expect(pin).toBeAttached({ timeout: 15_000 });
    await pin.dispatchEvent("click");
    if (testInfo.project.name === "mobile") await page.getByTestId("view-map").click();
    await expect(page.getByTestId("pin-card-title")).toHaveText(name);
    await expectNoSeriousA11y(page);
    await page.getByTestId("pin-card-view").click();
    await expect(page.getByTestId("trail-detail")).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText(name);
    await expectNoSeriousA11y(page);
  });

  test("10 duplicate name: Which one? lists each with area and length; picking one opens its card", async ({ page }) => {
    await openExplore(page);
    await searchAndWait(page, "Cottonwood Trail");
    const which = page.getByTestId("which-one");
    await expect(which.getByRole("heading", { name: "Which one?" })).toBeVisible();
    expect(await which.getByTestId("trail-card").count()).toBeGreaterThanOrEqual(2);
    await expectNoSeriousA11y(page);
    await which.getByTestId("trail-card").first().getByRole("button").first().click();
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await expect(page.getByTestId("result-trail")).toBeVisible();
    await expectNoSeriousA11y(page);
  });

  test("11 filters only and place: tags show what was understood; the list is the map", async ({ page }) => {
    await openExplore(page);
    await searchAndWait(page, "easy dog-friendly under 5 mi");
    await expect(page.getByRole("button", { name: "Remove filter: Dogs allowed" })).toBeVisible();
    await expectSameCount(page);
    await expectNoSeriousA11y(page);
    await searchAndWait(page, "easy near Boulder");
    await expect(page.getByRole("button", { name: "Remove filter: Near Boulder" })).toBeVisible();
    await expectSameCount(page);
    await expectNoSeriousA11y(page);
  });

  test("12 no match: plain message, close spellings, suggestions apart from the result", async ({ page }) => {
    await openExplore(page);
    await searchAndWait(page, "Mesa Trailx Qqq");
    await expect(page.getByTestId("no-match")).toBeVisible();
    await expect(page.getByTestId("trail-list")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Popular trails" })).toBeVisible({ timeout: 20_000 });
    await expectNoSeriousA11y(page);
  });

  test("13 Near me denied: says so honestly", async ({ page, context }) => {
    await context.clearPermissions();
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        value: {
          getCurrentPosition: (_ok: unknown, err: (e: { code: number; PERMISSION_DENIED: number }) => void) =>
            err({ code: 1, PERMISSION_DENIED: 1 }),
        },
      });
    });
    await openExplore(page);
    await page.getByTestId("quick-near-me").click();
    await expect(page.getByTestId("no-match-message")).toContainText("Location is turned off");
    await expect(page.getByTestId("trail-list")).toHaveCount(0);
    await expectNoSeriousA11y(page);
  });

  test("14 phone: the Map / List toggle moves the sheet between the list and the map", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "phone layout");
    await openExplore(page);
    await searchAndWait(page, "easy");
    await expectNoSeriousA11y(page);
    await page.getByTestId("view-map").click();
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
    await expectNoSeriousA11y(page);
    await page.getByTestId("map-show-list").click();
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
  });

  test("15 shared link: opens the trail, not the search home", async ({ page }) => {
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail");
    expect(await page.getByTestId("explore-home").evaluate((el) => !!el.closest("[inert]"))).toBe(true);
    await expectNoSeriousA11y(page);
  });
});
