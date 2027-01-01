import { test, expect } from "./fixtures";
import { MESA } from "./helpers";

// Stage 4.7: installable app (manifest, icons, offline page, service worker) and security headers.
// Needs a production build (`npm run build:e2e`, `next start`): next dev sends different headers and
// never registers the service worker.

interface Manifest {
  name: string;
  short_name: string;
  start_url: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
}

test.describe("installable app", () => {
  test("manifest has the required fields @ci", async ({ request }) => {
    const res = await request.get("/manifest.webmanifest");
    expect(res.status()).toBe(200);
    const m = (await res.json()) as Manifest;
    expect(m.name).toBe("TrailBlaze");
    expect(m.short_name).toBeTruthy();
    expect(m.start_url).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    const sizes = m.icons.map((i) => `${i.sizes}:${i.purpose ?? "any"}`);
    expect(sizes).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
  });

  test("icons and favicon return 200 @ci", async ({ request }) => {
    const m = (await (await request.get("/manifest.webmanifest")).json()) as Manifest;
    for (const src of [...m.icons.map((i) => i.src), "/apple-touch-icon.png", "/favicon.ico"]) {
      const res = await request.get(src);
      expect(res.status(), src).toBe(200);
      expect(res.headers()["content-type"], src).toMatch(/image\//);
    }
  });

  test("the page links the manifest, touch icon and theme colours @ci", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", /apple-touch-icon\.png/);
    await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);
  });

  test("the offline page is honest and has a retry @ci", async ({ page }) => {
    await page.goto("/offline.html");
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("About hides Give feedback when FEEDBACK_FORM_URL is not set @ci", async ({ page }) => {
    await page.goto("/?tab=me");
    await expect(page.getByTestId("about-install")).toBeVisible();
    await expect(page.getByRole("link", { name: "Give feedback" })).toHaveCount(0);
  });

  test("About explains how to install on a phone @ci", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("tab-me").click();
    const how = page.getByTestId("about-install");
    await expect(how).toContainText("Add to Home Screen");
    await expect(page.getByText("Install app")).toBeVisible();
  });

  test.describe("service worker", () => {
    test.use({ serviceWorkers: "allow" });

    test("serves the offline page when a navigation fails, and never caches the API", async ({ page, context }) => {
      await page.goto("/privacy");
      await page.evaluate(() => navigator.serviceWorker.ready);
      // Let the worker take control of this page, then load the app once so some requests are cached.
      await page.reload();
      await page.goto("/");
      await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });

      const cached = await page.evaluate(async () => {
        const out: string[] = [];
        for (const name of await caches.keys()) {
          out.push(...(await (await caches.open(name)).keys()).map((r) => new URL(r.url).pathname));
        }
        return { names: await caches.keys(), paths: out };
      });
      expect(cached.names).toEqual(["tb-shell-v1"]);
      expect(cached.paths).toContain("/offline.html");
      expect(cached.paths.some((p) => p.startsWith("/api/") || p.startsWith("/admin"))).toBe(false);
      expect(cached.paths.every((p) => p === "/offline.html" || /^\/(_next\/static\/|icon-|apple-|favicon)/.test(p))).toBe(true);

      await context.setOffline(true);
      await page.goto("/privacy").catch(() => undefined);
      await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
      await context.setOffline(false);
    });
  });
});

test.describe("security headers", () => {
  test("every route sends the headers, CSP is report-only @ci", async ({ request }) => {
    for (const path of ["/", "/privacy", "/admin", "/manifest.webmanifest"]) {
      const h = (await request.get(path)).headers();
      expect(h["x-content-type-options"], path).toBe("nosniff");
      expect(h["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
      expect(h["x-frame-options"], path).toBe("DENY");
      expect(h["permissions-policy"], path).toBe("geolocation=(self), camera=(), microphone=(self)");
      expect(h["content-security-policy"], path).toBeUndefined();
      const csp = h["content-security-policy-report-only"];
      expect(csp, path).toContain("default-src 'self'");
      expect(csp, path).toContain("frame-ancestors 'none'");
      expect(csp, path).toContain("https://apis.google.com");
      expect(csp, path).toContain("https://identitytoolkit.googleapis.com");
    }
  });

  for (const [label, url] of [
    ["home", "/"],
    ["a trail page", `/?trail=${encodeURIComponent(MESA)}`],
    ["privacy", "/privacy"],
  ] as const) {
    test(`no CSP report-only violations on ${label}, signed out @ci`, async ({ page }) => {
      const violations: string[] = [];
      page.on("console", (m) => {
        const t = m.text();
        if (/content security policy|\[report only\]/i.test(t)) violations.push(t);
      });
      await page.goto(url);
      if (url === "/") await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
      else if (url.startsWith("/?trail")) await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 30_000 });
      else await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForTimeout(1500); // late requests: tiles, fonts, workers
      expect(violations).toEqual([]);
    });
  }
});

test.describe("firebase auth proxy", () => {
  // The installed app signs in with authDomain = its own host, so /__/auth/* must reach firebaseapp.com.
  test("/__/auth/handler is proxied from firebaseapp.com @ci", async ({ request }) => {
    const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "trailblaze-ai-518501-6a297";
    let direct;
    try {
      direct = await request.get(`https://${projectId}.firebaseapp.com/__/auth/handler`, { timeout: 15_000 });
    } catch {
      test.skip(true, "offline: firebaseapp.com is unreachable");
      return;
    }
    const res = await request.get("/__/auth/handler");
    expect(res.status()).toBe(direct.status());
    expect(res.status()).toBeLessThan(500);
    expect(res.headers()["content-type"] ?? "").toMatch(/text\/html/);
    expect(await res.text()).toMatch(/firebase|auth/i);
  });

  test("CSP frame-src and connect-src already allow the app's own origin @ci", async ({ request }) => {
    const csp = (await request.get("/")).headers()["content-security-policy-report-only"];
    expect(csp).toMatch(/frame-src 'self'/);
    expect(csp).toMatch(/connect-src 'self'/);
  });
});
