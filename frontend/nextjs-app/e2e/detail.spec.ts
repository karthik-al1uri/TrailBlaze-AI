import { test, expect, type Page } from "./fixtures";
import fs from "node:fs";
import { mockAi, mockExternal, stubTiles } from "./mocks";
import { estimateHikingTime } from "../src/features/trail/format";
import { countedRating, displayGainFt, displayLengthMi, displayTime } from "../src/features/trail/quality";
import { isExpiredPhoto } from "../src/features/trail/TrailPhotos";
import { timeAgo } from "../src/lib/time";

// Trail detail (Stage 3 phase 4): tabs, calls on open, lazy data, route and GPX, deep links.
// Real backend for trail data. narrate, similar, chat and the elevation service are mocked
// (rate limited and paid); POSTs are mocked so no test writes to the database.

const MESA = "cotrex:28996873";

test.beforeEach(async ({ page }) => {
  await stubTiles(page);
  // Weather, best-day, crowd and seasonal call Open-Meteo, which answers 429 under load: never live.
  // Tests that need their own answer register a route after this one (the later route wins).
  await mockExternal(page);
});

/** Calls to this app's own /api/* made after `since`, excluding the warm-up ping. */
function trackApi(page: Page) {
  const calls: { path: string; method: string; at: number }[] = [];
  const origin = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.origin !== origin || !u.pathname.startsWith("/api/") || u.pathname === "/api/warmup") return;
    calls.push({ path: u.pathname, method: r.method(), at: Date.now() });
  });
  return {
    calls,
    count: (re: RegExp) => calls.filter((c) => re.test(c.path)).length,
    reset: () => {
      calls.length = 0;
    },
  };
}

async function raiseSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  if ((await panel.getAttribute("data-snap")) === "peek" && (await page.getByTestId("sheet-handle").isVisible())) {
    await page.getByTestId("sheet-handle").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
  }
}

async function waitForList(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
  await raiseSheet(page);
}

const detail = (page: Page) => page.getByTestId("trail-detail");
const tab = (page: Page, name: "overview" | "route" | "conditions" | "reviews") => page.getByTestId(`detail-tab-${name}`);

async function openDeepLink(page: Page, param: string) {
  await page.goto(`/?trail=${encodeURIComponent(param)}`);
  await expect(detail(page)).toBeVisible({ timeout: 20_000 });
}

/** On mobile the sheet scrolls only at full; raise it so every control is reachable. */
async function fullSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  while ((await panel.getAttribute("data-snap")) !== "full" && (await page.getByTestId("sheet-handle").isVisible())) {
    await page.getByTestId("sheet-handle").click();
    await page.waitForTimeout(300);
  }
}

test.describe("trail detail: calls on open", () => {
  test("a card opens with at most 4 API calls, narrate exactly once, also after tab switches", async ({ page }) => {
    const ai = await mockAi(page);
    await waitForList(page);
    const api = trackApi(page);
    await page.getByTestId("trail-card").first().getByRole("button").first().click();
    await expect(detail(page)).toBeVisible();
    await expect(page.getByTestId("ai-summary")).toContainText("A mocked two-sentence preview");
    await page.waitForTimeout(3000);

    const names = api.calls.map((c) => `${c.method} ${c.path}`);
    expect(api.calls.length, names.join("\n")).toBeLessThanOrEqual(4);
    expect(api.count(/\/api\/trails\/narrate$/), names.join("\n")).toBe(1);
    expect(ai.narrate()).toBe(1);
    // Nothing from the lazy tabs or the lazy Overview sections.
    expect(api.count(/gpx-data|\/conditions|\/reviews|best-day|crowd|seasonal|\/api\/sun|similar|nearby|\/api\/photos/)).toBe(0);
    // geometry (shared by the map and the route thumbnail) once, weather once, narrate once.
    expect(api.count(/\/api\/geometry$/), names.join("\n")).toBe(1);
    expect(api.count(/\/api\/weather$/), names.join("\n")).toBe(1);
    expect(api.count(/by-id/)).toBe(0); // a list card is a full record

    await tab(page, "route").click();
    await tab(page, "overview").click();
    await tab(page, "route").click();
    await tab(page, "overview").click();
    await page.waitForTimeout(500);
    expect(ai.narrate()).toBe(1);
    expect(api.count(/\/api\/trails\/narrate$/)).toBe(1);
  });

  // A shared link: by-id + geometry + weather + narrate = 4 calls (the old alias resolves in the same by-id call).
  for (const [label, param] of [["a trail_id", MESA], ["an old alias", "usfs:n-greyrock"]] as const) {
    test(`a deep link by ${label} opens with at most 4 API calls`, async ({ page }) => {
      const ai = await mockAi(page);
      const api = trackApi(page);
      await openDeepLink(page, param);
      await expect(page.getByTestId("ai-summary")).toContainText("A mocked two-sentence preview");
      await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(3000);
      const names = api.calls.map((c) => `${c.method} ${c.path}`);
      // The Explore tab under the detail loads the trail list and recent conditions; they are not the detail's calls.
      const nonList = api.calls.filter((c) => !/\/api\/trails\/featured(\/cards)?$|\/api\/conditions\/recent$|\/api\/me$/.test(c.path));
      expect(nonList.length, names.join("\n")).toBeLessThanOrEqual(4);
      expect(api.count(/by-id/), names.join("\n")).toBe(1);
      expect(api.count(/\/api\/geometry$/), names.join("\n")).toBe(1);
      expect(api.count(/\/api\/weather$/), names.join("\n")).toBe(1);
      expect(api.count(/\/api\/trails\/narrate$/), names.join("\n")).toBe(1);
      expect(ai.narrate()).toBe(1);
      expect(api.count(/\/api\/photos|similar|nearby|gpx-data/)).toBe(0);
    });
  }

  test("each tab loads its own calls the first time it is shown, once", async ({ page }) => {
    await mockAi(page);
    await waitForList(page);
    const api = trackApi(page);
    await page.getByTestId("trail-card").first().getByRole("button").first().click();
    await expect(detail(page)).toBeVisible();
    await page.waitForTimeout(1500);
    api.reset();

    await tab(page, "route").click();
    await expect.poll(() => api.count(/gpx-data/)).toBe(1);
    expect(api.count(/\/conditions|\/reviews|best-day|crowd|seasonal/)).toBe(0);

    await tab(page, "conditions").click();
    await expect.poll(() => api.count(/\/api\/conditions\//)).toBe(1);
    await expect.poll(() => api.count(/best-day/) + api.count(/crowd/) + api.count(/seasonal/) + api.count(/\/api\/sun/)).toBe(4);
    expect(api.count(/\/api\/reviews/)).toBe(0);

    await tab(page, "reviews").click();
    await expect.poll(() => api.count(/\/api\/reviews\//)).toBe(2); // list + summary

    // Coming back to a tab uses the session cache.
    api.reset();
    await tab(page, "route").click();
    await tab(page, "conditions").click();
    await tab(page, "reviews").click();
    await page.waitForTimeout(800);
    expect(api.calls.map((c) => c.path)).toEqual([]);
  });

  // A short Overview used to put Similar in view on its own (cotrex:31761 on the dev database). Now nothing
  // beyond the opening calls fires until the button is clicked, however short the page is.
  for (const id of [MESA, "cotrex:31761"]) {
    test(`@ci ${id}: opens with at most 4 calls; Similar, Nearby and Photos load only after the button`, async ({ page }) => {
      const res = await page.request.get(`/api/trails/by-id/${encodeURIComponent(id)}`);
      test.skip(!res.ok(), `${id} is not in this database`);
      await mockAi(page);
      const api = trackApi(page);
      let similar = 0;
      await page.route("**/api/trails/similar/**", (route) => {
        similar += 1;
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ similar_trails: [] }) });
      });
      await openDeepLink(page, id);
      await expect(page.getByTestId("ai-summary")).toContainText("A mocked two-sentence preview");
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(3000); // the budget is "within 3 s of opening, without user action"
      const opening = api.calls.filter((c) => !/\/api\/trails\/featured(\/cards)?$|\/api\/conditions\/recent$|\/api\/me$/.test(c.path));
      expect(opening.length, opening.map((c) => c.path).join("\n")).toBeLessThanOrEqual(4);
      expect(similar).toBe(0);
      expect(api.count(/trails\/nearby|\/api\/photos/)).toBe(0);

      const button = page.getByTestId("show-more-trails");
      await expect(button).toHaveAttribute("aria-expanded", "false");
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await fullSheet(page);
      await button.click();
      await expect.poll(() => similar).toBe(1);
      await expect.poll(() => api.count(/trails\/nearby/)).toBe(1);
      await expect(page.getByTestId("similar")).toBeVisible();
    });
  }
});

test.describe("trail detail: Overview", () => {
  test("header, tabs, headings and the Trail summary label", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    const d = detail(page);
    await expect(d.getByRole("heading", { level: 2 })).toHaveText("Mesa Trail");
    await expect(page.getByTestId("detail-back")).toBeVisible();
    await expect(page.getByTestId("save-trail").last()).toBeVisible();
    await expect(page.getByTestId("share-trail")).toBeVisible();
    await expect(d.getByText("Easy", { exact: true }).first()).toBeVisible();
    await expect(d.getByText("COTREX")).toHaveCount(0); // sources are never shown per trail
    for (const t of ["overview", "route", "conditions", "reviews"] as const) await expect(tab(page, t)).toBeVisible();
    await expect(tab(page, "overview")).toHaveAttribute("aria-selected", "true");
    await expect(d.getByRole("heading", { level: 3, name: "Trail summary" })).toBeVisible();
    // Headings go h2 then h3 only: no h1 or h4 inside the detail.
    expect(await d.locator("h1, h4, h5").count()).toBe(0);
    await expect(d.getByRole("heading", { level: 3, name: "Weather" })).toBeVisible();
  });

  test("Save, Share and Compare keep working", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await mockAi(page);
    await openDeepLink(page, MESA);
    const save = detail(page).getByTestId("save-trail");
    await expect(save).toHaveAttribute("aria-pressed", "false");
    await save.click();
    await expect(save).toHaveAttribute("aria-pressed", "true");
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem("trailblaze_favorites"))) as string)).toContain(MESA);

    await page.getByTestId("share-trail").click();
    await expect(page.getByText("Link copied")).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(copied).searchParams.get("trail")).toBe(MESA);

    const compare = detail(page).getByTestId("compare-trail");
    await compare.click();
    await expect(compare).toHaveAttribute("aria-pressed", "true");
  });

  test("summary unavailable: a 503 shows the state and Retry, no invented text", async ({ page }) => {
    const ai = await mockAi(page);
    ai.setNarrate(503);
    await openDeepLink(page, MESA);
    const card = page.getByTestId("ai-summary");
    await expect(card.getByText("Summary unavailable")).toBeVisible();
    await expect(page.getByTestId("summary-retry")).toBeVisible();
    await expect(card).not.toContainText("mocked");
    expect(ai.narrate()).toBe(1);
    ai.setNarrate(200, { narrative: "Retry worked and wrote this preview." });
    await page.getByTestId("summary-retry").click();
    await expect(card).toContainText("Retry worked and wrote this preview.");
    expect(ai.narrate()).toBe(2);
  });

  test("the server's placeholder text is not shown as a summary", async ({ page }) => {
    const ai = await mockAi(page);
    ai.setNarrate(200, { narrative: "Unable to generate AI preview at this time." });
    await openDeepLink(page, MESA);
    const card = page.getByTestId("ai-summary");
    await expect(card.getByText("Summary unavailable")).toBeVisible();
    await expect(card).not.toContainText("Unable to generate");
  });

  test("no 'Out & back' or 'Route style' anywhere, and estimated time is never negative", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    for (const t of ["overview", "route", "conditions", "reviews"] as const) {
      await tab(page, t).click();
      await page.waitForTimeout(600);
      const text = (await detail(page).innerText()) ?? "";
      expect(text).not.toMatch(/out\s*(&|and)\s*back/i);
      expect(text).not.toMatch(/route style/i);
      expect(text).not.toMatch(/(^|\s)-\d+\s*(min|hr)/);
    }
    await tab(page, "overview").click();
    const est = page.getByTestId("detail-panel-overview").getByText("Estimated time").locator("xpath=following-sibling::dd[1]");
    await expect(est).toBeVisible();
    expect((await est.innerText()).trim().startsWith("-")).toBe(false);
  });

  test("estimate and age helpers clamp: never negative, hidden for missing inputs", () => {
    expect(estimateHikingTime(3, -900)).not.toMatch(/^-/);
    expect(estimateHikingTime(undefined, 400)).toBeNull();
    expect(estimateHikingTime(0, 400)).toBeNull();
    expect(estimateHikingTime(-2, 100)).toBeNull();
    expect(estimateHikingTime(3, 600)).toMatch(/^\d+ (min|hr)/);
    const future = new Date(Date.now() + 5 * 3600_000).toISOString();
    expect(timeAgo(future)).toBe("just now");
  });
});

test.describe("trail detail: Route", () => {
  test("Mesa Trail: the profile covers every segment and GPX downloads with one trkseg per segment", async ({ page }) => {
    await mockAi(page);
    // Mesa's numbers come from the API responses the page loads, not from hard-coded values.
    const gpxResponse = page.waitForResponse((r) => r.url().includes("/api/geometry/gpx-data") && r.ok());
    await openDeepLink(page, MESA);
    await tab(page, "route").click();
    const gpxData = await (await gpxResponse).json();
    const mappedMi: number = gpxData.stats.distance_mi;
    const apiSegments = (gpxData.gpx.match(/<trkseg>/g) ?? []).length;
    expect(mappedMi).toBeGreaterThan(0);
    expect(apiSegments).toBeGreaterThanOrEqual(1);
    const chart = page.getByTestId("elevation-profile");
    await expect(chart).toBeVisible({ timeout: 20_000 });
    const labels = await page.getByTestId("elevation-x-label").allTextContents();
    const last = parseFloat(labels[labels.length - 1]);
    // The profile spans the route: its last x label is the route length (labels are rounded).
    expect(Math.abs(last - mappedMi)).toBeLessThanOrEqual(Math.max(0.15, mappedMi * 0.03));
    // Several mapped sections (old profile) show their gaps as breaks; the stored profile of the cleaned route is one line.
    const breaks = await page.getByTestId("elevation-break").count();
    if (breaks > 0) expect(breaks).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("detail-panel-route").getByText("Mapped route", { exact: true }).locator("xpath=following-sibling::dd[1]")).toContainText(`${mappedMi.toFixed(1)} mi`);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("gpx-download").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.gpx$/);
    expect(download.suggestedFilename()).toBe("Mesa_Trail.gpx");
    const file = await download.path();
    const xml = fs.readFileSync(file, "utf8");
    expect((xml.match(/<trkseg>/g) ?? []).length).toBe(apiSegments);
    await expect(page.getByText("Downloaded Mesa_Trail.gpx")).toBeVisible();
  });

  test("a trail with no route says so; no download or map buttons", async ({ page }) => {
    await mockAi(page);
    await page.route("**/api/geometry/gpx-data**", (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "Trail geometry not found" }) }),
    );
    await openDeepLink(page, MESA);
    await tab(page, "route").click();
    await expect(detail(page).getByText("This trail has no mapped route yet.")).toBeVisible();
    await expect(page.getByTestId("gpx-download")).toHaveCount(0);
  });

  test("a route error offers Retry", async ({ page }) => {
    await mockAi(page);
    let fail = true;
    await page.route("**/api/geometry/gpx-data**", (route) =>
      fail
        ? route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ detail: "x" }) })
        : route.fallback(),
    );
    await openDeepLink(page, MESA);
    await tab(page, "route").click();
    await expect(detail(page).getByTestId("error-retry")).toBeVisible();
    fail = false;
    await detail(page).getByTestId("error-retry").click();
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
  });

  test("Show on map fits the whole route clear of the panel", async ({ page }, testInfo) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    await tab(page, "route").click();
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("show-on-map").click();
    if (testInfo.project.name === "mobile") await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
    // Route polylines (Leaflet paths) sit inside the map area not covered by the panel.
    await page.waitForTimeout(1500);
    const panel = (await page.getByTestId("app-panel").boundingBox())!;
    const paths = page.locator(".leaflet-overlay-pane path");
    await expect.poll(() => paths.count()).toBeGreaterThan(2);
    const boxes = await paths.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
      }),
    );
    const left = Math.min(...boxes.map((b) => b.x));
    const top = Math.min(...boxes.map((b) => b.y));
    if (testInfo.project.name === "mobile") {
      expect(Math.max(...boxes.map((b) => b.bottom))).toBeLessThanOrEqual(panel.y + 2);
    } else {
      expect(left).toBeGreaterThanOrEqual(panel.x + panel.width - 2);
    }
    expect(top).toBeGreaterThanOrEqual(0);
  });
});

test.describe("trail detail: Conditions and Reviews", () => {
  test("report conditions: buttons disable while sending, a failure shows inline and no thank-you toast", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    await tab(page, "conditions").click();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/conditions/report", async (route) => {
      await gate;
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "boom" }) });
    });
    const form = page.getByTestId("condition-form");
    await form.getByRole("button", { name: "Muddy" }).click();
    for (const b of await form.getByRole("button").all()) await expect(b).toBeDisabled();
    release();
    await expect(form.getByRole("alert")).toBeVisible();
    await expect(page.getByText("Thanks, report sent")).toHaveCount(0);
    for (const b of await form.getByRole("button").all()) await expect(b).toBeEnabled();
  });

  test("report conditions: success shows the toast and reloads the reports", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    await tab(page, "conditions").click();
    await page.route("**/api/conditions/report", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "x", trail_name: "Mesa Trail", condition: "Muddy", note: "", reported_at: new Date().toISOString() }),
      }),
    );
    await page.getByTestId("condition-form").getByRole("button", { name: "Muddy" }).click();
    await expect(page.getByText("Thanks, report sent")).toBeVisible();
  });

  test("a section failure shows its own error with Retry; the others keep working", async ({ page }) => {
    await mockAi(page);
    let fail = true;
    await page.route("**/api/trails/crowd/**", (route) =>
      fail ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback(),
    );
    await openDeepLink(page, MESA);
    await tab(page, "conditions").click();
    const crowd = page.getByRole("region", { name: "Expected crowds" });
    await expect(crowd.getByTestId("error-retry")).toBeVisible();
    await expect(page.getByRole("region", { name: "Condition reports" })).toBeVisible();
    fail = false;
    await crowd.getByTestId("error-retry").click();
    await expect(crowd.getByTestId("error-retry")).toHaveCount(0);
  });

  test("empty conditions and reviews say what is missing", async ({ page }) => {
    await mockAi(page);
    await page.route("**/api/conditions/*", (route) =>
      route.request().method() === "GET" && !route.request().url().includes("/recent")
        ? route.fulfill({ status: 200, contentType: "application/json", body: "[]" })
        : route.fallback(),
    );
    await page.route("**/api/reviews/**", (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "none" }) }),
    );
    await openDeepLink(page, MESA);
    await tab(page, "conditions").click();
    await expect(page.getByText("No condition reports yet")).toBeVisible();
    await tab(page, "reviews").click();
    await expect(page.getByText("No reviews yet")).toBeVisible();
    await expect(page.getByTestId("write-review").first()).toBeVisible();
  });

  test("write a review: the form disables while sending, errors inline, toasts only on success", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    await tab(page, "reviews").click();
    await page.getByTestId("write-review").first().click();
    const form = page.getByTestId("review-form");
    await expect(page.getByTestId("review-submit")).toBeDisabled(); // no rating yet
    await form.getByRole("button", { name: "4 stars" }).click();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let ok = false;
    await page.route("**/api/reviews", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await gate;
      return ok
        ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "r1" }) })
        : route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ detail: "boom" }) });
    });
    await page.getByTestId("review-submit").click();
    await expect(page.getByTestId("review-submit")).toBeDisabled();
    await expect(form.getByRole("textbox", { name: "Title (optional)" })).toBeDisabled();
    release();
    await expect(form.getByRole("alert")).toBeVisible();
    await expect(page.getByText("Thanks, review posted")).toHaveCount(0);
    await expect(page.getByTestId("review-submit")).toBeEnabled();
    ok = true;
    await page.getByTestId("review-submit").click();
    await expect(page.getByText("Thanks, review posted")).toBeVisible();
    await expect(form).toHaveCount(0);
  });
});

test.describe("trail detail: shared links", () => {
  const cases: [string, string, RegExp | string][] = [
    ["a trail_id", MESA, "Mesa Trail"],
    ["an old alias", "usfs:n-greyrock", "GREYROCK"],
    ["a trail name", "Mesa Trail", "Mesa Trail"],
  ];
  for (const [label, param, name] of cases) {
    test(`${label} opens the full trail with all four tabs working`, async ({ page }) => {
      await mockAi(page);
      await openDeepLink(page, param);
      await expect(page.getByTestId("detail-title")).toHaveText(name);
      for (const t of ["overview", "route", "conditions", "reviews"] as const) {
        await tab(page, t).click();
        await expect(page.getByTestId(`detail-panel-${t}`)).toBeVisible();
        await expect(page.getByTestId(`detail-panel-${t}`).getByRole("heading", { level: 3 }).first()).toBeVisible();
      }
      await tab(page, "overview").click();
      await expect(page.getByTestId("ai-summary")).toContainText("mocked");
      // A full record: weather loads from the trail's position.
      await expect(page.getByTestId("weather")).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get("trail")).not.toContain("n-greyrock");
    });
  }

  test("/gpx-preview is gone", async ({ page }) => {
    const res = await page.goto("/gpx-preview");
    expect(res?.status()).toBe(404);
  });
});

test.describe("trail detail: no empty trailing space", () => {
  test("@ci the last thing in every tab sits at the bottom edge: no empty strip, no empty last container", async ({ page }, testInfo) => {
    const mobile = testInfo.project.name === "mobile";
    await mockAi(page);
    await openDeepLink(page, MESA);
    if (mobile) await fullSheet(page);
    const measure = () =>
      detail(page).evaluate((root) => {
        const scroller = root.querySelector<HTMLElement>(".overflow-y-auto")!;
        scroller.scrollTop = scroller.scrollHeight;
        const panelEl = scroller.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
        const sb = scroller.getBoundingClientRect();
        let lowest = 0;
        panelEl.querySelectorAll<HTMLElement>("*").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && r.width > 0 && getComputedStyle(el).visibility !== "hidden") lowest = Math.max(lowest, r.bottom);
        });
        // Walk the last-child chain: every container on it has content height.
        const emptyLast: string[] = [];
        let el: HTMLElement | null = panelEl.firstElementChild as HTMLElement | null;
        while (el) {
          if (el.getBoundingClientRect().height < 1) emptyLast.push(el.tagName + "." + el.className);
          el = el.lastElementChild as HTMLElement | null;
        }
        const nav = document.querySelector('nav[aria-label="Main"].fixed');
        const panel = document.querySelector('[data-testid="app-panel"]')!.getBoundingClientRect();
        return {
          gap: Math.round((sb.bottom - lowest) * 10) / 10,
          scrolls: scroller.scrollHeight > scroller.clientHeight,
          emptyLast,
          navGap: nav && nav.getBoundingClientRect().height > 0 ? Math.round((nav.getBoundingClientRect().top - panel.bottom) * 10) / 10 : 0,
        };
      });
    for (const t of ["overview", "route", "conditions", "reviews"] as const) {
      await tab(page, t).click();
      await page.waitForTimeout(1500);
      const m = await measure();
      expect(m.emptyLast, `${t}: an empty container ends the tab`).toEqual([]);
      // At most the 8px bottom padding below the last control (the tab is shorter than the view: it ends at its content).
      if (m.scrolls) expect(m.gap, `${t}: empty space below the last element`).toBeLessThanOrEqual(10);
      expect(m.navGap, "the sheet sits on the nav").toBeLessThanOrEqual(1);
    }
    // Overview with the lists open.
    await tab(page, "overview").click();
    await page.getByTestId("show-more-trails").click();
    await expect(page.getByTestId("similar")).toBeVisible();
    await page.waitForTimeout(1500);
    const m = await measure();
    expect(m.emptyLast).toEqual([]);
    expect(m.gap).toBeLessThanOrEqual(10);
  });
});

test.describe("trail detail: mobile", () => {
  test("every control in each tab is at least 44px", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "mobile tap targets");
    await mockAi(page);
    await openDeepLink(page, MESA);
    await fullSheet(page);
    const small: string[] = [];
    for (const t of ["overview", "route", "conditions", "reviews"] as const) {
      await tab(page, t).click();
      await page.waitForTimeout(1500);
      if (t === "reviews") await page.getByTestId("write-review").first().click();
      small.push(
        ...(await detail(page).evaluate((root) => {
          const out: string[] = [];
          root.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, summary").forEach((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            if (r.width === 0 || r.height === 0 || cs.visibility === "hidden" || el.closest("[hidden]")) return;
            if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName} ${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
          });
          return out;
        })),
      );
    }
    expect(small).toEqual([]);
  });

  test("dragging the sheet content half to full does not swallow the next tap", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "sheet drag is mobile only");
    await mockAi(page);
    await waitForList(page);
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "half");
    await page.waitForTimeout(500); // let the sheet finish moving

    // A real touch drag on the content: pointerdown, moves, pointerup and no click afterwards.
    const cdp = await page.context().newCDPSession(page);
    const card = page.getByTestId("trail-card").nth(1);
    const box = (await card.boundingBox())!;
    const x = box.x + box.width / 2;
    let y = box.y + box.height / 2;
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", yy: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: yy }] });
    await touch("touchStart", y);
    for (let i = 0; i < 12; i++) {
      y -= 30;
      await touch("touchMove", y);
    }
    await touch("touchEnd", y);
    await expect(panel).toHaveAttribute("data-snap", "full");
    await page.waitForTimeout(500);

    // One tap on a card whose centre is really on screen (not under the sticky filters) opens the trail.
    const cards = await page.getByTestId("trail-card").all();
    let tapped = false;
    for (const c of cards) {
      const b = await c.boundingBox();
      if (!b) continue;
      const px = b.x + b.width / 2 - 40;
      const py = b.y + b.height / 2;
      const onTop = await c.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [px, py]);
      if (onTop) {
        await page.touchscreen.tap(px, py);
        tapped = true;
        break;
      }
    }
    expect(tapped).toBe(true);
    await expect(page.getByTestId("detail-panel")).toBeVisible({ timeout: 5000 });
  });
});

// Stage 4.5a track B: mini-map, quality fields, score ring, Trail summary, counted ratings, elevation scrub, photos.

/** Open Mesa Trail by deep link with fields of the by-id answer replaced (the real backend answers everything else). */
async function openPatched(page: Page, patch: Record<string, unknown>) {
  await page.route("**/api/trails/by-id/**", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, ...patch } });
  });
  await openDeepLink(page, MESA);
}

test.describe("trail detail: mini-map, quality and score", () => {
  test("@ci the Overview shows a satellite mini-map with the route, start and end markers and a credit", async ({ page }) => {
    await mockAi(page);
    await openDeepLink(page, MESA);
    const map = page.getByTestId("route-thumbnail");
    await expect(map).toBeVisible({ timeout: 20_000 });
    await expect(map).toHaveAttribute("data-provider", "satellite");
    await expect(map.locator("img").first()).toBeAttached();
    expect(await map.locator("img").count()).toBeLessThanOrEqual(9);
    const src = (await map.locator("img").first().getAttribute("src")) ?? "";
    expect(src).toContain("World_Imagery");
    await expect(map.locator("path")).toHaveCount(1);
    await expect(map.getByTestId("route-start")).toBeAttached();
    await expect(map.getByTestId("route-end")).toBeAttached();
    await expect(map.getByText("Imagery © Esri")).toBeVisible();
    expect(await map.locator("path").getAttribute("stroke")).toContain("accent");
    const box = (await map.boundingBox())!;
    expect(box.width).toBeGreaterThan(150);
    expect(box.height).toBeGreaterThan(80);
  });

  test("the mini-map falls back to topo tiles when satellite tiles do not load; the route stays", async ({ page }) => {
    await mockAi(page);
    await page.route("**/server.arcgisonline.com/**", (route) => route.abort("connectionrefused"));
    await openDeepLink(page, MESA);
    const map = page.getByTestId("route-thumbnail");
    await expect(map).toHaveAttribute("data-provider", "topo", { timeout: 20_000 });
    await expect(map.getByText(/OpenTopoMap/)).toBeVisible();
    await expect(map.locator("path")).toHaveCount(1);
  });

  test("a trail with no route keeps the honest placeholder, no broken images", async ({ page }) => {
    await mockAi(page);
    await page.route(/\/api\/geometry\?/, (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "Trail geometry not found" }) }),
    );
    await openDeepLink(page, MESA);
    await expect(page.getByTestId("route-placeholder")).toContainText("No route map yet", { timeout: 20_000 });
    await expect(page.getByTestId("route-thumbnail")).toHaveCount(0);
    expect(await page.getByTestId("detail-panel-overview").locator("img").count()).toBe(0);
  });

  test("@ci stats say Length (never Listed length) and the time comes from the API's estimate", async ({ page }) => {
    await mockAi(page);
    await openPatched(page, { length_miles: 4.2, est_time_min: 135, elevation_gain_ft: 800 });
    const ov = page.getByTestId("detail-panel-overview");
    await expect(ov.locator("dt", { hasText: /^Length$/ }).locator("xpath=following-sibling::dd[1]")).toHaveText("4.2 mi");
    await expect(ov.locator("dt", { hasText: "Estimated time" }).locator("xpath=following-sibling::dd[1]")).toHaveText("2 hr 15 min");
    await expect(ov.locator("dt", { hasText: "Elevation gain" }).locator("xpath=following-sibling::dd[1]")).toHaveText("800 ft");
    const text = await detail(page).innerText();
    expect(text).not.toMatch(/listed length|from listed/i);
  });

  test("low confidence: hidden numbers are not shown and a neutral note appears", async ({ page }) => {
    await mockAi(page);
    await openPatched(page, {
      low_confidence: true,
      low_confidence_reasons: ["short_geometry"],
      hidden_fields: ["length", "elevation", "time"],
      length_miles: null,
      elevation_gain_ft: null,
      est_time_min: null,
    });
    const ov = page.getByTestId("detail-panel-overview");
    await expect(ov.getByTestId("limited-data")).toHaveText("Route data for this trail is limited.");
    await expect(ov.getByText("Length", { exact: true })).toHaveCount(0);
    await expect(ov.getByText("Elevation gain")).toHaveCount(0);
    await expect(ov.getByText("Estimated time")).toHaveCount(0);
    await expect(ov.getByText("Surface", { exact: true })).toBeVisible();
  });

  test("quality helpers: absent means equal to length_miles; hidden and null never fall back", () => {
    expect(displayLengthMi({ length_miles: 3.98 })).toBe(3.98);
    expect(displayLengthMi({ length_miles: null, mapped_length_miles: 2.5 })).toBe(2.5);
    expect(displayLengthMi({ length_miles: 3, hidden_fields: ["length"] })).toBeNull();
    expect(displayGainFt({ elevation_gain_ft: 447 })).toBe(447);
    expect(displayGainFt({ elevation_gain_ft: 447, hidden_fields: ["elevation"] })).toBeNull();
    expect(displayTime({ length_miles: 3, est_time_min: 90 })).toBe("1 hr 30 min");
    // A trail without a metrics row (null or absent estimate) keeps the client estimate; a hidden or low-confidence one does not.
    expect(displayTime({ length_miles: 3, est_time_min: null })).toMatch(/^\d+ (min|hr)/);
    expect(displayTime({ length_miles: 3, est_time_min: null, hidden_fields: ["time"] })).toBeNull();
    expect(displayTime({ length_miles: 3, est_time_min: null, low_confidence: true })).toBeNull();
    expect(displayTime({ length_miles: 3, est_time_min: 90, hidden_fields: ["time"] })).toBeNull();
    expect(displayTime({ length_miles: 3, elevation_gain_ft: 0 })).toMatch(/^\d+ (min|hr)/); // an older server: our own estimate
    expect(countedRating({ avg_rating: 4.5, review_count: 0 })).toBeNull();
    expect(countedRating({ avg_rating: null, review_count: 3 })).toBeNull();
    expect(countedRating({ avg_rating: 4.5, review_count: 3 })).toEqual({ rating: 4.5, count: 3 });
  });

  test("@ci the score is a ring with a whole number; What's this? opens and closes with the keyboard", async ({ page }) => {
    await mockAi(page);
    await openPatched(page, { trailblaze_score: 94.6 });
    const score = page.getByTestId("score");
    await expect(score.getByTestId("score-value")).toHaveText("95");
    await expect(score.getByRole("img", { name: "TrailBlaze score 95 out of 100" })).toBeVisible();
    await expect(detail(page)).not.toContainText("94.6");
    await expect(detail(page)).not.toContainText("95.0");

    const button = score.getByRole("button", { name: "What's this?" });
    const explainer = score.getByTestId("score-explainer");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(explainer).toBeHidden();
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(button).toHaveAttribute("aria-expanded", "true");
    await expect(explainer).toBeVisible();
    await expect(explainer).toContainText("length and climb");
    await expect(explainer).toContainText("weather");
    await expect(explainer).toContainText("reviews");
    await page.keyboard.press("Escape");
    await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(explainer).toBeHidden();
    await expect(button).toBeFocused();
    await page.keyboard.press("Space");
    await expect(explainer).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(explainer).toBeHidden();
  });
});

test.describe("trail detail: Trail summary and ratings", () => {
  test("@ci the summary is called Trail summary everywhere, with an updated time", async ({ page }) => {
    const ai = await mockAi(page);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/trails/narrate", async (route) => {
      await gate;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          narrative: "A gentle mesa walk.",
          summary: "A gentle mesa walk.",
          cached: true,
          cached_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        }),
      });
    });
    await openDeepLink(page, MESA);
    const card = page.getByTestId("ai-summary");
    await expect(card.getByText("Writing the trail summary…")).toBeVisible();
    await expect(card.getByRole("heading", { name: "Trail summary" })).toBeVisible();
    release();
    await expect(card).toContainText("A gentle mesa walk.");
    await expect(card.getByTestId("summary-updated")).toHaveText("Updated 5m ago");
    expect(await page.locator("body").innerText()).not.toMatch(/AI summary/i);
    expect(ai.narrate()).toBe(0); // the test's own route answered
  });

  test("the summary request sends the trail id and none of the client's weather", async ({ page }) => {
    await mockAi(page);
    const bodies: Record<string, unknown>[] = [];
    await page.route("**/api/trails/narrate", (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ narrative: "Fine." }) });
    });
    await openDeepLink(page, MESA);
    await expect(page.getByTestId("ai-summary")).toContainText("Fine.");
    expect(bodies).toHaveLength(1);
    expect(bodies[0].trail_id).toBe(MESA);
    expect(bodies[0].weather_summary).toBe("");
  });

  test("@ci no rating without counted reviews; with them the rating and count show", async ({ page }) => {
    await mockAi(page);
    await openPatched(page, { avg_rating: null, review_count: 0 });
    await expect(page.getByTestId("ai-summary")).toBeVisible();
    await expect(page.getByTestId("rating")).toHaveCount(0);
    await expect(detail(page).getByText(/\(\d+ reviews?\)/)).toHaveCount(0);
    // A rating with no counted review behind it is not shown either.
    await page.unroute("**/api/trails/by-id/**");
    await page.route("**/api/trails/by-id/**", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), avg_rating: 4.5, review_count: 0 } });
    });
    await page.reload();
    await expect(detail(page)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ai-summary")).toBeVisible();
    await expect(page.getByTestId("rating")).toHaveCount(0);
  });

  test("a counted rating shows with its review count", async ({ page }) => {
    await mockAi(page);
    await openPatched(page, { avg_rating: 4.5, review_count: 3 });
    await expect(page.getByTestId("rating")).toContainText("4.5");
    await expect(page.getByTestId("rating")).toContainText("(3 reviews)");
  });
});

test.describe("trail detail: elevation scrub", () => {
  async function openRoute(page: Page, testInfo: { project: { name: string } }) {
    await mockAi(page);
    await openDeepLink(page, MESA);
    if (testInfo.project.name === "mobile") await fullSheet(page);
    await tab(page, "route").click();
    await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("route-scrub-map")).toBeVisible();
  }

  test("@ci arrow keys on the chart move the dot along the route on the mini-map", async ({ page }, testInfo) => {
    await openRoute(page, testInfo);
    const slider = page.getByTestId("elevation-scrub");
    await expect(slider).toHaveAttribute("role", "slider");
    await expect(page.getByTestId("route-scrub-dot")).toHaveCount(0);
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    const dot = page.getByTestId("route-scrub-dot");
    await expect(dot).toBeVisible();
    await expect(slider).toHaveAttribute("aria-valuenow", "1");
    const first = [await dot.getAttribute("cx"), await dot.getAttribute("cy")];
    await page.keyboard.press("End");
    const max = await slider.getAttribute("aria-valuemax");
    await expect(slider).toHaveAttribute("aria-valuenow", max!);
    await expect.poll(async () => [await dot.getAttribute("cx"), await dot.getAttribute("cy")]).not.toEqual(first);
    await expect(page.getByTestId("elevation-cursor")).toBeVisible();
    await expect(page.getByTestId("elevation-readout")).toContainText(/\d+\.\d mi, [\d,]+ ft/);
    await expect(slider).toHaveAttribute("aria-valuetext", /miles, [\d,]+ feet/);
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuenow", "0");
    await page.keyboard.press("Escape");
    await expect(dot).toHaveCount(0);
  });

  test("hovering the chart moves the dot; hovering the route highlights the chart point", async ({ page }, testInfo) => {
    await openRoute(page, testInfo);
    const chart = page.getByTestId("elevation-scrub");
    await chart.scrollIntoViewIfNeeded();
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5);
    const dot = page.getByTestId("route-scrub-dot");
    await expect(dot).toBeVisible();
    await page.mouse.move(box.x + box.width * 0.6, box.y - 400 < 0 ? box.y + box.height + 5 : box.y - 400);
    await expect(dot).toHaveCount(0);

    const map = page.getByTestId("route-scrub-map");
    await map.scrollIntoViewIfNeeded();
    const pt = await map.locator("path").evaluate((p) => {
      const path = p as unknown as SVGGeometryElement;
      const at = path.getPointAtLength(path.getTotalLength() * 0.5);
      const m = path.getScreenCTM()!;
      return { x: at.x * m.a + at.y * m.c + m.e, y: at.x * m.b + at.y * m.d + m.f };
    });
    await page.mouse.move(pt.x, pt.y);
    await expect(page.getByTestId("elevation-cursor")).toBeVisible();
    await expect(page.getByTestId("elevation-readout")).toContainText(/ mi, /);
  });

  test("touch: dragging along the chart moves the dot", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "touch");
    await openRoute(page, testInfo);
    const chart = page.getByTestId("elevation-scrub");
    await chart.scrollIntoViewIfNeeded();
    const box = (await chart.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const y = box.y + box.height * 0.4;
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    await touch("touchStart", box.x + box.width * 0.3);
    await expect(page.getByTestId("route-scrub-dot")).toBeVisible();
    const a = await page.getByTestId("route-scrub-dot").getAttribute("cx");
    await touch("touchMove", box.x + box.width * 0.5);
    await touch("touchMove", box.x + box.width * 0.8);
    await touch("touchEnd", 0);
    await expect.poll(() => page.getByTestId("route-scrub-dot").getAttribute("cx")).not.toBe(a);
  });

  test("reduced motion: the scrub runs no animation longer than a frame", async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openRoute(page, testInfo);
    await page.getByTestId("elevation-scrub").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    const running = await page.getByTestId("detail-panel-route").evaluate((el) =>
      el.getAnimations({ subtree: true }).filter((a) => a.playState === "running" && Number(a.effect?.getComputedTiming().duration ?? 0) > 1).map((a) => `${(a as CSSAnimation).animationName ?? a.constructor.name} on ${(a.effect as KeyframeEffect).target?.tagName}.${(a.effect as KeyframeEffect).target?.getAttribute("class")}`),
    );
    expect(running).toEqual([]);
  });

  test("a profile without positions keeps the chart and shows no dot", async ({ page }, testInfo) => {
    await page.route("**/api/geometry/gpx-data**", async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.elevation_profile = (body.elevation_profile ?? []).map((p: { distance_mi: number; elev_ft: number }) => ({ distance_mi: p.distance_mi, elev_ft: p.elev_ft }));
      await route.fulfill({ response: res, json: body });
    });
    await openRoute(page, testInfo);
    await expect(page.getByTestId("elevation-profile")).toBeVisible();
    await expect(page.getByTestId("route-scrub-dot")).toHaveCount(0);
  });
});

test.describe("trail detail: photos", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64");
  const photo = (over: Record<string, unknown>) => ({
    title: "Mesa view",
    url: "https://photos.example.test/full.png",
    thumb_url: "https://photos.example.test/thumb.png",
    description: "Mesa view",
    credit: "Jane Doe",
    license: "CC BY-SA 4.0",
    license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    source: "wikimedia",
    source_page_url: "https://commons.wikimedia.org/wiki/File:Mesa.jpg",
    ...over,
  });

  test("@ci real photos show under the label with credit and licence, beside the mini-map; expired and broken ones are skipped", async ({ page }) => {
    await mockAi(page);
    let photoCalls = 0;
    await page.route("**/api/photos**", (route) => {
      photoCalls += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          trail_name: "Mesa Trail",
          label: "Photo near this trail",
          photos: [
            photo({}),
            photo({ thumb_url: "https://photos.example.test/expired.png", url: "https://photos.example.test/expired.png?oe=1", source: "mapillary", credit: "Old" }),
            photo({ thumb_url: "https://dead.example.test/x.png", url: "https://dead.example.test/x.png", credit: "Broken" }),
            photo({ thumb_url: "https://photos.example.test/nolicence.png", license: "", credit: "NoLicence" }),
          ],
        }),
      });
    });
    await page.route("https://photos.example.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await page.route("https://dead.example.test/**", (route) => route.abort("connectionrefused"));
    await openDeepLink(page, MESA);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(photoCalls).toBe(0); // the opening calls stay at four: photos wait
    await page.getByTestId("trail-photos-slot").scrollIntoViewIfNeeded();
    const figs = page.getByTestId("trail-photo");
    await expect(figs).toHaveCount(1, { timeout: 15_000 });
    expect(photoCalls).toBe(1);
    await expect(page.getByRole("heading", { level: 3, name: "Photo near this trail" })).toBeVisible();
    await expect(figs.first()).toContainText("Jane Doe");
    const licence = figs.first().getByRole("link", { name: "CC BY-SA 4.0" });
    await expect(licence).toHaveAttribute("href", "https://creativecommons.org/licenses/by-sa/4.0/");
    expect((await licence.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await expect(figs.first().locator("img")).toHaveAttribute("loading", "lazy");
    await expect(page.getByTestId("route-thumbnail")).toBeAttached(); // alongside, not instead of
    await expect(detail(page)).not.toContainText("NoLicence");
    await expect(detail(page)).not.toContainText("Broken");
    const widths = await figs.locator("img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).naturalWidth));
    expect(widths.every((w) => w > 0)).toBe(true);
  });

  test("no photos: no section and the mini-map stays", async ({ page }) => {
    await mockAi(page);
    await page.route("**/api/photos**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ trail_name: "Mesa Trail", label: "Photo near this trail", photos: [] }) }),
    );
    await openDeepLink(page, MESA);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("trail-photos-slot").scrollIntoViewIfNeeded();
    await page.waitForTimeout(6500);
    await expect(page.getByTestId("trail-photos")).toHaveCount(0);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible();
  });

  test("an expired Mapillary URL is recognised from its oe timestamp", () => {
    const now = Date.UTC(2027, 0, 1);
    const hex = (ms: number) => Math.floor(ms / 1000).toString(16);
    const mk = (oe: string, source = "mapillary") => ({ source, thumb_url: `https://scontent.xx.fbcdn.net/p.jpg?oe=${oe}&sig=1`, url: "https://scontent.xx.fbcdn.net/p.jpg" });
    expect(isExpiredPhoto(mk(hex(now - 86400_000)), now)).toBe(true);
    expect(isExpiredPhoto(mk(hex(now + 86400_000)), now)).toBe(false);
    expect(isExpiredPhoto(mk(hex(now - 86400_000), "wikimedia"), now)).toBe(false);
  });
});
