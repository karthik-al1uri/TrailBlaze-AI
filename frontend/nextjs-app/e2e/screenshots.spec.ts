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

  test("home, trail detail, chat", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const isMobile = project === "mobile";
    const dir = shotsDir as string;
    fs.mkdirSync(dir, { recursive: true });
    const shot = (nn: string, name: string) =>
      page.screenshot({ path: path.join(dir, `${project}-${nn}-${name}.png`) });

    await stubTiles(page);
    await page.goto("/");

    // On mobile the trail list lives behind the Search tab.
    if (isMobile) await page.getByRole("button", { name: "Search" }).click();

    // Wait for the list or the error state.
    const card = page.getByTestId("trail-card").first();
    const retry = page.getByTestId("error-retry");
    await expect(card.or(retry)).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    await shot("01", "home");

    // Trail detail: click the first trail card (needs the list to have loaded).
    if (await card.isVisible()) {
      await card.click();
      await page.waitForTimeout(1500);
      await shot("02", "trail-detail");
    }

    // Chat.
    if (isMobile) {
      await page.getByRole("button", { name: "Chat" }).click();
    } else {
      await page.getByRole("button", { name: "Open AI Chat" }).click();
    }
    await expect(page.getByText("AI Trail Assistant")).toBeVisible();
    await page.waitForTimeout(500);
    await shot("03", "chat");
  });
});
