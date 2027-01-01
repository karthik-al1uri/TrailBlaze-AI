import { test, expect, type Page } from "./fixtures";
import { searchAndWait } from "./helpers";
import { mockAi, mockExternal, signedOut, stubTiles } from "./mocks";

// App shell behaviour (Stage 3 phase 2). Hits the real backend for the trail list;
// no AI endpoint is called. Map tiles are not stubbed here because nothing asserts on them.

async function waitForList(page: Page) {
  await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
}

/** On mobile Explore opens at peek in older layouts; raise the sheet so the list is on screen (a no-op at half). */
async function raiseSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  if ((await panel.getAttribute("data-snap")) === "peek" && (await page.getByTestId("sheet-handle").isVisible())) {
    await page.getByTestId("sheet-handle").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
  }
}

async function openFirstTrail(page: Page): Promise<string> {
  await waitForList(page);
  await raiseSheet(page);
  await page.getByTestId("trail-card").first().getByRole("button").first().click();
  await expect(page.getByTestId("detail-panel")).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("trail")).not.toBeNull();
  return new URL(page.url()).searchParams.get("trail") as string;
}

test.describe("app shell @ci", () => {
  // Opening a trail calls narrate and similar (rate limited, paid): never the real ones.
  test.beforeEach(async ({ page }) => {
    await mockAi(page);
    await mockExternal(page);
    await stubTiles(page);
  });

  test("landmarks, headings and no arbitrary z-index", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("main")).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(1);
    await expect(page.getByRole("region", { name: "Map" })).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1, name: "TrailBlaze" })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Skip to map" })).toBeAttached();
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeAttached();
    const arbitraryZ = await page.evaluate(() => document.querySelectorAll('[class*="z-["]').length);
    expect(arbitraryZ).toBe(0);
  });

  test("Skip to content lands on the active tab panel on every tab, and on the detail when it is open", async ({ page }) => {
    await page.goto("/");
    for (const tab of ["explore", "saved", "ask", "me"] as const) {
      await page.getByTestId(`tab-${tab}`).click();
      const link = page.getByRole("link", { name: "Skip to content" });
      // The target exists on this tab.
      const href = (await link.getAttribute("href")) as string;
      expect(href).toBe(`#app-panel-${tab}`);
      await expect(page.locator(href)).toHaveCount(1);
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(href)).toBeFocused();
    }
    await page.goto("/?trail=cotrex:28996873");
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    const link = page.getByRole("link", { name: "Skip to content" });
    await expect(link).toHaveAttribute("href", "#detail-panel");
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("detail-panel")).toBeFocused();
  });

  test("tabs switch, update the URL and survive a reload", async ({ page }) => {
    await signedOut(page);
    await page.goto("/");
    await page.getByTestId("tab-saved").click();
    await expect(page).toHaveURL(/tab=saved/);
    await expect(page.getByText("No saved trails yet")).toBeVisible();
    await page.getByTestId("tab-ask").click();
    await expect(page).toHaveURL(/tab=ask/);
    await expect(page.getByTestId("ai-signin")).toBeVisible();
    await page.getByTestId("tab-me").click();
    await expect(page.getByTestId("me-signin")).toBeVisible();
    await page.getByTestId("tab-explore").click();
    expect(new URL(page.url()).searchParams.has("tab")).toBe(false);

    await page.goto("/?tab=me");
    await expect(page.getByTestId("me-signin")).toBeVisible();
  });

  test("sign-in button opens the sign-in sheet", async ({ page }) => {
    await signedOut(page);
    await page.goto("/?tab=me");
    await page.getByTestId("me-signin").click();
    await expect(page.getByRole("dialog", { name: "Sign in" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("opening a trail pushes history; Back closes it, Forward reopens it", async ({ page }) => {
    await page.goto("/");
    const id = await openFirstTrail(page);
    await page.goBack();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("trail")).toBe(false);
    await page.goForward();
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    expect(new URL(page.url()).searchParams.get("trail")).toBe(id);
  });

  test("the detail Back button returns to the list", async ({ page }) => {
    await page.goto("/");
    await openFirstTrail(page);
    await page.getByTestId("detail-back").first().click();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.has("trail")).toBe(false);
    await expect(page.getByTestId("explore-home")).toBeVisible();
  });

  test("a shared link opens the full trail, not a stub", async ({ page }) => {
    await page.goto("/");
    const id = await openFirstTrail(page);
    await page.goto(`/?trail=${encodeURIComponent(id)}`);
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    // A full record has a name heading and loads without the list having been used.
    await expect(page.getByTestId("detail-panel").getByRole("heading", { level: 2 }).first()).toBeVisible();
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 15_000 });
  });

  test("an unknown trail id says so and Back works", async ({ page }) => {
    await page.goto("/?trail=cotrex:does-not-exist-000");
    await expect(page.getByText("We couldn't find that trail")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("detail-back").click();
    await expect(page.getByTestId("detail-panel")).toHaveCount(0);
  });

  for (const [label, param] of [["prefixed unknown id", "nope:123"], ["unknown plain name", "No Such Trail"]]) {
    test(`unknown deep link (${label}) shows not-found and requests no detail data`, async ({ page }) => {
      const detailCalls: string[] = [];
      page.on("request", (r) => {
        if (/\/api\/trails\/(crowd|seasonal|best-day)/.test(r.url())) detailCalls.push(r.url());
      });
      await page.goto(`/?trail=${encodeURIComponent(param)}`);
      await expect(page.getByText("We couldn't find that trail")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("trail-detail")).toHaveCount(0);
      await page.waitForTimeout(1000);
      expect(detailCalls).toEqual([]);
    });
  }

  test("saving a trail writes the favorites key and lists it in Saved", async ({ page }) => {
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "easy");
    await page.getByTestId("trail-card").first().getByTestId("save-trail").click();
    const stored = await page.evaluate(() => localStorage.getItem("trailblaze_favorites"));
    expect(JSON.parse(stored as string)).toHaveLength(1);
    await page.getByTestId("tab-saved").click();
    await expect(page.getByTestId("saved-list").getByTestId("trail-card")).toHaveCount(1);
  });

  test("ask tab has one header and the input sits above the nav", async ({ page }, testInfo) => {
    await page.goto("/?tab=ask");
    const input = page.getByTestId("chat-input");
    await expect(input).toBeVisible();
    await expect(page.getByTestId("chat-send")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ask AI", level: 2 })).toHaveCount(1);
    if (testInfo.project.name === "mobile") {
      const nav = await page.getByRole("navigation", { name: "Main" }).boundingBox();
      const box = await input.boundingBox();
      expect(nav).not.toBeNull();
      expect(box).not.toBeNull();
      expect((box as { y: number; height: number }).y + (box as { height: number }).height).toBeLessThanOrEqual(
        (nav as { y: number }).y,
      );
    }
  });

  test("chat keeps the conversation when switching tabs", async ({ page }) => {
    await page.route("**/api/chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ answer: "Try Mesa Trail on a clear morning.", session_id: "s1", trails_referenced: [] }),
      }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("Where should I hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByText("Try Mesa Trail on a clear morning.")).toBeVisible();
    await page.getByTestId("tab-me").click();
    await page.getByTestId("tab-ask").click();
    await expect(page.getByText("Where should I hike?")).toBeVisible();
    await expect(page.getByText("Try Mesa Trail on a clear morning.")).toBeVisible();
  });

  test("mobile sheet defaults per tab", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "sheet snaps are mobile only");
    await page.goto("/");
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "half"); // the search home
    await page.getByTestId("tab-saved").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
    await page.getByTestId("tab-ask").click();
    await expect(panel).toHaveAttribute("data-snap", "full");
    await page.getByTestId("tab-me").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
    await expect(page.getByTestId("tab-me")).toHaveAttribute("aria-current", "page");
    await page.getByTestId("tab-explore").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
  });

  test("mobile nav items are at least 44px", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "bottom nav is mobile only");
    await page.goto("/");
    for (const id of ["explore", "saved", "ask", "me"]) {
      const box = await page.getByTestId(`tab-${id}`).boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
  });

  test("mobile Explore home: every control is at least 44px", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "mobile tap targets");
    await page.goto("/");
    await waitForList(page);
    await raiseSheet(page);
    await page.getByTestId("explore-more").locator("summary").click();
    await expect(page.getByTestId("conditions-feed").or(page.getByText("No trail conditions reported yet."))).toBeVisible({ timeout: 15_000 });
    const small = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="app-panel"]') as HTMLElement;
      const out: string[] = [];
      panel.querySelectorAll<HTMLElement>("button, a[href], input, select, summary").forEach((el) => {
        if (el.closest(".leaflet-container")) return;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || cs.visibility === "hidden") return;
        // Only controls inside the visible part of the sheet.
        const pr = panel.getBoundingClientRect();
        if (r.bottom < pr.top || r.top > pr.bottom) return;
        if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName} ${el.textContent?.trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      });
      return out;
    });
    expect(small).toEqual([]);
  });

  test("Saved: select two saved trails and compare them", async ({ page }) => {
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "easy");
    const cards = page.getByTestId("trail-card");
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      names.push(((await cards.nth(i).getByRole("heading").textContent()) ?? "").trim());
      await cards.nth(i).getByTestId("save-trail").click();
    }
    await page.getByTestId("tab-saved").click();
    const toggles = page.getByTestId("saved-compare-toggle");
    await expect(toggles).toHaveCount(2);
    const button = page.getByTestId("saved-compare-button");
    await expect(button).toBeDisabled();
    await toggles.nth(0).check();
    await expect(button).toBeDisabled();
    await toggles.nth(1).check();
    await expect(button).toBeEnabled();
    await expect(button).toHaveText("Compare"); // no number on the button
    await button.click();
    const cmp = page.getByTestId("trail-comparison");
    await expect(cmp).toBeVisible();
    for (const n of names) await expect(cmp.getByText(n, { exact: true }).first()).toBeVisible();
  });

  test("fitness: unfit trails are labelled, the toggle hides them with a count, off restores", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "trailblaze_fitness",
        JSON.stringify({
          fitness_level: "beginner",
          max_distance_miles: 1,
          max_elevation_gain_ft: 100,
          pace_min_per_mile: 30,
          preferred_surface: "any",
          _filterOn: false,
        }),
      );
    });
    await page.goto("/");
    await waitForList(page);
    await searchAndWait(page, "easy");
    const flagged = page.getByTestId("trail-card").filter({ hasText: "Above your fitness level" });
    await expect(flagged.first()).toBeVisible();
    const toggle = page.getByTestId("fitness-toggle");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("fitness-hidden")).toContainText("trails are hidden (above your fitness level)");
    await expect(flagged).toHaveCount(0);
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("trailblaze_fitness"))) as string)._filterOn).toBe(true);
    await toggle.click();
    await expect(page.getByTestId("fitness-hidden")).toHaveCount(0);
    await expect(flagged.first()).toBeVisible();
  });
});
