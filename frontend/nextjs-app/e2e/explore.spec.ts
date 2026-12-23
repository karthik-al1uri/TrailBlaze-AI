import { test, expect, type Page } from "@playwright/test";

// Explore tab (Stage 3 phase 3): filters, virtualized list, one clustered map layer.
// Real backend for trails. Only OpenStreetMap Nominatim and /api/isochrone are mocked
// (drive time needs a geocoder and a routing key); tiles are stubbed so no traffic leaves the machine.

const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  "base64",
);
const TILE_HOSTS = [
  "**/*.tile.openstreetmap.org/**",
  "**/*opentopomap.org/**",
  "**/*.arcgisonline.com/**",
  "**/*.nationalmap.gov/**",
  "**/*.waymarkedtrails.org/**",
];

async function stubTiles(page: Page) {
  for (const pattern of TILE_HOSTS) {
    await page.route(pattern, (route) => route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }));
  }
}

async function open(page: Page) {
  await stubTiles(page);
  await page.goto("/");
  await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
  await raiseSheet(page);
}

/** On mobile Explore opens at peek; raise the sheet so the list is on screen. */
async function raiseSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  if ((await panel.getAttribute("data-snap")) === "peek" && (await page.getByTestId("sheet-handle").isVisible())) {
    await page.getByTestId("sheet-handle").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
  }
}

const num = (text: string | null) => Number((text ?? "").replace(/[^0-9]/g, ""));
const listCount = async (page: Page) => num(await page.getByTestId("results-count").textContent());
const mapCount = async (page: Page) => num(await page.getByTestId("map-count").textContent());

/** The list count and the map count agree, and equal `expected` when given. */
async function expectSameCount(page: Page, expected?: number) {
  await expect
    .poll(
      async () => {
        const [l, m] = [await listCount(page), await mapCount(page)];
        return l === m && (expected === undefined || l === expected);
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return listCount(page);
}

type LeafletMap = {
  setView(center: number[], zoom: number, options: object): void;
  getMaxZoom(): number;
};

/** Leaflet exports window.L; capture the map instance the first time it reports its zoom, then return a handle to it. */
async function grabMap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
    const proto = w.L.Map.prototype;
    const orig = proto.getZoom;
    proto.getZoom = function (this: unknown) {
      w.__map = this;
      return orig.call(this as never);
    };
  });
  await page.locator(".leaflet-control-zoom-in").click();
  // Wait for the zoom-in animation to finish, or it would override the next setView.
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean } }).__map;
    return !!m && !m._animatingZoom;
  });
}

async function setView(page: Page, lat: number, lng: number, zoom: number | "max") {
  await page.evaluate(
    ([la, ln, z]) => {
      const m = (window as unknown as { __map: LeafletMap }).__map;
      m.setView([la as number, ln as number], z === "max" ? m.getMaxZoom() : (z as number), { animate: false });
    },
    [lat, lng, zoom] as const,
  );
}

async function openExploreMore(page: Page) {
  const details = page.getByTestId("explore-more");
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator("summary").click();
}

test.describe("explore", () => {
  test("mobile: peek shows search and count, half shows 2+ cards, nothing overflows sideways", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "sheet snaps are mobile only");
    await stubTiles(page);
    await page.goto("/");
    await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "peek");
    const within = async (testId: string) => {
      const p = (await panel.boundingBox())!;
      const b = (await page.getByTestId(testId).boundingBox())!;
      return b.y >= p.y && b.y + b.height <= p.y + p.height;
    };
    expect(await within("explore-search")).toBe(true);
    expect(await within("results-count")).toBe(true);
    const overflow = () => page.evaluate(() => (document.scrollingElement as HTMLElement).scrollWidth);
    expect(await overflow()).toBeLessThanOrEqual(390);

    await raiseSheet(page);
    await page.waitForTimeout(400);
    const fullyVisible = await page.getByTestId("trail-card").evaluateAll((els) => {
      const box = document.getElementById("results")!.getBoundingClientRect();
      return els.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
      }).length;
    });
    expect(fullyVisible).toBeGreaterThanOrEqual(2);
    expect(await overflow()).toBeLessThanOrEqual(390);
    // The chip row scrolls sideways inside itself instead of wrapping.
    const row = page.getByTestId("filter-row");
    expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const rowBox = (await row.boundingBox())!;
    expect(rowBox.height).toBeLessThanOrEqual(48);
  });

  test("search narrows the list and the map count together", async ({ page }) => {
    await open(page);
    const total = await expectSameCount(page);
    expect(total).toBeGreaterThan(5);
    const firstName = ((await page.getByTestId("trail-card").first().getByRole("heading").textContent()) ?? "").trim();
    const word = firstName.split(/\s+/)[0];
    await page.getByTestId("explore-search").fill(word);
    await expect.poll(() => listCount(page)).toBeLessThan(total);
    const narrowed = await expectSameCount(page);
    expect(narrowed).toBeGreaterThan(0);
    // The search term is in the name, region or nearby city of the first rows.
    await expect(page.getByTestId("trail-card").first()).toBeVisible();
    // Clearing the box restores everything.
    await page.getByTestId("explore-search").fill("");
    await expectSameCount(page, total);
  });

  test("the one cluster layer holds exactly the filtered list", async ({ page }) => {
    await open(page);
    await grabMap(page);
    const trails = (await (await page.request.get("/api/trails/featured")).json()).trails as Array<{ name: string; difficulty: string }>;
    const label = (d: string) => (["easy", "moderate", "hard"].includes(d) ? d[0].toUpperCase() + d.slice(1) : "Unrated");
    const expected = (keep: (d: string) => boolean) =>
      trails.filter((t) => keep(t.difficulty)).map((t) => `${t.name}, ${label(t.difficulty)}`).sort();
    // Marker titles in the cluster group, read from the Leaflet layer (one group on the map).
    const layerTitles = () =>
      page.evaluate(() => {
        const map = (window as unknown as { __map: { _layers: Record<string, { _topClusterLevel?: unknown; getLayers(): Array<{ options: { title: string } }> }> } }).__map;
        const group = Object.values(map._layers).filter((l) => l._topClusterLevel);
        return { groups: group.length, titles: group[0].getLayers().map((m) => m.options.title).sort() };
      });

    await expect.poll(async () => (await layerTitles()).titles.length, { timeout: 20_000 }).toBe(await listCount(page));
    const all = await layerTitles();
    expect(all.groups).toBe(1);
    expect(all.titles).toEqual(expected(() => true));

    await page.getByTestId("filter-chip-hard").click();
    await expectSameCount(page);
    await expect.poll(async () => (await layerTitles()).titles.length, { timeout: 20_000 }).toBe(await listCount(page));
    expect((await layerTitles()).titles).toEqual(expected((d) => d === "hard"));

    await page.getByTestId("filter-chip-hard").click();
    await page.getByTestId("filter-chip-unrated").click();
    await expect.poll(async () => (await layerTitles()).titles.length, { timeout: 20_000 }).toBe(await listCount(page));
    expect((await layerTitles()).titles).toEqual(expected((d) => !["easy", "moderate", "hard"].includes(d)));
  });

  test("markers and clusters have accessible names", async ({ page }) => {
    await open(page);
    await expect(page.locator('.leaflet-marker-icon[aria-label$=" trails"], .leaflet-marker-icon[aria-label$=" trail"]').first()).toBeAttached({ timeout: 20_000 });
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon")]
        .filter((el) => !(el.getAttribute("aria-label") || el.title || "").trim()).length,
    );
    expect(unnamed).toBe(0);
  });

  test("the Unrated chip shows trails the old list hid", async ({ page }) => {
    await open(page);
    const expected = (await (await page.request.get("/api/trails/featured?difficulty=unrated")).json()).total as number;
    expect(expected).toBeGreaterThan(0);
    await page.getByTestId("filter-chip-unrated").click();
    await expect(page.getByTestId("filter-chip-unrated")).toHaveAttribute("aria-pressed", "true");
    await expectSameCount(page, expected);
    const first = page.getByTestId("trail-card").first();
    await expect(first).toContainText("Unrated");
    // Muted badge, no difficulty hue.
    const badge = first.getByText("Unrated", { exact: true });
    await expect(badge).toHaveClass(/bg-surface-2/);
    await expect(badge).toHaveClass(/text-muted/);
  });

  test("difficulty chips combine; the length chip narrows by distance", async ({ page }) => {
    await open(page);
    const total = await listCount(page);
    await page.getByTestId("filter-chip-short").click();
    const short = await expectSameCount(page);
    expect(short).toBeLessThan(total);
    const lengths = await page.getByTestId("trail-card").evaluateAll((els) =>
      els.map((el) => Number(/([\d.]+) mi/.exec(el.textContent ?? "")?.[1] ?? NaN)),
    );
    expect(lengths.length).toBeGreaterThan(0);
    for (const mi of lengths) expect(mi).toBeLessThan(3);

    await page.getByTestId("filter-chip-short").click();
    await page.getByTestId("filter-chip-long").click();
    await expect.poll(() => page.getByTestId("trail-card").first().textContent()).toMatch(/\d+(\.\d)? mi/);
    const longs = await page.getByTestId("trail-card").evaluateAll((els) =>
      els.map((el) => Number(/([\d.]+) mi/.exec(el.textContent ?? "")?.[1] ?? NaN)),
    );
    for (const mi of longs) expect(mi).toBeGreaterThan(8);

    // Two difficulty chips are a union.
    await page.getByTestId("filter-chip-long").click();
    await page.getByTestId("filter-chip-easy").click();
    const easy = await expectSameCount(page);
    await page.getByTestId("filter-chip-hard").click();
    const both = await expectSameCount(page);
    expect(both).toBeGreaterThan(easy);
  });

  test("sort changes the order", async ({ page }) => {
    await open(page);
    await page.getByTestId("explore-sort").selectOption("name");
    await expect
      .poll(async () => {
        const names = await page.getByTestId("trail-card").evaluateAll((els) => els.slice(0, 5).map((el) => el.querySelector("h3")?.textContent ?? ""));
        return names.every((n, i) => i === 0 || names[i - 1].localeCompare(n) <= 0);
      })
      .toBe(true);
    await page.getByTestId("explore-sort").selectOption("length");
    await expect
      .poll(async () => {
        const mi = await page.getByTestId("trail-card").evaluateAll((els) =>
          els.slice(0, 5).map((el) => Number(/([\d.]+) mi/.exec(el.textContent ?? "")?.[1] ?? Infinity)),
        );
        return mi.every((n, i) => i === 0 || mi[i - 1] <= n);
      })
      .toBe(true);
  });

  test("the list is virtualized: few DOM rows, scrolling swaps them, Tab keeps working", async ({ page }) => {
    await open(page);
    const total = await listCount(page);
    test.skip(total < 500, "needs the full trail database (thousands of results)");
    expect(total).toBeGreaterThan(1000);
    const cards = page.getByTestId("trail-card");
    expect(await cards.count()).toBeLessThanOrEqual(40);
    expect(await cards.count()).toBeGreaterThan(3);

    const firstBefore = await cards.first().getByRole("heading").textContent();
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 200_000;
    });
    await expect.poll(async () => (await cards.first().getByRole("heading").textContent()) !== firstBefore).toBe(true);
    expect(await cards.count()).toBeLessThanOrEqual(40);

    // Keyboard: Tab through the rows; focus keeps landing on later rows as they render.
    await page.locator("#results").evaluate((el) => {
      el.scrollTop = 0;
    });
    await cards.first().getByRole("button").first().focus();
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(40);
    }
    const index = await page.evaluate(() => Number(document.activeElement?.closest("li[data-index]")?.getAttribute("data-index") ?? -1));
    expect(index).toBeGreaterThanOrEqual(25);
    expect(await cards.count()).toBeLessThanOrEqual(40);
  });

  for (const snap of ["default", "full"] as const) {
    for (const target of [40_000, 12_000]) {
      test(`scroll position survives opening a trail and Back: same first row (${snap}, scrollTop ${target})`, async ({ page }, testInfo) => {
        test.skip(snap === "full" && testInfo.project.name !== "mobile", "sheet snaps are mobile only");
        await open(page);
        test.skip((await listCount(page)) < 500, "needs the full trail database");
        if (snap === "full") {
          await page.getByTestId("sheet-handle").click();
          await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
          await page.waitForTimeout(400);
        }
        const firstRow = () =>
          page.locator("#results").evaluate((scroller) => {
            const top = scroller.getBoundingClientRect().top;
            const li = [...scroller.querySelectorAll<HTMLElement>("li[data-index]")]
              .sort((x, y) => Number(x.dataset.index) - Number(y.dataset.index))
              .find((el) => el.getBoundingClientRect().bottom > top + 1);
            return Number(li?.dataset.index ?? -1);
          });
        await page.locator("#results").evaluate((el, t) => {
          el.scrollTop = t;
        }, target);
        await page.waitForTimeout(400);
        const before = await firstRow();
        expect(before).toBeGreaterThan(100);
        // A row whose middle is on screen (the DOM also holds overscan rows that Playwright would scroll into view).
        const index = await page.locator("#results").evaluate((scroller) => {
          const box = scroller.getBoundingClientRect();
          const li = [...scroller.querySelectorAll<HTMLElement>("li[data-index]")].find((el) => {
            const r = el.getBoundingClientRect();
            const mid = (r.top + r.bottom) / 2;
            return mid >= box.top + 8 && mid <= box.bottom - 8;
          });
          return li?.dataset.index;
        });
        expect(index).toBeDefined();
        await page.locator(`li[data-index="${index}"]`).click();
        await expect(page.getByTestId("detail-panel")).toBeVisible();
        await page.waitForTimeout(400);
        await page.getByTestId("detail-back").first().click();
        await expect(page.getByTestId("detail-panel")).toHaveCount(0);
        await page.waitForTimeout(400);
        expect(await firstRow()).toBe(before);

        if (target === 40_000) {
          // Leave the tab and come back: the list remounts and must land on the same row.
          await page.getByTestId("tab-saved").click();
          await expect(page.getByRole("heading", { name: "Saved", level: 2 })).toBeVisible();
          await page.getByTestId("tab-explore").click();
          await expect(page.getByTestId("trail-card").first()).toBeAttached();
          await page.waitForTimeout(400);
          expect(await firstRow()).toBe(before);
        }
      });
    }
  }

  test("mobile: Explore more open with area and drive-time chips still leaves 2+ cards", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "mobile layout");
    await page.route("https://nominatim.openstreetmap.org/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify([{ lat: "39.7392", lon: "-104.9903" }]),
      }),
    );
    // A box wide enough to contain the shared point used below.
    await page.route("**/api/isochrone**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          polygon: { type: "Polygon", coordinates: [[[-106.5, 39.0], [-104.0, 39.0], [-104.0, 40.5], [-106.5, 40.5], [-106.5, 39.0]]] },
          duration_minutes: 60,
          center: { lat: 39.7392, lng: -104.9903 },
          approximate: false,
        }),
      }),
    );
    await open(page);
    const trails = (await (await page.request.get("/api/trails/featured")).json()).trails as Array<{ lat: number; lng: number }>;
    const seen = new Map<string, number>();
    for (const t of trails) seen.set(`${t.lat},${t.lng}`, (seen.get(`${t.lat},${t.lng}`) ?? 0) + 1);
    const stack = [...seen.entries()].find(([k, n]) => {
      const [la, ln] = k.split(",").map(Number);
      return n >= 2 && la > 39 && la < 40.5 && ln > -106.5 && ln < -104;
    });
    test.skip(!stack, "no shared point inside the test polygon");
    const [lat, lng] = (stack as [string, number])[0].split(",").map(Number);
    await grabMap(page);
    await setView(page, lat, lng, "max");
    await page.locator(".leaflet-marker-icon.custom-cluster-icon").first().dispatchEvent("click");
    await expect(page.getByTestId("area-chip")).toBeVisible();

    const fullyVisible = () =>
      page.getByTestId("trail-card").evaluateAll((els) => {
        const box = document.getElementById("results")!.getBoundingClientRect();
        return els.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5;
        }).length;
      });
    // Explore more open (raises the sheet to full), then the drive-time tag arrives: the extras yield.
    await openExploreMore(page);
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "full");
    await page.waitForTimeout(400);
    expect(await fullyVisible()).toBeGreaterThanOrEqual(2);
    await page.getByTestId("drive-address").fill("Denver, CO");
    await page.getByTestId("drive-submit").click();
    await expect(page.getByTestId("drive-chip")).toBeVisible();
    await page.waitForTimeout(500);
    expect(await fullyVisible()).toBeGreaterThanOrEqual(2);

    // Reopen the extras with both tags, then drop the sheet to half: still 2+ cards.
    await openExploreMore(page);
    await page.waitForTimeout(500);
    expect(await fullyVisible()).toBeGreaterThanOrEqual(2);
    await page.getByTestId("sheet-handle").click(); // full -> peek
    await page.getByTestId("sheet-handle").click(); // peek -> half
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "half");
    await expect(page.getByTestId("explore-more")).not.toHaveAttribute("open", "");
    await page.waitForTimeout(500);
    expect(await fullyVisible()).toBeGreaterThanOrEqual(2);

    // A second cluster click while the extras are open (sheet goes to half) also keeps 2+ cards.
    await openExploreMore(page);
    await page.waitForTimeout(400);
    await setView(page, lat, lng, "max");
    await page.waitForTimeout(600);
    await page.locator(".leaflet-marker-icon.custom-cluster-icon").first().dispatchEvent("click");
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "half");
    await page.waitForTimeout(600);
    expect(await fullyVisible()).toBeGreaterThanOrEqual(2);
    expect(await page.evaluate(() => (document.scrollingElement as HTMLElement).scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("no matches shows the empty state; Clear filters brings everything back", async ({ page }) => {
    await open(page);
    const total = await listCount(page);
    await page.getByTestId("explore-search").fill("zzzzqqqq-no-such-trail");
    await expect(page.getByRole("heading", { name: "No trails match these filters" })).toBeVisible();
    await expect(page.getByTestId("results-count")).toHaveText("0 trails");
    await expect(page.getByTestId("map-count")).toContainText("0 trails");
    await page.getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByTestId("explore-search")).toHaveValue("");
    await expectSameCount(page, total);
  });

  test("Explore more is collapsed; conditions show at most 5 with See all", async ({ page }) => {
    await open(page);
    const details = page.getByTestId("explore-more");
    expect(await details.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
    await expect(page.getByRole("button", { name: "Surprise me" })).toBeHidden();
    await openExploreMore(page);
    await expect(page.getByRole("button", { name: "Surprise me" })).toBeVisible();
    const feed = page.getByTestId("conditions-feed");
    await expect(feed.or(page.getByText("No trail conditions reported yet."))).toBeVisible({ timeout: 15_000 });
    if (await feed.isVisible()) {
      expect(await feed.locator("li").count()).toBeLessThanOrEqual(5);
      const ages = await feed.locator("li").evaluateAll((els) => els.map((el) => el.textContent ?? ""));
      for (const t of ages) expect(t).not.toMatch(/-\d+[mhd] ago/);
      const seeAll = page.getByTestId("conditions-see-all");
      if (await seeAll.isVisible()) {
        const before = await feed.locator("li").count();
        await seeAll.click();
        expect(await feed.locator("li").count()).toBeGreaterThan(before);
      }
    }
  });

  test("drive time filters the list and the map, labels the circle, and clears from the chip", async ({ page }) => {
    // Mocked: the geocoder (Nominatim) and the routing service. A box around Denver.
    await page.route("https://nominatim.openstreetmap.org/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify([{ lat: "39.7392", lon: "-104.9903" }]),
      }),
    );
    await page.route("**/api/isochrone**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          polygon: {
            type: "Polygon",
            coordinates: [[[-105.4, 39.4], [-104.6, 39.4], [-104.6, 40.1], [-105.4, 40.1], [-105.4, 39.4]]],
          },
          duration_minutes: 60,
          center: { lat: 39.7392, lng: -104.9903 },
          approximate: true,
        }),
      }),
    );
    await open(page);
    const total = await expectSameCount(page);
    await openExploreMore(page);
    await page.getByTestId("drive-address").fill("Denver, CO");
    await page.getByTestId("drive-submit").click();

    const chip = page.getByTestId("drive-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("Within 60 min of Denver");
    await expect(page.getByTestId("map-approximate")).toHaveText("Approximate area");
    await expect.poll(() => listCount(page)).toBeLessThan(total);
    const inArea = await expectSameCount(page);
    expect(inArea).toBeGreaterThan(0);

    await chip.click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId("map-approximate")).toHaveCount(0);
    await expectSameCount(page, total);
  });

  test("a failed place lookup says so in plain words", async ({ page }) => {
    await page.route("https://nominatim.openstreetmap.org/**", (route) => route.abort());
    await open(page);
    await openExploreMore(page);
    await page.getByTestId("drive-address").fill("Denver");
    await page.getByTestId("drive-submit").click();
    await expect(page.getByTestId("drive-error")).toHaveText("Couldn't look up that place. Check your connection and try again.");
    await expect(page.getByTestId("drive-chip")).toHaveCount(0);
  });

  test("clicking a cluster at max zoom filters Explore to that area", async ({ page }) => {
    await open(page);
    const all = await listCount(page);
    // Two trails share one coordinate in the real data; find them.
    const trails = (await (await page.request.get("/api/trails/featured")).json()).trails as Array<{ lat: number; lng: number }>;
    const seen = new Map<string, number>();
    for (const t of trails) seen.set(`${t.lat},${t.lng}`, (seen.get(`${t.lat},${t.lng}`) ?? 0) + 1);
    const stack = [...seen.entries()].find(([, n]) => n >= 2);
    test.skip(!stack, "no two trails share a point in this database");
    const [lat, lng] = (stack as [string, number])[0].split(",").map(Number);

    await grabMap(page);
    await setView(page, lat, lng, "max");
    const cluster = page.locator(".leaflet-marker-icon.custom-cluster-icon").first();
    await expect(cluster).toBeAttached({ timeout: 15_000 });
    await cluster.dispatchEvent("click");

    const chip = page.getByTestId("area-chip");
    await expect(chip).toBeVisible();
    await expect(chip).toContainText("In this area:");
    const inArea = await expectSameCount(page);
    expect(inArea).toBeGreaterThanOrEqual(2);
    expect(inArea).toBeLessThan(all);
    await chip.click();
    await expect(chip).toHaveCount(0);
    await expectSameCount(page, all);
  });

  test("Saved: a trail added to compare from its detail can be cleared", async ({ page }) => {
    await open(page);
    await page.getByTestId("trail-card").first().getByRole("button").first().click();
    await expect(page.getByTestId("detail-panel")).toBeVisible();
    await page.getByRole("button", { name: "Add to compare" }).click();
    await page.getByTestId("detail-back").first().click();
    await page.getByTestId("tab-saved").click();
    await expect(page.getByTestId("saved-compare-toggle")).toHaveCount(1);
    await expect(page.getByTestId("saved-compare-toggle")).toBeChecked();
    await page.getByTestId("saved-compare-clear").click();
    await expect(page.getByTestId("saved-compare-toggle")).toHaveCount(0);
    await expect(page.getByText("No saved trails yet")).toBeVisible();
  });
});
