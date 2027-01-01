import { test, expect, type Page } from "./fixtures";
import fs from "node:fs";
import path from "node:path";
import { showMoreTrails } from "./helpers";
import { captureClientErrors, mockAi, mockExternal, stubTiles } from "./mocks";

// Honest states (Stage 3 phase 5): backend unreachable, unavailable assistant, rate limits,
// offline-aware forms, the route thumbnail and client error reports. The AI endpoints are mocked
// (rate limited and paid); client error reports are captured, never stored.

const MESA = "cotrex:28996873";
const OFFLINE_TEXT = "Can't reach TrailBlaze. Check your connection and try again.";
const UNAVAILABLE_TEXT = "The assistant is unavailable right now. Try again in a minute.";
const json = (body: unknown) => JSON.stringify(body);

test.beforeEach(async ({ page }) => {
  await stubTiles(page);
  await mockExternal(page); // weather, warm-up, iNaturalist and Nominatim never reach the network; tests override as needed
});

type Mode = "up" | "proxy" | "html" | "abort";

/**
 * Simulate the backend being down. "proxy" is what Next's rewrite proxy answers when the upstream
 * is unreachable (500, no content type, plain text); "html" is a gateway error page; "abort" is a
 * connection failure. Register after mockAi so it wins; "up" falls through to the mocks and the
 * real backend.
 */
async function backend(page: Page) {
  let mode: Mode = "up";
  await page.route("**/api/**", (route) => {
    if (mode === "up" || new URL(route.request().url()).pathname === "/api/client-errors") return route.fallback();
    if (mode === "abort") return route.abort("connectionrefused");
    if (mode === "html") {
      return route.fulfill({ status: 502, contentType: "text/html", body: "<html><body>Bad Gateway</body></html>" });
    }
    return route.fulfill({ status: 500, body: "Internal Server Error" });
  });
  return {
    set(m: Mode) {
      mode = m;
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

async function openFirstCard(page: Page) {
  await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
  await raiseSheet(page);
  await page.getByTestId("trail-card").first().getByRole("button").first().click();
  await expect(page.getByTestId("trail-detail")).toBeVisible();
}

const tab = (page: Page, name: "overview" | "route" | "conditions" | "reviews") => page.getByTestId(`detail-tab-${name}`);

async function sendChat(page: Page, text: string) {
  await page.getByTestId("chat-input").fill(text);
  await page.getByTestId("chat-send").click();
}

test.describe("backend unreachable @ci", () => {
  for (const mode of ["proxy", "html", "abort"] as const) {
    test(`list and map pill say "Can't reach TrailBlaze" and Retry recovers (${mode})`, async ({ page }) => {
      await mockAi(page);
      const be = await backend(page);
      be.set(mode);
      await page.goto("/");
      await raiseSheet(page);
      await expect(page.getByRole("heading", { name: "Can't reach TrailBlaze" })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("Check your connection and try again.").first()).toBeVisible();
      await expect(page.getByTestId("map-count")).toHaveText("Can't reach TrailBlaze");
      // Retry is fully inside the visible results area, and there is no stray count or Sort.
      await page.waitForTimeout(600); // the sheet finishes moving
      const retryBox = (await page.getByTestId("error-retry").first().boundingBox())!;
      const areaBox = (await page.locator("#results").boundingBox())!;
      expect(retryBox.y + retryBox.height).toBeLessThanOrEqual(areaBox.y + areaBox.height + 1);
      await expect(page.getByTestId("results-count")).toHaveCount(0);
      await expect(page.getByText("Trails unavailable")).toHaveCount(0);
      await expect(page.getByTestId("explore-sort")).toHaveCount(0);
      await expect(page.getByText(/Something went wrong on our end/)).toHaveCount(0);
      await expect(page.getByText(/\b0 trails/)).toHaveCount(0);

      be.set("up");
      await page.getByTestId("error-retry").first().click();
      await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
      await expect(page.getByTestId("explore-home")).toBeVisible();
      await expect(page.getByTestId("map-count")).toHaveText("Search to see trails on the map");
      await expect(page.getByRole("heading", { name: "Can't reach TrailBlaze" })).toHaveCount(0);
    });
  }

  test("a real backend 500 (JSON) stays a server error, not offline", async ({ page }) => {
    await mockAi(page);
    await page.route("**/api/trails/featured**", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: json({ detail: "boom" }) }),
    );
    await page.goto("/");
    await raiseSheet(page);
    await expect(page.getByText("Something went wrong on our end. Please try again.")).toBeVisible();
    await expect(page.getByTestId("map-count")).toHaveText("Couldn't load trails");
    await expect(page.getByText(OFFLINE_TEXT)).toHaveCount(0);
  });

  test("an open detail shows offline errors per section and Retry brings the data back", async ({ page }) => {
    await mockAi(page);
    const be = await backend(page);
    await page.goto("/");
    await openFirstCard(page);
    await expect(page.getByTestId("weather").getByText(/°F/).first()).toBeVisible({ timeout: 20_000 });

    // New trail while down: open the next card through Back.
    await page.getByTestId("detail-back").click();
    be.set("proxy");
    await page.getByTestId("trail-card").nth(1).getByRole("button").first().click();
    await expect(page.getByTestId("trail-detail")).toBeVisible();

    const weather = page.getByTestId("weather");
    await expect(weather.getByText(OFFLINE_TEXT)).toBeVisible({ timeout: 20_000 });
    await expect(weather.getByTestId("error-retry")).toBeVisible();
    await expect(page.getByTestId("ai-summary").getByText("Summary unavailable")).toBeVisible();
    await expect(page.getByTestId("route-retry")).toBeVisible();
    await expect(page.getByText(/Something went wrong on our end/)).toHaveCount(0);

    be.set("up");
    await weather.getByTestId("error-retry").click();
    await expect(weather.getByText(/°F/).first()).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("route-retry").click();
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
  });

  test("chat offline: a notice with Retry, then Retry resends once", async ({ page }) => {
    await mockAi(page);
    const be = await backend(page);
    be.set("proxy");
    await page.goto("/?tab=ask");
    await sendChat(page, "Where can I hike near Boulder?");
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toContainText(OFFLINE_TEXT);
    await expect(notice).toHaveAttribute("data-kind", "offline");
    await expect(page.getByTestId("chat-message")).toHaveCount(2); // greeting + the question, no assistant bubble
    be.set("up");
    await notice.getByTestId("chat-retry").click();
    await expect(page.getByText("A mocked answer.")).toBeVisible();
    await expect(page.getByText("Where can I hike near Boulder?")).toHaveCount(1);
    await expect(notice).toHaveCount(0);
  });

  test("report forms are disabled with a reason while offline, enabled again after a request succeeds", async ({ page }) => {
    await mockAi(page);
    const be = await backend(page);
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("weather").getByText(/°F/).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    be.set("proxy");
    await tab(page, "conditions").click();
    const form = page.getByTestId("condition-form");
    await expect(form.getByTestId("form-offline")).toBeVisible({ timeout: 20_000 });
    for (const b of await form.getByRole("button").all()) await expect(b).toBeDisabled();

    await tab(page, "reviews").click();
    await page.getByTestId("write-review").click();
    const review = page.getByTestId("review-form");
    await review.getByRole("button", { name: "5 stars" }).click();
    await expect(review.getByTestId("form-offline")).toBeVisible();
    await expect(page.getByTestId("review-submit")).toBeDisabled();

    be.set("up");
    await tab(page, "conditions").click();
    await page.getByTestId("condition-reports").getByTestId("error-retry").click();
    await expect(form.getByTestId("form-offline")).toHaveCount(0, { timeout: 20_000 });
    for (const b of await form.getByRole("button").all()) await expect(b).toBeEnabled();
    await tab(page, "reviews").click();
    await expect(page.getByTestId("review-submit")).toBeEnabled();
  });

  for (const how of ["abort", "proxy"] as const) {
    test(`a deep link while the backend is down says Can't reach TrailBlaze with Retry, not "not found" (${how})`, async ({ page }) => {
      await mockAi(page);
      let down = true;
      await page.route("**/api/trails/by-id/**", (route) => {
        if (!down) return route.fallback();
        return how === "abort" ? route.abort("connectionrefused") : route.fulfill({ status: 500, body: "Internal Server Error" });
      });
      await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
      const panel = page.getByTestId("detail-panel");
      await expect(panel.getByRole("heading", { name: "Can't reach TrailBlaze" })).toBeVisible({ timeout: 20_000 });
      await expect(panel.getByText(OFFLINE_TEXT)).toBeVisible();
      await expect(page.getByText(/couldn't find that trail|link may be old/i)).toHaveCount(0);
      down = false;
      await panel.getByTestId("error-retry").click();
      await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail");
    });
  }

  test("a deep link to a trail that does not exist still says so", async ({ page }) => {
    await mockAi(page);
    await page.goto("/?trail=cotrex:0000000000");
    await expect(page.getByText("We couldn't find that trail")).toBeVisible({ timeout: 20_000 });
  });

  // Needs a server whose proxy target is dead: E2E_REAL_PROXY_DOWN=1 E2E_BASE_URL=http://localhost:3101
  test("real proxy down: list, map pill and chat say Can't reach TrailBlaze", async ({ page }) => {
    test.skip(!process.env.E2E_REAL_PROXY_DOWN, "needs a server with a dead API target");
    await page.goto("/");
    await raiseSheet(page);
    await expect(page.getByRole("heading", { name: "Can't reach TrailBlaze" })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("map-count")).toHaveText("Can't reach TrailBlaze");
    await page.goto("/?tab=ask");
    await sendChat(page, "hello");
    await expect(page.getByTestId("chat-notice")).toContainText(OFFLINE_TEXT);
  });
});

test.describe("assistant states @ci", () => {
  test("chat 503 shows an unavailable notice (not an answer) and Retry resends the question", async ({ page }) => {
    await mockAi(page);
    let up = false;
    await page.route("**/api/chat", (route) =>
      up
        ? route.fallback()
        : route.fulfill({
            status: 503,
            contentType: "application/json",
            body: json({ detail: "The assistant is unavailable right now. Please try again in a minute.", reason: "assistant_unavailable" }),
          }),
    );
    await page.goto("/?tab=ask");
    await sendChat(page, "What is a good easy hike?");
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toContainText(UNAVAILABLE_TEXT);
    await expect(notice).toHaveAttribute("data-kind", "unavailable");
    await expect(page.getByTestId("chat-message")).toHaveCount(2);
    await expect(page.getByText(/Royal Arch/)).toHaveCount(0);
    up = true;
    await notice.getByTestId("chat-retry").click();
    await expect(page.getByText("A mocked answer.")).toBeVisible();
    await expect(page.getByText("What is a good easy hike?")).toHaveCount(1);
    await expect(notice).toHaveCount(0);
  });

  test("chat 429 shows the server message, counts down Retry-After and then enables Retry", async ({ page }) => {
    await mockAi(page);
    let up = false;
    await page.route("**/api/chat", (route) =>
      up
        ? route.fallback()
        : route.fulfill({
            status: 429,
            contentType: "application/json",
            headers: { "Retry-After": "5" },
            body: json({ detail: "You've asked a lot of questions. Give me a moment." }),
          }),
    );
    await page.goto("/?tab=ask");
    await sendChat(page, "One more question?");
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toContainText("You've asked a lot of questions. Give me a moment.");
    await expect(notice).toHaveAttribute("data-kind", "rate_limited");
    await expect(page.getByTestId("chat-countdown")).toHaveText(/^Try again in [1-5] s$/);
    await expect(page.getByTestId("chat-retry")).toBeDisabled();
    await expect(page.getByTestId("chat-retry")).toBeEnabled({ timeout: 10_000 });
    await expect(page.getByTestId("chat-countdown")).toHaveCount(0);
    up = true;
    await page.getByTestId("chat-retry").click();
    await expect(page.getByText("A mocked answer.")).toBeVisible();
  });

  test("itinerary 503 is an error with Retry: no plan heading, no Copy", async ({ page }) => {
    await mockAi(page);
    let up = false;
    await page.route("**/api/itineraries/generate", (route) =>
      up
        ? route.fulfill({ status: 200, contentType: "application/json", body: json({ itinerary: "Day 1: Mesa Trail.", days: 3 }) })
        : route.fulfill({
            status: 503,
            contentType: "application/json",
            body: json({ detail: "x", reason: "assistant_unavailable" }),
          }),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("plan-trip").click();
    await page.getByTestId("itinerary-generate").click();
    const err = page.getByRole("alert").filter({ hasText: "Couldn't build the itinerary" });
    await expect(err).toContainText(UNAVAILABLE_TEXT);
    await expect(page.getByRole("button", { name: "Copy" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Your \d-day/ })).toHaveCount(0);
    up = true;
    await err.getByTestId("error-retry").click();
    await expect(page.getByRole("heading", { name: /Your 3-day/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy" })).toBeVisible();
  });

  test("similar trails unavailable is a quiet note, not an error", async ({ page }) => {
    await mockAi(page);
    const errors: string[] = [];
    page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && errors.push(m.text()));
    await page.route("**/api/trails/similar/**", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: json({ detail: "x", reason: "assistant_unavailable" }) }),
    );
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    await showMoreTrails(page);
    const similar = page.getByTestId("similar");
    await expect(similar.getByText("Similar trails unavailable")).toBeVisible({ timeout: 20_000 });
    await expect(similar.getByTestId("error-retry")).toHaveCount(0);
    await expect(similar.getByRole("alert")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

/**
 * Scroll the Overview's scroller to its end and wait until it really is at the end. Lazy sections
 * grow the page as they come into view, so one jump to the bottom can land short: repeat until stable.
 */
async function scrollOverviewToEnd(page: Page) {
  const scroller = page.locator("[data-testid=detail-panel-overview]").locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
  await expect(async () => {
    const atEnd = await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2;
    });
    expect(atEnd).toBe(true);
  }).toPass({ timeout: 10_000 });
}

test.describe("route thumbnail", () => {
  test("shows the route drawn from the geometry, with an accessible name", async ({ page }) => {
    await mockAi(page);
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    const thumb = page.getByRole("img", { name: "Route of Mesa Trail" });
    await expect(thumb).toBeVisible({ timeout: 20_000 });
    await expect(thumb).toHaveAttribute("data-testid", "route-thumbnail");
    const d = await thumb.locator("path").getAttribute("d");
    expect(d && d.length).toBeGreaterThan(40);
    expect((d ?? "").match(/M/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("route-placeholder")).toHaveCount(0);
    const box = (await thumb.boundingBox())!;
    expect(box.width).toBeGreaterThan(150);
    expect(box.height).toBeGreaterThan(100);
  });

  test("a trail without geometry gets a neutral placeholder with its difficulty", async ({ page }) => {
    await mockAi(page);
    let geometryCalls = 0;
    await page.route(/\/api\/geometry\?/, (route) => {
      geometryCalls += 1;
      return route.fulfill({ status: 404, contentType: "application/json", body: json({ detail: "Trail geometry not found" }) });
    });
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    const ph = page.getByTestId("route-placeholder");
    await expect(ph).toBeVisible({ timeout: 20_000 });
    await expect(ph).toContainText("No route map yet");
    await expect(ph).toContainText(/easy|moderate|hard|unknown/i);
    await expect(page.getByTestId("route-thumbnail")).toHaveCount(0);
    await expect(page.getByTestId("route-retry")).toHaveCount(0); // not an error: nothing to retry
    await page.waitForTimeout(1000);
    expect(geometryCalls).toBe(1); // the map and the thumbnail share one (cached) answer
  });

  test("photos are secondary: no photo call on open, one after Show similar and nearby trails", async ({ page }) => {
    await mockAi(page);
    const photoCalls: string[] = [];
    await page.route("**/api/photos**", (route) => {
      photoCalls.push(route.request().url());
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: json({
          trail_name: "Mesa Trail",
          photos: [{ title: "t", url: "https://example.test/p.jpg", thumb_url: "https://example.test/p.jpg", description: "A photo" }],
        }),
      });
    });
    await page.route("https://example.test/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64") }),
    );
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(photoCalls).toHaveLength(0);
    await showMoreTrails(page);
    await scrollOverviewToEnd(page);
    await expect(page.getByTestId("trail-photo")).toBeVisible({ timeout: 10_000 });
    expect(photoCalls).toHaveLength(1);
  });
});

test.describe("photos", () => {
  const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64");
  async function openWithPhotos(page: Page, photos: { url: string; description: string }[]) {
    await mockAi(page);
    await page.route("**/api/photos**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: json({ trail_name: "Mesa Trail", photos: photos.map((p) => ({ title: "t", thumb_url: p.url, ...p })) }),
      }),
    );
    await page.route("https://dead.example.test/**", (route) => route.abort("connectionrefused"));
    await page.route("https://ok.example.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await showMoreTrails(page);
    await scrollOverviewToEnd(page);
  }

  test("a photo that fails to load is dropped; the valid one shows with a credit and no broken image", async ({ page }) => {
    await openWithPhotos(page, [
      { url: "https://dead.example.test/a.jpg", description: "Dead" },
      { url: "https://ok.example.test/b.png", description: "Fine" },
    ]);
    const figs = page.getByTestId("trail-photo");
    await expect(figs).toHaveCount(1, { timeout: 10_000 });
    await expect(figs.first()).toContainText("Photo: ok.example.test");
    await expect(page.getByRole("heading", { name: "Photo near this trail" })).toBeVisible();
    await expect(figs.locator("img")).toHaveAttribute("alt", "Fine");
    const widths = await page.locator("[data-testid=detail-panel-overview] img").evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).naturalWidth));
    expect(widths.every((w) => w > 0)).toBe(true);
  });

  test("when no photo loads the whole section is gone", async ({ page }) => {
    const deadImageFailed = page.waitForEvent("requestfailed", { predicate: (r) => r.url().includes("dead.example.test"), timeout: 15_000 });
    await openWithPhotos(page, [{ url: "https://dead.example.test/a.jpg", description: "Dead" }]);
    await deadImageFailed; // the image was requested and failed: the photo must now be dropped
    await expect(page.getByTestId("trail-photo")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: /Photos? near this trail/ })).toHaveCount(0);
  });
});

test.describe("client error reports @ci", () => {
  test("a window error is reported once with the expected fields and no user text", async ({ page }) => {
    await mockAi(page);
    const reports = await captureClientErrors(page);
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("my private question XYZ-SECRET");
    // Same page, with a trail and a tracking param in the URL: only trail and tab may be kept.
    await page.evaluate((id) => history.replaceState(null, "", `/?tab=ask&trail=${encodeURIComponent(id)}&utm=secret#frag`), MESA);
    const throwOnce = () => page.evaluate(() => void setTimeout(() => { throw new Error("test-boom"); }, 0));
    await throwOnce();
    await throwOnce(); // identical: deduped
    await expect.poll(() => reports.length).toBe(1);
    await page.waitForTimeout(800);
    expect(reports).toHaveLength(1);
    const r = reports[0];
    expect(r.kind).toBe("js_error");
    expect(r.message).toContain("test-boom");
    expect(typeof r.stack).toBe("string");
    expect((r.stack as string).length).toBeLessThanOrEqual(4000);
    expect(r.message.length).toBeLessThanOrEqual(500);
    const url = new URL(r.page, "http://x");
    expect(url.pathname).toBe("/");
    expect([...url.searchParams.keys()].sort()).toEqual(["tab", "trail"]);
    expect(r.trail_id).toBe(MESA);
    const vp = page.viewportSize()!;
    expect(r.viewport).toBe(`${vp.width}x${vp.height}`);
    expect(String(r.app_version)).toMatch(/^\d+\.\d+\.\d+/);
    expect(JSON.stringify(r)).not.toContain("XYZ-SECRET");
    expect(JSON.stringify(r)).not.toContain("utm");
  });

  test("an unhandled rejection is reported", async ({ page }) => {
    await mockAi(page);
    const reports = await captureClientErrors(page);
    await page.goto("/");
    await expect(page.getByTestId("map-count")).toBeVisible();
    await page.evaluate(() => void Promise.reject(new Error("test-reject")));
    await expect.poll(() => reports.length).toBe(1);
    expect(reports[0].kind).toBe("unhandled_rejection");
    expect(reports[0].message).toContain("test-reject");
  });

  test("a render error shows Something went wrong in that tab only, and is reported once", async ({ page }) => {
    await mockAi(page);
    const reports = await captureClientErrors(page);
    // Weather without uv_index: the Overview tab throws while rendering.
    await page.route("**/api/weather**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: json({
          current: { temp_f: 50, feels_like_f: 48, weather_desc: "Clear", weather_icon: "", wind_mph: 3, humidity_pct: 20 },
          forecast: [],
        }),
      }),
    );
    const consoleErrors: string[] = [];
    page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    const panel = page.getByTestId("detail-panel-overview");
    await expect(panel.getByRole("heading", { name: "Something went wrong" })).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(page.getByTestId("detail-title")).toHaveText("Mesa Trail"); // the header survived
    await tab(page, "reviews").click();
    await expect(page.getByTestId("detail-panel-reviews").getByRole("heading", { level: 3 }).first()).toBeVisible();
    await expect.poll(() => reports.filter((r) => r.kind === "render_error").length).toBe(1);
    await page.waitForTimeout(500);
    expect(reports.filter((r) => r.kind === "render_error")).toHaveLength(1);
    expect(reports[0].message).toMatch(/TypeError/);
    void consoleErrors; // React logs render errors itself; not asserted here
  });

  test("a server error (500 JSON) is reported once as api_error with the path, no query", async ({ page }) => {
    await mockAi(page);
    const reports = await captureClientErrors(page);
    await page.route("**/api/weather**", (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: json({ detail: "boom" }) }),
    );
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    const weather = page.getByTestId("weather");
    await expect(weather.getByTestId("error-retry")).toBeVisible({ timeout: 20_000 });
    await weather.getByTestId("error-retry").click(); // same failure again: deduped
    await expect(weather.getByTestId("error-retry")).toBeVisible();
    await expect.poll(() => reports.length).toBe(1);
    await page.waitForTimeout(500);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: "api_error", api_path: "/api/weather", status: 500 });
    expect(JSON.stringify(reports[0])).not.toContain("lat=");
  });

  test("offline, 429, 503 and 404 outcomes are never reported", async ({ page }) => {
    await mockAi(page);
    const reports = await captureClientErrors(page);
    await page.route("**/api/weather**", (route) => route.abort("connectionrefused")); // offline
    await page.route("**/api/trails/similar/**", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: json({ detail: "x", reason: "assistant_unavailable" }) }),
    );
    await page.route("**/api/trails/narrate", (route) =>
      route.fulfill({ status: 429, contentType: "application/json", headers: { "Retry-After": "30" }, body: json({ detail: "Slow down" }) }),
    );
    await page.route("**/api/chat", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: json({ detail: "x", reason: "assistant_unavailable" }) }),
    );
    await page.route(/\/api\/reviews\//, (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: json({ detail: "none" }) }),
    );
    await page.goto(`/?trail=${encodeURIComponent(MESA)}`);
    await expect(page.getByTestId("weather").getByTestId("error-retry")).toBeVisible({ timeout: 20_000 });
    await tab(page, "reviews").click();
    await expect(page.getByTestId("detail-panel-reviews").getByRole("heading", { level: 3 }).first()).toBeVisible();
    await page.goto("/?tab=ask");
    await sendChat(page, "hi");
    await expect(page.getByTestId("chat-notice")).toBeVisible();
    await page.waitForTimeout(1000);
    expect(reports).toEqual([]);
  });
});

test.describe("console audit", () => {
  test("no console errors for expected empties across trails, tabs and chat", async ({ page, request }, testInfo) => {
    test.setTimeout(240_000);
    await mockAi(page);
    const consoleErrors: string[] = [];
    const resourceFailures: string[] = [];
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      if (m.text().startsWith("Failed to load resource")) resourceFailures.push(`${m.text()} ${m.location().url}`);
      else consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));

    const list = (await (await request.get("/api/trails/featured?limit=10000")).json()).trails as {
      trail_id: string;
      source: string;
      difficulty?: string;
      avg_rating?: number;
      review_count?: number;
    }[];
    const first = (f: (t: (typeof list)[number]) => boolean) => list.find(f)?.trail_id;
    const picks = new Set<string>();
    for (const id of [
      first((t) => t.source === "NPS"),
      first((t) => t.source === "USFS"),
      first((t) => t.source === "OSM"),
      first((t) => t.source === "cotrex"),
      first((t) => (t.difficulty ?? "").toLowerCase() === "unknown"),
      first((t) => !t.avg_rating && !t.review_count),
    ]) {
      if (id) picks.add(id);
    }
    for (let i = 0; picks.size < 10 && i < list.length; i += Math.floor(list.length / 7)) picks.add(list[i].trail_id);
    expect(picks.size).toBe(10);

    await page.goto("/");
    await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
    const nogeo = [...picks][0]; // one trail with no geometry: the geometry answer is a 404
    for (const id of picks) {
      if (id === nogeo) {
        await page.route(/\/api\/geometry\?/, (route) =>
          route.fulfill({ status: 404, contentType: "application/json", body: json({ detail: "Trail geometry not found" }) }),
        );
      }
      await page.goto(`/?trail=${encodeURIComponent(id)}`);
      await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
      for (const t of ["route", "conditions", "reviews", "overview"] as const) {
        await tab(page, t).click();
        await expect(page.getByTestId(`detail-panel-${t}`).getByRole("heading", { level: 3 }).first()).toBeVisible({ timeout: 20_000 });
      }
      await page.waitForTimeout(400);
      if (id === nogeo) await page.unroute(/\/api\/geometry\?/);
    }

    await page.goto("/?tab=ask");
    await sendChat(page, "Easy hikes near Denver?");
    await expect(page.getByText("A mocked answer.")).toBeVisible();
    for (const t of ["saved", "me", "explore"]) await page.getByTestId(`tab-${t}`).click();
    await page.waitForTimeout(500);

    testInfo.annotations.push({ type: "resource-failures", description: resourceFailures.join(" | ") });
    console.log(`[${testInfo.project.name}] resource failures (browser network lines):`, resourceFailures);
    expect(consoleErrors).toEqual([]);
  });
});

const shotsDir = process.env.SHOTS_DIR;

test.describe("@shots honest states", () => {
  test.skip(!shotsDir, "set SHOTS_DIR to capture screenshots");

  test("backend down, chat states, route thumbnail", async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const dir = shotsDir as string;
    fs.mkdirSync(dir, { recursive: true });
    const shot = (name: string) => page.screenshot({ path: path.join(dir, `${project}-${name}.png`) });
    await mockAi(page);
    const be = await backend(page);

    be.set("proxy");
    await page.goto("/");
    await raiseSheet(page);
    await expect(page.getByTestId("error-retry").first()).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await shot("5b-01-backend-down-list");

    be.set("up");
    await page.getByTestId("error-retry").first().click();
    await openFirstCard(page);
    await expect(page.getByTestId("route-thumbnail")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ai-summary")).toContainText("mocked");
    await page.waitForTimeout(500);
    await shot("5b-02-route-thumbnail-header");

    await page.getByTestId("detail-back").click();
    be.set("proxy");
    await page.getByTestId("trail-card").nth(1).getByRole("button").first().click();
    await expect(page.getByTestId("weather").getByTestId("error-retry")).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await shot("5b-03-backend-down-detail");
    be.set("up");

    let mode: "503" | "429" | "ok" = "503";
    await page.route("**/api/chat", (route) =>
      mode === "503"
        ? route.fulfill({ status: 503, contentType: "application/json", body: json({ detail: "x", reason: "assistant_unavailable" }) })
        : mode === "429"
          ? route.fulfill({
              status: 429,
              contentType: "application/json",
              headers: { "Retry-After": "30" },
              body: json({ detail: "You've asked a lot of questions. Give me a moment." }),
            })
          : route.fallback(),
    );
    await page.goto("/?tab=ask");
    await sendChat(page, "What is a good easy hike?");
    await expect(page.getByTestId("chat-notice")).toBeVisible();
    await page.waitForTimeout(300);
    await shot("5b-04-chat-unavailable");
    mode = "429";
    await page.getByTestId("chat-retry").click();
    await expect(page.getByTestId("chat-countdown")).toBeVisible();
    await page.waitForTimeout(300);
    await shot("5b-05-chat-rate-limited");
  });
});
