import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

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
    await page.goto("/");

    // Explore opens at peek on mobile: the list is behind the handle until the sheet is raised.
    const card = page.getByTestId("trail-card").first();
    const retry = page.getByTestId("error-retry");
    await expect(page.getByTestId("results-count")).toBeVisible();
    await page.waitForTimeout(1500);
    await shot("01", "explore");

    if (isMobile) {
      await page.getByTestId("sheet-handle").click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "half");
    }
    await expect(card.or(retry)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    if (isMobile) await shot("06", "explore-half");

    // Save the first trail so the Saved tab has content.
    if (await card.isVisible()) {
      await card.getByTestId("save-trail").click();

      // Trail detail: click the first trail card.
      await card.getByRole("button").first().click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      await page.waitForTimeout(2000);
      await shot("02", "trail-detail");
      await page.getByTestId("detail-back").first().click();
      await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    }

    // Explore states: raised sheet, Unrated filter, scrolled (virtualized) list, the collapsed extras opened.
    if (isMobile) {
      await page.getByTestId("sheet-handle").click();
      await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
    }
    await page.waitForTimeout(500);
    await shot("07", "explore-full");
    await page.getByTestId("filter-chip-unrated").click();
    await page.waitForTimeout(600);
    await shot("08", "explore-unrated");
    await page.getByTestId("filter-chip-unrated").click();
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 8000;
    });
    await page.waitForTimeout(600);
    await shot("09", "explore-scrolled");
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
    await page.waitForTimeout(500);
    await shot("05", "me");
  });
});
