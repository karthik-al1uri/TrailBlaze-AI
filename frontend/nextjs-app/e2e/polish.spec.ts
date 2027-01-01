import { test, expect, type Page } from "./fixtures";
import { MESA, expectNoSeriousA11y, isMobile, listCount, searchAndWait, waitForList } from "./helpers";

/** On a phone the results sheet is full and covers the map; lower it to the map view. No-op on desktop. */
async function showMap(page: Page) {
  const toggle = page.getByTestId("view-map");
  if (await toggle.isVisible()) {
    await toggle.click();
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
    await page.waitForTimeout(500);
  }
}
import { mockAll } from "./mocks";

// Stage 3.5 map polish: two-tier sticky pins, numberless clusters, trail lines up close, the opt-in
// ski-style difficulty, no trail counts anywhere, the phone sheet over a live map, and motion that
// switches off under reduced motion. Trail data is the real backend's; tiles and AI are mocked.

const SKI_KEY = "trailblaze_ski_style";

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

type Scheme = "light" | "dark";

async function open(page: Page, scheme: Scheme = "light") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto("/");
  await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
}

/** Leaflet exports window.L; capture the map instance the first time it reports its zoom. */
async function grabMap(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { L: { Map: { prototype: { getZoom(): number } } }; __map?: unknown };
    const orig = w.L.Map.prototype.getZoom;
    w.L.Map.prototype.getZoom = function (this: unknown) {
      w.__map = this;
      return orig.call(this as never);
    };
  });
  await page.locator(".leaflet-control-zoom-in").dispatchEvent("click");
  await idle(page);
}

/** The map has stopped moving (a flight or a zoom is over). */
const idle = (page: Page) =>
  page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { _animatingZoom?: boolean } }).__map;
    return !m?._animatingZoom && !document.querySelector('[data-testid="trail-map"][data-moving]');
  });

async function setView(page: Page, lat: number, lng: number, zoom: number) {
  await idle(page);
  await page.evaluate(
    ([la, ln, z]) => {
      const m = (window as unknown as { __map: { setView(c: number[], z: number, o: object): void } }).__map;
      m.setView([la, ln], z, { animate: false });
    },
    [lat, lng, zoom] as const,
  );
}

const mode = (page: Page) => page.getByTestId("trail-map").getAttribute("data-pin-mode");

/** A region search: the map flies to Boulder and shows two-tier pins. */
async function regionSearch(page: Page) {
  await searchAndWait(page, "Boulder");
  await expect.poll(() => mode(page), { timeout: 20_000 }).toBe("pins");
  await expect(page.locator(".pin-pill").first()).toBeAttached({ timeout: 20_000 });
  await idle(page);
}

const COUNT_TEXT = /\d[\d,.]*\s*(\+\s*)?(trails?|results?|matches|hikes?)\b/i;

/** What a person can read on the screen (rendered text), so hidden hooks do not count. */
const screenText = (page: Page) => page.evaluate(() => document.body.innerText);

test.describe("two-tier, sticky pins @ci", () => {
  test("a region shows at most 20 pills with only the length, every other trail is a dot with a 44 px tap area", async ({ page }) => {
    await open(page);
    await regionSearch(page);
    const info = await page.evaluate(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const inView = (r: DOMRect) => r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh;
      const pills = [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon.pin-pill")];
      const dots = [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon.pin-dot")];
      return {
        pillsInView: pills.filter((p) => inView(p.getBoundingClientRect())).length,
        pills: pills.length,
        dots: dots.length,
        pillText: pills.map((p) => p.innerText.trim()),
        dotText: dots.map((p) => p.innerText.trim()).filter(Boolean),
        smallest: [...pills, ...dots].map((p) => {
          const r = p.getBoundingClientRect();
          return Math.min(r.width, r.height);
        }),
        visibleDot: dots[0]?.querySelector<HTMLElement>(".dshape")?.getBoundingClientRect().width ?? 0,
      };
    });
    expect(info.pills).toBeGreaterThan(0);
    expect(info.pillsInView).toBeLessThanOrEqual(20);
    expect(info.dots).toBeGreaterThan(0);
    for (const t of info.pillText) expect(t).toMatch(/^\d+(\.\d)? mi$/); // only the length: no name, no other number
    expect(info.dotText).toEqual([]);
    for (const m of info.smallest) expect(m).toBeGreaterThanOrEqual(43.5);
    expect(info.visibleDot).toBeLessThanOrEqual(12); // the dot itself is small
  });

  test("the pill cap (18) holds while zooming in and out, and after each zoom", async ({ page }) => {
    await open(page);
    await grabMap(page);
    await regionSearch(page);
    const pillsInView = () =>
      page.evaluate(() => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        return [...document.querySelectorAll<HTMLElement>(".leaflet-marker-icon.pin-pill")].filter((p) => {
          const r = p.getBoundingClientRect();
          return r.right > 0 && r.left < vw && r.bottom > 0 && r.top < vh;
        }).length;
      });
    const zoomBy = (d: number) =>
      page.evaluate((delta) => {
        const m = (window as unknown as { __map: { getZoom(): number; setZoom(z: number): void } }).__map;
        m.setZoom(m.getZoom() + delta);
      }, d);
    const samples: number[] = [];
    for (const d of [1, -1, -1, 1, 1]) {
      await zoomBy(d);
      // During the animation and for a moment after it.
      for (let i = 0; i < 12; i++) {
        samples.push(await pillsInView());
        await page.waitForTimeout(60);
      }
      await idle(page);
      await page.waitForTimeout(200);
      samples.push(await pillsInView());
    }
    expect(Math.max(...samples), `pills in view, sampled: ${samples.join(" ")}`).toBeLessThanOrEqual(18);
    expect(Math.max(...samples)).toBeGreaterThan(0);
  });

  test("clusters at the state view have no number, no name and a plain label", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy");
    await expect.poll(() => mode(page)).toBe("clusters");
    const clusters = page.locator(".leaflet-marker-icon.pin-cluster");
    await expect(clusters.first()).toBeAttached();
    const info = await clusters.evaluateAll((els) =>
      els.map((e) => ({ text: (e as HTMLElement).innerText.trim(), label: e.getAttribute("aria-label") ?? "", size: Math.min(e.getBoundingClientRect().width, e.getBoundingClientRect().height) })),
    );
    expect(info.length).toBeGreaterThan(0);
    for (const c of info) {
      expect(c.text).toBe("");
      expect(c.label).toBe("Trails in this area");
      expect(c.size).toBeGreaterThanOrEqual(43.5);
    }
    // No pill or dot at this zoom.
    await expect(page.locator(".leaflet-marker-icon.pin-pill")).toHaveCount(0);
  });

  test("panning a little keeps the pins already on screen: same elements, same shape", async ({ page }) => {
    await open(page);
    await grabMap(page);
    await regionSearch(page);
    // Wait until the pin count has settled (same count on several polls in a row) before sampling: under load the layer fills in a few steps.
    const pinTotal = () => page.locator(".leaflet-marker-icon[data-trail-id]").count();
    let last = -1;
    let stable = 0;
    await expect
      .poll(
        async () => {
          const n = await pinTotal();
          stable = n > 10 && n === last ? stable + 1 : 0;
          last = n;
          return stable;
        },
        { message: "the pin count settles above 10", timeout: 20_000, intervals: [250] },
      )
      .toBeGreaterThanOrEqual(4);
    const before = await page.evaluate(() => {
      const w = window as unknown as { __pins: Map<string, { el: Element; cls: string }> };
      w.__pins = new Map();
      for (const el of document.querySelectorAll<HTMLElement>(".leaflet-marker-icon[data-trail-id]")) {
        w.__pins.set(el.dataset.trailId!, { el, cls: el.className.replace(/leaflet-[\w-]+|\s+/g, " ").trim() });
      }
      return w.__pins.size;
    });
    expect(before).toBeGreaterThan(10);
    await page.evaluate(() => {
      (window as unknown as { __map: { panBy(o: number[], opts: object): void } }).__map.panBy([70, 40], { animate: false });
    });
    await idle(page);
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => {
      const w = window as unknown as { __pins: Map<string, { el: Element; cls: string }> };
      let kept = 0;
      let swapped = 0;
      let reshaped = 0;
      for (const [id, rec] of w.__pins) {
        const now = document.querySelector<HTMLElement>(`.leaflet-marker-icon[data-trail-id="${CSS.escape(id)}"]`);
        if (!now) continue;
        if (now === rec.el) kept++;
        else swapped++;
        const cls = now.className.replace(/leaflet-[\w-]+|\s+/g, " ").trim();
        const tier = (c: string) => (c.includes("pin-pill") ? "pill" : "dot");
        if (tier(cls) !== tier(rec.cls)) reshaped++;
      }
      return { kept, swapped, reshaped };
    });
    expect(after.swapped).toBe(0);
    expect(after.reshaped).toBe(0);
    expect(after.kept).toBeGreaterThanOrEqual(before - 2);
  });

  test("zoomed in close, the trail lines are drawn in difficulty color, with a pin only at the trailhead", async ({ page }) => {
    await open(page);
    await grabMap(page);
    // Mesa Trail (Colorado Springs) is the trail with a stored route in every database the tests use.
    await searchAndWait(page, "Colorado Springs");
    await expect.poll(() => mode(page), { timeout: 20_000 }).toBe("pins");
    const t = (await (await page.request.get("/api/trails/by-id/" + encodeURIComponent(MESA))).json()) as { lat?: number; lng?: number };
    test.skip(typeof t.lat !== "number" || typeof t.lng !== "number", "no coordinates for the seeded trail");
    await idle(page);
    await setView(page, t.lat!, t.lng!, 15);
    await expect(page.locator(`.leaflet-marker-icon[data-trail-id="${MESA}"]`)).toBeAttached({ timeout: 20_000 });
    await expect(page.locator("path.trail-line.route-line").first()).toBeAttached({ timeout: 20_000 });
    expect(await mode(page)).toBe("pins");
    // At region zoom there are no lines.
    await setView(page, t.lat!, t.lng!, 10);
    await expect(page.locator("path.trail-line")).toHaveCount(0, { timeout: 10_000 });
  });
});

test.describe("selected trail", () => {
  test("opening a pin card grows the pin, draws the route and steps the other pins back", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await expect(page.locator(".leaflet-marker-icon.pin-selected")).toHaveCount(1);
    await expect(page.locator('.leaflet-marker-icon[aria-label$=", selected"]')).toHaveCount(1);
    await expect(page.getByTestId("trail-map")).toHaveClass(/pins-dim/);
    await expect(page.locator(".route-line").first()).toBeAttached({ timeout: 20_000 });
    await page.getByTestId("pin-card-close").click();
    // Closing the card keeps the trail selected for the map; leaving the search clears it.
    await page.getByTestId("explore-clear").click();
    await expect(page.getByTestId("trail-map")).not.toHaveClass(/pins-dim/);
  });
});

test.describe("no counts on the user side @ci", () => {
  test("the home, results, no-match and Saved never show how many trails there are", async ({ page }) => {
    await page.addInitScript((id) => localStorage.setItem("trailblaze_favorites", JSON.stringify([id])), MESA);
    await open(page);
    await waitForList(page);
    expect(await screenText(page)).not.toMatch(COUNT_TEXT);
    for (const q of ["easy", "Boulder", "easy dog-friendly under 5 mi", "Mesa Trial", "Cottonwood Trail", "Mesa Trailx Qqq"]) {
      await searchAndWait(page, q);
      expect(await screenText(page), q).not.toMatch(COUNT_TEXT);
      // Cluster icons and pins carry no numbers either (a pill's length like "3.2 mi" is the one number allowed).
      // Poll: a dot that is being upgraded to a length pill can briefly carry the pill's text mid-transition.
      await expect
        .poll(
          () =>
            page
              .locator(".leaflet-marker-icon.pin-cluster, .leaflet-marker-icon.pin-dot")
              .evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText).filter((t) => /\d/.test(t))),
          { message: q },
        )
        .toEqual([]);
      const labels = await page.locator(".leaflet-marker-icon.pin-cluster").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
      for (const t of labels) expect(t, q).not.toMatch(/\d/);
    }
    await page.getByTestId("tab-saved").click();
    await expect(page.getByTestId("saved-list")).toBeVisible({ timeout: 20_000 });
    expect(await screenText(page)).not.toMatch(COUNT_TEXT);
    await expect(page.getByTestId("saved-compare-button")).toHaveText("Compare");
  });

  test("a failed or empty map says so in words, never with a number", async ({ page }) => {
    await open(page);
    await expect(page.getByTestId("map-count")).toHaveText("Search to see trails on the map");
    expect(await screenText(page)).not.toMatch(COUNT_TEXT);
  });
});

test.describe("ski-style difficulty", () => {
  test("@ci off by default; Me, Settings turns it on; pins, legend and badges switch shape; it survives a reload", async ({ page }) => {
    await open(page);
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-ski"))).toBe(false);
    expect(await page.evaluate((k) => localStorage.getItem(k), SKI_KEY)).toBeNull();
    // Default: pins and the legend are round, badges have no shape.
    await regionSearch(page);
    await showMap(page);
    await page.getByTestId("legend-chip").click();
    const radius = (sel: string) => page.locator(sel).first().evaluate((el) => getComputedStyle(el).borderRadius);
    expect(await radius('[data-testid="legend-list"] .d-moderate .dshape')).not.toBe("2px");
    await expect(page.getByTestId("difficulty-badge").first().locator(".dshape")).toBeHidden();

    await page.getByTestId("tab-me").click();
    const toggle = page.getByTestId("ski-style-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-ski", "1");
    expect(await page.evaluate((k) => localStorage.getItem(k), SKI_KEY)).toBe("1");

    // The preview in Settings shows circle, square and diamond.
    const shapes = await page.getByTestId("ski-preview").locator(".dshape").evaluateAll((els) =>
      els.map((e) => ({ r: getComputedStyle(e).borderRadius, t: getComputedStyle(e).transform })),
    );
    expect(shapes[0].r).not.toBe("2px");
    expect(shapes[1].r).toBe("2px");
    expect(shapes[2].t).not.toBe("none");

    // Back on Explore the pins follow: moderate is square, hard is a diamond, and badges show the shape beside the word.
    await page.getByTestId("tab-explore").click();
    await expect(page.locator(".leaflet-marker-icon.pin-dot.d-moderate .dshape").first()).toBeAttached({ timeout: 20_000 });
    expect(await radius(".leaflet-marker-icon.pin-dot.d-moderate .dshape")).toBe("2px");
    const hard = page.locator(".leaflet-marker-icon.pin-dot.d-hard .dshape");
    if ((await hard.count()) > 0) expect(await hard.first().evaluate((el) => getComputedStyle(el).transform)).not.toBe("none");
    await page.getByTestId("legend-chip").click();
    if (!(await page.getByTestId("legend-list").isVisible())) await page.getByTestId("legend-chip").click();
    await expect(page.getByTestId("legend-list")).toContainText("Moderate");
    expect(await radius('[data-testid="legend-list"] .d-moderate .dshape')).toBe("2px");
    const badge = page.getByTestId("difficulty-badge").first();
    if ((await badge.count()) > 0) {
      await expect(badge.locator(".dshape")).toBeAttached();
      await expect(badge).toContainText(/Easy|Moderate|Hard|Unrated/); // the word stays
    }

    await page.reload();
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("html")).toHaveAttribute("data-ski", "1");
    await page.getByTestId("tab-me").click();
    await expect(page.getByTestId("ski-style-toggle")).toBeChecked();
    await page.getByTestId("ski-style-toggle").click();
    await expect(page.locator("html")).not.toHaveAttribute("data-ski", /.*/);
    expect(await page.evaluate((k) => localStorage.getItem(k), SKI_KEY)).toBeNull();
  });

  test("the toggle is a 44 px target", async ({ page }) => {
    await page.goto("/?tab=me");
    const box = await page.getByTestId("ski-style-toggle").locator("xpath=ancestor::label").boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`@ci contrast holds in both styles (${scheme})`, async ({ page }) => {
      await open(page, scheme);
      await regionSearch(page);
      await showMap(page);
      await page.getByTestId("legend-chip").click();
      for (const ski of [false, true]) {
        await page.evaluate((on) => document.documentElement.toggleAttribute("data-ski", on), ski);
        const bad = await page.evaluate(() => {
          const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number);
          const lum = (rgb: number[]) => {
            const f = (v: number) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
          };
          const ratio = (a: string, b: string) => {
            const [x, y] = [lum(parse(a)), lum(parse(b))].sort((p, q) => q - p);
            return (x + 0.05) / (y + 0.05);
          };
          const root = getComputedStyle(document.documentElement);
          const resolve = (v: string) => {
            const probe = document.createElement("i");
            probe.style.color = `var(${v})`;
            document.body.appendChild(probe);
            const c = getComputedStyle(probe).color;
            probe.remove();
            return c;
          };
          const surface = resolve("--color-surface");
          const edge = resolve("--color-ski-edge");
          void root;
          const out: string[] = [];
          for (const el of document.querySelectorAll<HTMLElement>(".leaflet-marker-icon.pin-pill .pin-body")) {
            const cs = getComputedStyle(el);
            // Pills sit on the map, not on a surface: text against the pill itself.
            const r = ratio(cs.color, cs.backgroundColor);
            if (r < 4.5) out.push(`pill text ${r.toFixed(2)}`);
          }
          for (const el of document.querySelectorAll<HTMLElement>(".dshape")) {
            if (el.offsetParent === null) continue;
            const cs = getComputedStyle(el);
            const fill = cs.backgroundColor.startsWith("rgba(0, 0, 0, 0)") ? cs.getPropertyValue("color") : cs.backgroundColor;
            // A shape reads when its fill or its edge stands apart from what it sits on (3:1 for graphics).
            const r = Math.max(ratio(fill, surface), ratio(edge, surface));
            if (r < 3) out.push(`shape ${r.toFixed(2)}`);
          }
          for (const el of document.querySelectorAll<HTMLElement>('[data-testid="legend-list"] li, [data-testid="legend-chip"]')) {
            const r = ratio(getComputedStyle(el).color, surface);
            if (r < 4.5) out.push(`legend text ${r.toFixed(2)}`);
          }
          for (const el of document.querySelectorAll<HTMLElement>('[data-testid="difficulty-badge"]')) {
            const cs = getComputedStyle(el);
            const r = ratio(cs.color, cs.backgroundColor);
            if (r < 4.5) out.push(`badge ${r.toFixed(2)}`);
          }
          return out;
        });
        expect(bad, `${scheme} ${ski ? "ski" : "default"}`).toEqual([]);
      }
    });
  }
});

test.describe("search box", () => {
  test("@ci the whole placeholder is readable: it wraps to two lines instead of clipping", async ({ page }) => {
    await open(page);
    const box = page.getByTestId("explore-search");
    const res = await box.evaluate((el: HTMLTextAreaElement) => {
      const cs = getComputedStyle(el);
      const avail = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const words = el.placeholder.split(" ");
      let lines = 1;
      let line = "";
      for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (ctx.measureText(next).width > avail && line) {
          lines++;
          line = w;
        } else line = next;
      }
      const lineH = parseFloat(cs.lineHeight);
      return { lines, fits: lines * lineH <= el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) + 1, font: parseFloat(cs.fontSize), h: el.getBoundingClientRect().height };
    });
    expect(res.lines).toBeLessThanOrEqual(2);
    expect(res.fits).toBe(true);
    expect(res.font).toBeGreaterThanOrEqual(12);
    expect(res.h).toBeGreaterThanOrEqual(44);
    // Typing and Enter still search.
    await box.fill("easy");
    await box.press("Enter");
    await expect(page.getByTestId("results-count")).toHaveText("Trails in this area", { timeout: 20_000 });
  });
});

test.describe("phone sheet over a live map", () => {
  test.beforeEach(async ({}, testInfo) => {
    test.skip(!isMobile(testInfo), "phone layout");
  });

  /** Drag the sheet handle by dy pixels (negative = up). */
  async function dragHandle(page: Page, dy: number) {
    const b = (await page.getByTestId("sheet-handle").boundingBox())!;
    const x = b.x + b.width / 2;
    const y = b.y + b.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + dy / 2, { steps: 4 });
    await page.mouse.move(x, y + dy, { steps: 4 });
    await page.mouse.up();
  }
  const sheetHeight = async (page: Page) => Math.round((await page.getByTestId("app-panel").boundingBox())!.height);

  test("@ci three snap heights: peek, half and full, by dragging the handle", async ({ page }) => {
    await open(page);
    const panel = page.getByTestId("app-panel");
    await expect(panel).toHaveAttribute("data-snap", "half");
    expect(Math.abs((await sheetHeight(page)) - 422)).toBeLessThanOrEqual(3);
    await dragHandle(page, 400);
    await expect(panel).toHaveAttribute("data-snap", "peek");
    await page.waitForTimeout(500);
    expect(Math.abs((await sheetHeight(page)) - 136)).toBeLessThanOrEqual(3);
    await dragHandle(page, -300);
    await expect(panel).toHaveAttribute("data-snap", "half");
    await dragHandle(page, -400);
    await expect(panel).toHaveAttribute("data-snap", "full");
    await page.waitForTimeout(500);
    const full = await sheetHeight(page);
    expect(full).toBeGreaterThan(650);
    // The map is alive behind the sheet.
    await expect(page.getByTestId("trail-map")).toBeVisible();
  });

  test("@ci dragging the map updates the list in the sheet", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "easy");
    await page.getByTestId("view-map").click();
    await expect(page.getByTestId("app-panel")).toHaveAttribute("data-snap", "peek");
    await page.waitForTimeout(600);
    const all = await listCount(page);
    expect(all).toBeGreaterThan(0);
    // Drag the map with a finger-like motion in the free area above the sheet.
    // Far enough that trails at the edge of a dense, state-wide result leave the view (a short drag can keep them all in).
    await page.mouse.move(260, 300);
    await page.mouse.down();
    await page.mouse.move(100, 380, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => listCount(page)).toBeLessThan(all);
    await page.getByTestId("view-list").click();
    await expect(page.getByTestId("results-title")).toHaveText("Trails in this area");
    const names = await page.getByTestId("trail-card").evaluateAll((els) => els.slice(0, 5).map((el) => el.querySelector("h3")?.textContent ?? ""));
    expect(names.length).toBeGreaterThan(0);
  });
});

test.describe("motion", () => {
  test("@ci reduced motion switches the pin, card and sheet animations off", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await regionSearch(page);
    const dur = await page.locator(".pin-body").first().evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
    expect(dur).toBeLessThan(0.01);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    const card = await page.getByTestId("pin-card").evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
    expect(card).toBeLessThan(0.01);
    const sheet = await page.getByTestId("app-panel").evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration));
    expect(sheet).toBeLessThan(0.01);
    await page.waitForTimeout(200);
    const running = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === "running" && (a.effect?.getComputedTiming().duration as number) > 50 && !(a.effect as KeyframeEffect).target?.closest(".motion-essential")).length,
    );
    expect(running).toBe(0);
  });

  test("with motion on, pins fade in and the card animates within 150 to 700 ms", async ({ page }) => {
    await open(page);
    await regionSearch(page);
    const ms = await page.locator(".pin-body").first().evaluate((el) => parseFloat(getComputedStyle(el).animationDuration) * 1000);
    expect(ms).toBeGreaterThanOrEqual(150);
    expect(ms).toBeLessThanOrEqual(700);
    await searchAndWait(page, "Mesa Trail");
    const card = await page.getByTestId("pin-card").evaluate((el) => parseFloat(getComputedStyle(el).animationDuration) * 1000);
    expect(card).toBeGreaterThanOrEqual(150);
    expect(card).toBeLessThanOrEqual(700);
  });
});

test.describe("axe", () => {
  test("@ci home and results have no violations of any impact", async ({ page }) => {
    await open(page);
    await waitForList(page);
    await expectNoSeriousA11y(page, undefined, true);
    await regionSearch(page);
    await expectNoSeriousA11y(page, undefined, true);
  });

  test("@ci the pin card has no violations", async ({ page }) => {
    await open(page);
    await searchAndWait(page, "Mesa Trail");
    await expect(page.getByTestId("pin-card")).toBeVisible();
    await expectNoSeriousA11y(page, undefined, true);
  });

  for (const ski of [false, true]) {
    test(`@ci Me, Settings has no violations (${ski ? "ski style" : "default style"})`, async ({ page }) => {
      await page.goto("/?tab=me");
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      if (ski) await page.getByTestId("ski-style-toggle").click();
      await expectNoSeriousA11y(page, undefined, true);
    });
  }
});
