import { test, expect } from "./fixtures";
import { expectNoSeriousA11y } from "./helpers";
import { E2E_ADMIN, mockAll, signInAs } from "./mocks";

// Admin Health section (Stage 4.8): counts per hour and the FIRE DRILL test-error button.
// GET /api/admin/health and POST /api/client-errors are answered here; nothing reaches a backend.

const hours = Array.from({ length: 24 }, (_, i) => ({
  hour: `2026-12-30T${String(i).padStart(2, "0")}:00:00Z`,
  client_errors: i === 23 ? 2 : 0,
  user_reports: 0,
  ai_calls: i === 22 ? 5 : 0,
  thumbs_up: 0,
  thumbs_down: 0,
  http_5xx: i === 21 ? 4 : 0,
  ai_failures: i === 21 ? 1 : 0,
}));

test("admin Health: counts, not-recorded notes and the test error button @ci", async ({ page }) => {
  await mockAll(page);
  await signInAs(page, { is_admin: true }, E2E_ADMIN);
  await page.route("**/api/admin/health", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        generated_at: "2026-12-30T23:30:00Z",
        hours,
        totals: { client_errors: 2, user_reports: 0, ai_calls: 5, thumbs_up: 0, thumbs_down: 0, http_5xx: 4, ai_failures: 1 },
        thumbs_down_rate: null,
        assistant_unavailable: "not recorded",
        quota_hits: "not recorded",
        ai_latency_ms: { p50: "not recorded", p95: "not recorded" },
        build: { backend_build_id: "abc1234", backend_version: "0.1.0", last_client_error_build: null },
      }),
    }),
  );
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/client-errors", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto("/admin");
  await page.getByTestId("admin-tab-health").click();
  await expect(page.getByTestId("health-errors")).toContainText("2");
  await expect(page.getByTestId("health-5xx")).toContainText("4");
  await expect(page.getByTestId("health-ai-failures")).toContainText("1");
  await expect(page.getByTestId("health-build")).toContainText("abc1234");
  await expect(page.getByText("Assistant unavailable").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Counts per hour" })).toBeVisible();
  await expectNoSeriousA11y(page, undefined, true);

  await page.getByTestId("health-test-error").click();
  await expect(page.getByTestId("health-test-sent")).toBeVisible();
  await expect.poll(() => sent.length).toBe(1);
  expect(String(sent[0].message)).toContain("FIRE DRILL");
  expect(sent[0].build_id).toBeTruthy();
  expect(Array.isArray(sent[0].breadcrumbs)).toBe(true);
  expect(String(sent[0].browser)).toMatch(/^Chrome \d+$/);
});
