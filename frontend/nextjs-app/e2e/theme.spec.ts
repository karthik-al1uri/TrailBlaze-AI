import { test, expect, type Page } from "./fixtures";
import { MESA, detailTab, expectNoSeriousA11y, isMobile, openTrail, raiseSheet, waitForList } from "./helpers";
import { mockAll } from "./mocks";

// Stage 3 phase 8: dark mode through the tokens (System / Light / Dark in the Me tab), subtle motion that
// switches off under prefers-reduced-motion, and the first paint at both sizes.

const THEME_KEY = "trailblaze_theme";
const DARK_BG = "rgb(14, 18, 16)"; // --color-bg dark, #0e1210
const LIGHT_BG = "rgb(245, 246, 245)"; // --color-bg light, #f5f6f5

const themeAttr = (page: Page) => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const bodyBg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const scheme = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

test.describe("theme control @ci", () => {
  test("System / Light / Dark radiogroup with 44px targets; the choice applies, persists and survives a reload", async ({ page }) => {
    await page.goto("/?tab=me");
    const group = page.getByRole("radiogroup", { name: "Theme" });
    await expect(group).toBeVisible();
    await expect(group.getByRole("radio")).toHaveCount(3);
    await expect(group.getByRole("radio", { name: "System" })).toBeChecked();
    for (const id of ["system", "light", "dark"]) {
      const box = await page.getByTestId(`theme-${id}`).boundingBox();
      expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(43.5);
      expect(box?.width ?? 0, id).toBeGreaterThanOrEqual(43.5);
    }
    expect(await themeAttr(page)).toBeNull();

    await page.getByTestId("theme-dark").click();
    await expect(group.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(await themeAttr(page)).toBe("dark");
    expect(await bodyBg(page)).toBe(DARK_BG);
    expect(await scheme(page)).toBe("dark");
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("dark");

    await page.reload();
    expect(await themeAttr(page)).toBe("dark");
    await expect(page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" })).toBeChecked();

    await page.getByTestId("theme-light").click();
    expect(await themeAttr(page)).toBe("light");
    expect(await bodyBg(page)).toBe(LIGHT_BG);
    expect(await scheme(page)).toBe("light");
    await page.reload();
    expect(await themeAttr(page)).toBe("light");

    await page.getByTestId("theme-system").click();
    expect(await themeAttr(page)).toBeNull();
    expect(await page.evaluate((k) => localStorage.getItem(k), THEME_KEY)).toBe("system");
    await page.reload();
    expect(await themeAttr(page)).toBeNull();
    await expect(page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "System" })).toBeChecked();
  });

  test("arrow keys move the choice", async ({ page }) => {
    await page.goto("/?tab=me");
    await page.getByRole("radio", { name: "System" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Light" })).toBeChecked();
    expect(await themeAttr(page)).toBe("light");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(await themeAttr(page)).toBe("dark");
  });

  test("a broken stored value falls back to System", async ({ page }) => {
    await page.addInitScript((k) => localStorage.setItem(k, "purple"), THEME_KEY);
    await page.goto("/?tab=me");
    expect(await themeAttr(page)).toBeNull();
    await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
  });

  test.describe("system preference", () => {
    test.use({ colorScheme: "dark" });
    test("System follows a dark device; Light overrides it", async ({ page }) => {
      await page.goto("/?tab=me");
      expect(await themeAttr(page)).toBeNull();
      expect(await bodyBg(page)).toBe(DARK_BG);
      await page.getByTestId("theme-light").click();
      expect(await bodyBg(page)).toBe(LIGHT_BG);
      await page.getByTestId("theme-system").click();
      expect(await bodyBg(page)).toBe(DARK_BG);
    });
  });
});

test.describe("drawn routes follow the theme @ci", () => {
  test("switching to Dark mid-session recolors the route line, halo and end dot, with no redraw", async ({ page }) => {
    await openTrail(page, MESA);
    const line = page.locator(".leaflet-overlay-pane path.route-line").first();
    await expect(line).toBeAttached({ timeout: 30_000 });
    const read = () =>
      page.evaluate(() => {
        const css = (sel: string, prop: "stroke" | "fill") => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el)[prop] : null;
        };
        return {
          line: css(".leaflet-overlay-pane path.route-line", "stroke"),
          halo: css(".leaflet-overlay-pane path.route-halo", "stroke"),
          end: css(".leaflet-overlay-pane path.route-end", "fill"),
          success: getComputedStyle(document.documentElement).getPropertyValue("--color-success").trim(),
        };
      });
    const light = await read();
    expect(light.line).toBe("rgb(28, 107, 64)"); // --color-success light, #1c6b40 (Mesa Trail is easy)
    // Opening the Me tab closes the trail, so change the theme under the drawn route: the device
    // switching to dark (System) and the attribute the Me control sets are the same CSS change.
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await read();
    expect(dark.line).toBe("rgb(95, 203, 140)"); // --color-success dark, #5fcb8c
    expect(dark.line).not.toBe(light.line);
    expect(dark.end).toBe("rgb(95, 203, 140)");
    expect(dark.halo).not.toBe(light.halo);
    // And back: an explicit Light (what the Me control writes) wins over the dark device.
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    expect((await read()).line).toBe(light.line);
  });
});

test.describe("no flash of the wrong theme @ci", () => {
  test("data-theme and the dark background exist before the body is parsed", async ({ page }) => {
    await page.addInitScript((k) => {
      localStorage.setItem(k, "dark");
      // Runs before any page script: note the state at the moment <body> is first inserted.
      const w = window as unknown as { __atBody?: { theme: string | null; bg: string } };
      new MutationObserver((_m, obs) => {
        if (document.body) {
          w.__atBody = {
            theme: document.documentElement.getAttribute("data-theme"),
            bg: getComputedStyle(document.documentElement).backgroundColor,
          };
          obs.disconnect();
        }
      }).observe(document, { childList: true, subtree: true });
    }, THEME_KEY);
    await page.goto("/");
    const snap = await page.evaluate(() => (window as unknown as { __atBody?: { theme: string | null; bg: string } }).__atBody);
    expect(snap).toEqual({ theme: "dark", bg: DARK_BG });
  });

  test("the inline script is tiny and sits in <head>", async ({ page }) => {
    const res = await page.request.get("/");
    const html = await res.text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain(THEME_KEY);
    expect(head).toMatch(/<script[^>]*>\(function\(\)\{try\{var t=localStorage/);
  });
});

// Axe in dark: once with the device preference (System), once with the forced attribute on a light device.
const SWEEPS = [
  { name: "system dark", colorScheme: "dark" as const, forced: false },
  { name: "forced dark", colorScheme: "light" as const, forced: true },
];

for (const sweep of SWEEPS) {
  test.describe(`axe in dark mode (${sweep.name}) @ci`, () => {
    test.use({ colorScheme: sweep.colorScheme });
    test.beforeEach(async ({ page }) => {
      if (sweep.forced) await page.addInitScript((k) => localStorage.setItem(k, "dark"), THEME_KEY);
    });
    const dark = async (page: Page) => expect(await bodyBg(page)).toBe(DARK_BG);

    test("Explore", async ({ page }) => {
      await page.goto("/");
      await waitForList(page);
      await raiseSheet(page);
      await dark(page);
      await expectNoSeriousA11y(page);
    });

    for (const name of ["overview", "route", "conditions", "reviews"] as const) {
      test(`trail detail: ${name}`, async ({ page }) => {
        await openTrail(page, MESA);
        await detailTab(page, name).click();
        await expect(page.getByTestId(`detail-panel-${name}`)).toBeVisible();
        if (name === "route") await expect(page.getByTestId("elevation-profile")).toBeVisible({ timeout: 20_000 });
        if (name !== "overview") {
          await expect(
            page.locator(`[data-testid="detail-panel-${name}"] [role="status"]`).filter({ hasText: /^Loading/ }),
          ).toHaveCount(0, { timeout: 20_000 });
        }
        await dark(page);
        await expectNoSeriousA11y(page);
      });
    }

    test("Ask", async ({ page }) => {
      await page.route("**/api/chat", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            answer: "Try **Mesa Trail** for an easy walk, with `code` and a list:\n\n- one\n- two",
            session_id: "dark",
            trails_referenced: [{ trail_id: MESA, source: "cotrex", name: "Mesa Trail", difficulty: "easy", length_miles: 3.9 }],
          }),
        }),
      );
      await page.goto("/?tab=ask");
      await page.getByTestId("chat-input").fill("An easy hike?");
      await page.getByTestId("chat-send").click();
      await expect(page.getByTestId("chat-message")).toHaveCount(3);
      await dark(page);
      await expectNoSeriousA11y(page);
    });

    test("Saved", async ({ page }) => {
      await page.addInitScript(([key, ids]) => localStorage.setItem(key, JSON.stringify(ids)), ["trailblaze_favorites", [MESA]] as const);
      await page.goto("/?tab=saved");
      await expect(page.getByTestId("saved-list").getByRole("heading", { name: "Mesa Trail", exact: true })).toBeVisible({ timeout: 20_000 });
      await dark(page);
      await expectNoSeriousA11y(page);
    });

    test("Me", async ({ page }) => {
      await page.goto("/?tab=me");
      await expect(page.getByTestId("report-problem")).toBeVisible();
      await dark(page);
      await expectNoSeriousA11y(page);
    });

    test("Report a problem dialog", async ({ page }) => {
      await page.goto("/?tab=me");
      await page.getByTestId("report-problem").click();
      await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
      await expectNoSeriousA11y(page);
    });

    test("Layers sheet (mobile)", async ({ page }, testInfo) => {
      test.skip(!isMobile(testInfo), "the Layers sheet is mobile only");
      await page.goto("/");
      await waitForList(page);
      await page.getByTestId("layers-button").click();
      await expect(page.getByTestId("layers-sheet")).toBeVisible();
      await expectNoSeriousA11y(page);
    });
  });
}

// Computed contrast, measured in the browser (the design system table is calculated).
test.describe("dark contrast, measured @ci", () => {
  test.use({ colorScheme: "dark" });

  test("body text, muted text and every badge are at least 4.5:1", async ({ page }, testInfo) => {
    await page.goto("/");
    await waitForList(page);
    await raiseSheet(page);
    const measure = () =>
      page.evaluate(() => {
        const parse = (c: string) => {
          const m = c.match(/rgba?\(([^)]+)\)/);
          if (!m) return null;
          const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
          return { r, g, b, a };
        };
        const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
          const f = (v: number) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const bgOf = (el: Element) => {
          for (let n: Element | null = el; n; n = n.parentElement) {
            const c = parse(getComputedStyle(n).backgroundColor);
            if (c && c.a > 0.99) return c;
          }
          return { r: 255, g: 255, b: 255, a: 1 };
        };
        const ratio = (el: Element) => {
          const fg = parse(getComputedStyle(el).color)!;
          const bg = bgOf(el);
          const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
          return (a + 0.05) / (b + 0.05);
        };
        const visible = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const pick = (sel: string) =>
          [...document.querySelectorAll(sel)].filter(visible).map((el) => ({ sel, text: el.textContent?.trim().slice(0, 30), ratio: ratio(el) }));
        return [
          ...pick("h1, h2, h3, .text-text"),
          ...pick(".text-muted"),
          ...pick('[data-testid="difficulty-badge"]'),
          ...pick(".text-accent"),
          ...pick(".text-warning, .text-danger, .text-success"),
        ];
      });
    const rows = await measure();
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.some((r) => r.sel === '[data-testid="difficulty-badge"]')).toBe(true);
    const low = rows.filter((r) => r.ratio < 4.5);
    expect(low, JSON.stringify(low)).toEqual([]);
    // The same on the Me tab (muted copy, theme control, links).
    await page.getByTestId("tab-me").or(page.getByRole("tab", { name: "Me" })).first().click();
    await expect(page.getByTestId("report-problem")).toBeVisible();
    const me = await measure();
    expect(me.filter((r) => r.ratio < 4.5), `${testInfo.project.name} me`).toEqual([]);
  });
});

test.describe("motion", () => {
  const durations = (page: Page) =>
    page.evaluate(() => {
      const d = (sel: string, prop: "animationDuration" | "transitionDuration") => {
        const el = document.querySelector(sel);
        return el ? Math.max(...getComputedStyle(el)[prop].split(",").map((x) => parseFloat(x))) : null;
      };
      return {
        detail: d('[data-testid="detail-panel"]', "animationDuration"),
        tab: d(".tab-fade", "animationDuration"),
        toast: d('[data-testid="toast"]', "animationDuration"),
        sheet: d('[data-testid="app-panel"]', "transitionDuration"),
      };
    });

  test.describe("normal motion @ci", () => {
    test("sheet, detail, tab fade and toast run 150 to 250 ms", async ({ page }, testInfo) => {
      await page.goto("/");
      await waitForList(page);
      await raiseSheet(page);
      await page.getByTestId("trail-card").first().getByRole("button").first().click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      // Read the durations while the elements exist.
      const d = await durations(page);
      expect(d.detail).toBeGreaterThanOrEqual(0.15);
      expect(d.detail).toBeLessThanOrEqual(0.25);
      expect(d.tab).toBeGreaterThanOrEqual(0.15);
      expect(d.tab).toBeLessThanOrEqual(0.25);
      if (isMobile(testInfo)) {
        // The owner's motion range (150 to 700 ms) applies to the sheet, which now glides for about 300 ms.
        expect(d.sheet).toBeGreaterThanOrEqual(0.15);
        expect(d.sheet).toBeLessThanOrEqual(0.7);
      }
      await page.getByTestId("share-trail").click();
      await expect(page.getByTestId("toast")).toBeVisible();
      const t = await durations(page);
      expect(t.toast).toBeGreaterThanOrEqual(0.15);
      expect(t.toast).toBeLessThanOrEqual(0.25);
      // Exit: the toast leaves on its own.
      await expect(page.getByTestId("toast")).toHaveCount(0, { timeout: 8000 });
    });
  });

  test.describe("reduced motion @ci", () => {
    test.use({ reducedMotion: "reduce" });
    test("sheet, detail, tab fade and toast have about zero duration", async ({ page }, testInfo) => {
      await page.goto("/");
      await waitForList(page);
      await raiseSheet(page);
      await page.getByTestId("trail-card").first().getByRole("button").first().click();
      await expect(page.getByTestId("detail-panel")).toBeVisible();
      await page.getByTestId("share-trail").click();
      await expect(page.getByTestId("toast")).toBeVisible();
      const d = await durations(page);
      expect(d.detail).not.toBeNull();
      expect(d.detail).toBeLessThanOrEqual(0.001);
      expect(d.tab).toBeLessThanOrEqual(0.001);
      expect(d.toast).toBeLessThanOrEqual(0.001);
      if (isMobile(testInfo)) expect(d.sheet).toBeLessThanOrEqual(0.001);
      // Modal and scrim too.
      await page.goto("/?tab=me");
      await page.getByTestId("report-problem").click();
      const dialog = page.getByRole("dialog", { name: "Report a problem" });
      await expect(dialog).toBeVisible();
      const modal = await dialog.evaluate((el) => [getComputedStyle(el).animationDuration, getComputedStyle(el.parentElement!).animationDuration]);
      for (const m of modal) expect(parseFloat(m)).toBeLessThanOrEqual(0.001);
    });
  });

  test.describe("modal @ci", () => {
    test("fades and scales in over 200 ms", async ({ page }) => {
      await page.goto("/?tab=me");
      await page.getByTestId("report-problem").click();
      const dialog = page.getByRole("dialog", { name: "Report a problem" });
      await expect(dialog).toBeVisible();
      const name = await dialog.evaluate((el) => ({ n: getComputedStyle(el).animationName, d: getComputedStyle(el).animationDuration }));
      expect(name.n).toBe("modal-in");
      expect(parseFloat(name.d)).toBeCloseTo(0.2, 2);
    });
  });
});

test.describe("first paint @ci", () => {
  // No JavaScript: this is the server-rendered HTML plus CSS, i.e. what paints before hydration.
  test.describe("before hydration", () => {
    test.use({ javaScriptEnabled: false });
    test("shows the nav that belongs to this viewport and not the other", async ({ page }, testInfo) => {
      await page.goto("/");
      const bottom = page.locator('nav.fixed[aria-label="Main"]'); // the mobile bottom nav
      const strip = page.locator("#app-tab-explore"); // the desktop tab strip
      await expect(page.getByRole("main")).toBeVisible();
      if (isMobile(testInfo)) {
        await expect(bottom).toBeVisible();
        await expect(strip).toBeHidden();
      } else {
        await expect(bottom).toBeHidden();
        await expect(strip).toBeVisible();
      }
      // Exactly one Main navigation in the accessibility tree either way.
      await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(1);
    });
  });

  test.describe("after hydration", () => {
    test("exactly one Main nav is in the DOM, and it is the right one", async ({ page }, testInfo) => {
      await page.goto("/");
      await expect(page.getByTestId("app-panel")).toBeVisible();
      await expect(page.locator('nav[aria-label="Main"]')).toHaveCount(1);
      await expect(page.locator('nav.fixed[aria-label="Main"]')).toHaveCount(isMobile(testInfo) ? 1 : 0);
      await expect(page.locator("#app-tab-explore")).toHaveCount(isMobile(testInfo) ? 0 : 1);
    });
  });
});
