import { test as base } from "@playwright/test";

export { expect } from "@playwright/test";
export type { Page } from "@playwright/test";

/**
 * Every spec imports `test` from here. An automatic fixture answers POST /api/client-errors with
 * 204 before anything else, so no spec can write error reports to the real backend. A spec that
 * wants to inspect the reports registers its own route later (captureClientErrors), which wins.
 */
export const test = base.extend<{ stubClientErrors: void }>({
  stubClientErrors: [
    async ({ page }, use) => {
      await page.route("**/api/client-errors", (route) => route.fulfill({ status: 204 }));
      await use();
    },
    { auto: true },
  ],
});
