import { test, expect, type Page } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import { captureFeedback, mockAi } from "./mocks";

// 1x1 transparent PNG, served for every map tile request so tests never reach tile servers.
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  "base64",
);

const TILE_HOSTS = [
  "**/*.tile.openstreetmap.org/**",
  "**/*.tile.opentopomap.org/**",
  "**/*opentopomap.org/**",
  "**/*.arcgisonline.com/**",
  "**/server.arcgisonline.com/**",
  "**/*.nationalmap.gov/**",
  "**/*.waymarkedtrails.org/**",
];

async function stubTiles(page: Page) {
  for (const pattern of TILE_HOSTS) {
    await page.route(pattern, (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }),
    );
  }
}

const shotsDir = process.env.SHOTS_DIR;

test.describe("@shots screenshots", () => {
  test.skip(!shotsDir, "set SHOTS_DIR to capture screenshots");

  test("explore, detail, ask, saved, me", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const isMobile = project === "mobile";
    const dir = shotsDir as string;
    fs.mkdirSync(dir, { recursive: true });
    const shot = (nn: string, name: string) =>
      page.screenshot({ path: path.join(dir, `${project}-${nn}-${name}.png`) });

    await stubTiles(page);
    await mockAi(page);
    await page.goto("/");

    // The home first, then a result list to save from.
    await expect(page.getByTestId("explore-home")).toBeVisible();
    await page.waitForTimeout(1500);
    await shot("01", "explore");
    const card = page.getByTestId("trail-card").first();
    const retry = page.getByTestId("error-retry");
    await page.getByTestId("explore-search").fill("easy");
    await page.getByTestId("explore-search").press("Enter");
    await expect(card.or(retry)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    if (isMobile) await shot("06", "explore-results");

    // Save the first trail so the Saved tab has content.
    if (await card.isVisible()) {
      await card.getByTestId("save-trail").click();

      // Trail detail: click the first trail card.
      await card.getByRole("button").first().click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      await expect(page.getByTestId("ai-summary")).toContainText("mocked");
      await page.waitForTimeout(2000);
      await shot("02", "trail-detail");
      if (isMobile) {
        await page.getByTestId("sheet-handle").click();
        await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
        await page.waitForTimeout(500);
      }
      // Each detail tab (Overview first, then Route, Conditions, Reviews).
      let n = 11;
      for (const name of ["overview", "route", "conditions", "reviews"] as const) {
        await page.getByTestId(`detail-tab-${name}`).click();
        await page.waitForTimeout(name === "overview" ? 1000 : 2500);
        await shot(String(n++), `detail-${name}`);
      }
      // A trail with many segments: the profile spans the whole route and shows breaks.
      await page.goto("/?trail=cotrex:28996873");
      await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
      if (isMobile) {
        await page.getByTestId("sheet-handle").click();
        await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
        await page.waitForTimeout(500);
      }
      await page.getByTestId("detail-tab-route").click();
      await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await shot("15", "detail-route-mesa");
      await page.goto("/");
      await expect(card).toBeAttached({ timeout: 30_000 });
      await page.getByTestId("tab-explore").click();
      await card.getByRole("button").first().click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      await page.getByTestId("detail-back").first().click();
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    }

    // Explore states: a result list, scrolled (virtualized), then the home with the extras opened.
    await page.getByTestId("explore-search").fill("easy");
    await page.getByTestId("explore-search").press("Enter");
    await expect(page.getByTestId("trail-list")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await shot("07", "explore-full");
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 8000;
    });
    await page.waitForTimeout(600);
    await shot("09", "explore-scrolled");
    await page.getByTestId("explore-clear").click();
    await page.getByTestId("explore-more").locator("summary").click();
    await page.waitForTimeout(1500);
    await shot("10", "explore-more");
    await page.getByTestId("explore-more").locator("summary").click();

    await page.getByTestId("tab-saved").click();
    await expect(page.getByRole("heading", { name: "Saved", level: 2 })).toBeVisible();
    await page.waitForTimeout(500);
    await shot("04", "saved");

    await page.getByTestId("tab-ask").click();
    await expect(page.getByTestId("chat-input")).toBeVisible();
    await page.waitForTimeout(500);
    await shot("03", "ask");

    await page.getByTestId("tab-me").click();
    await expect(page.getByTestId("me-signin")).toBeVisible();
    await expect(page.getByTestId("report-problem")).toBeVisible();
    await page.waitForTimeout(500);
    await shot("05", "me"); // mobile: the version badge sits under the credits; desktop: in the panel footer
    await expect(page.getByTestId("app-version")).toBeVisible();

    // Report a problem: empty, filled, and the server's rate-limit message (never sent to the backend).
    await captureFeedback(page, {
      status: 429,
      headers: { "Retry-After": "60" },
      body: { detail: "Too many reports. Please try again later.", limit: "5/minute" },
    });
    await page.getByTestId("report-problem").click();
    await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
    await page.waitForTimeout(300);
    await shot("26", "report-problem");
    await page.getByLabel("What went wrong?").fill("The route line did not show up after I tapped Show on map.");
    await page.getByTestId("report-send").click();
    await expect(page.getByTestId("report-error")).toBeVisible();
    await shot("27", "report-problem-error");
  });

  // Map layers (phase 6): default, Satellite with Routes and Crowds on, and the mobile Layers sheet.
  test("map layers", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const isMobile = project === "mobile";
    const dir = shotsDir as string;
    fs.mkdirSync(dir, { recursive: true });
    const shot = (nn: string, name: string) =>
      page.screenshot({ path: path.join(dir, `${project}-${nn}-${name}.png`) });

    await stubTiles(page);
    await mockAi(page);
    await page.goto("/");
    await expect(page.locator(".leaflet-marker-icon").first()).toBeAttached({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot("20", "map-default");

    const scope = isMobile ? page.getByTestId("layers-sheet") : page.getByTestId("layer-bar");
    if (isMobile) {
      await page.getByTestId("layers-button").click();
      await expect(scope).toBeVisible();
      await page.waitForTimeout(300);
      await shot("22", "map-layers-sheet");
    }
    await scope.getByTestId("base-satellite").click();
    await scope.getByTestId("overlay-routes").click();
    await scope.getByTestId("overlay-crowds").click();
    if (isMobile) {
      await page.waitForTimeout(300);
      await shot("23", "map-layers-sheet-satellite");
      await page.getByTestId("layers-close").click();
    }
    await page.waitForTimeout(800);
    await shot("21", "map-satellite-routes");

    // Keyboard focus on a marker, from the map.
    await page.getByTestId("trail-map").focus();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.classList.contains("leaflet-marker-icon") ?? false)) break;
    }
    await page.waitForTimeout(300);
    await shot("24", "map-marker-focus");
  });
  // Dark mode (phase 8): Explore, detail, Ask, Me and the Layers sheet, with the forced attribute.
  test("dark mode", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const isMobile = project === "mobile";
    const dir = shotsDir as string;
    fs.mkdirSync(dir, { recursive: true });
    const shot = (nn: string, name: string) =>
      page.screenshot({ path: path.join(dir, `${project}-dark-${nn}-${name}.png`) });

    await page.addInitScript(() => localStorage.setItem("trailblaze_theme", "dark"));
    await stubTiles(page);
    await mockAi(page);
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          answer: "Try **Mesa Trail** for an easy walk with **flat footing** and big views.\n\n- Start early\n- Bring water",
          session_id: "dark-shots",
          trails_referenced: [],
        }),
      }),
    );
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
    await page.getByTestId("explore-search").fill("easy");
    await page.getByTestId("explore-search").press("Enter");
    await expect(page.getByTestId("trail-list")).toBeVisible({ timeout: 20_000 });
    if (isMobile) {
      await page.getByTestId("view-map").click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
    }
    await expect(page.locator(".leaflet-marker-icon").first()).toBeAttached({ timeout: 30_000 });
    await page.waitForTimeout(800);
    await shot("01", "explore");

    await page.goto("/?trail=cotrex:28996873");
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ai-summary")).toContainText("mocked");
    await page.waitForTimeout(1500);
    await shot("02", "detail");
    if (isMobile) {
      await page.getByTestId("sheet-handle").click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
    }
    await page.getByTestId("detail-tab-route").click();
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    await shot("03", "detail-route");

    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("An easy hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-message")).toHaveCount(3);
    await page.waitForTimeout(500);
    await shot("04", "ask");

    await page.goto("/?tab=me");
    await expect(page.getByTestId("report-problem")).toBeVisible();
    await page.waitForTimeout(500);
    await shot("05", "me");

    if (isMobile) {
      await page.goto("/");
      await page.getByTestId("layers-button").click();
      await expect(page.getByTestId("layers-sheet")).toBeVisible();
      await page.waitForTimeout(500);
      await shot("06", "layers-sheet");
    }
  });

  // Stage 3.5: the search-first Explore, in light and dark, at both sizes.
  for (const theme of ["light", "dark"] as const) {
    test(`stage 3.5 search screens (${theme})`, async ({ page }, testInfo) => {
      const project = testInfo.project.name;
      const isMobile = project === "mobile";
      const dir = shotsDir as string;
      fs.mkdirSync(dir, { recursive: true });
      const shot = (name: string) => page.screenshot({ path: path.join(dir, `${project}-${theme}-${name}.png`) });
      const search = async (text: string) => {
        await page.getByTestId("explore-search").fill(text);
        await page.getByTestId("explore-search").press("Enter");
        await expect(page.getByTestId("results-count")).not.toHaveText("Searching…", { timeout: 20_000 });
        await page.waitForTimeout(1800);
      };

      await page.addInitScript((t) => localStorage.setItem("trailblaze_theme", t), theme);
      await stubTiles(page);
      await mockAi(page);
      await page.goto("/");
      await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("featured").getByTestId("trail-card").first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1500);
      await shot("1-home");

      await search("Mesa Trail");
      await expect(page.getByTestId("suggestions")).toBeVisible({ timeout: 20_000 });
      await shot("2-specific-trail");
      if (isMobile) {
        await page.getByTestId("view-map").click();
        await page.waitForTimeout(900);
        await shot("5-pin-card-map");
      }

      await search("easy dog-friendly near Boulder");
      await shot("3-place");

      await search("Mesa Trailx Qqq");
      await expect(page.getByTestId("no-match")).toBeVisible();
      await shot("4-no-match");
    });
  }
});
