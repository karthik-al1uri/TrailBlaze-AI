import { defineConfig } from "@playwright/test";

// Uses the system Google Chrome; never run `playwright install` (no browser downloads).
export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  // The crawl (200 trails, ~4 min) only runs through `npm run e2e:crawl`, which sets E2E_CRAWL.
  // The read-only production smoke test (e2e/prod-smoke.spec.ts, @prod-smoke) runs only from the
  // prod-smoke workflow, which sets E2E_PROD_SMOKE.
  grepInvert: process.env.E2E_CRAWL || process.env.E2E_PROD_SMOKE ? undefined : /@crawl|@prod-smoke/,
  // One retry on CI only, on top of the mocked/non-blocking fixes; retried passes show up as "flaky" in the report.
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    channel: "chrome",
    // The service worker (production builds) stays out of the way of route mocks; launch.spec.ts turns it on.
    serviceWorkers: "block",
    // Headless by default (no windows); HEADED=1 to watch a run.
    headless: !process.env.HEADED,
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "mobile",
      use: {
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
});
