import { test, expect, type Page } from "./fixtures";
import { MESA, detailTab, expectNoSeriousA11y, isMobile, openTrail } from "./helpers";
import { captureFeedback, mockAll } from "./mocks";

// "Report a problem" and the version badge. POST /api/feedback is always answered by the test (see
// fixtures.ts and captureFeedback): nothing here reaches the backend or the database.

const MESSAGE = "The map would not zoom when I tapped a cluster.";

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

async function openFromMe(page: Page) {
  await page.goto("/?tab=me");
  await page.getByTestId("report-problem").click();
  await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
}

test.describe("report a problem @ci", () => {
  test("the version badge reads v<version> · <sha>: in the desktop panel footer, in Me on mobile", async ({ page }, testInfo) => {
    await page.goto(isMobile(testInfo) ? "/?tab=me" : "/");
    const badge = page.getByTestId("app-version");
    await expect(badge).toHaveCount(1);
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(/^v\d+\.\d+\.\d+( · [0-9a-f]{7})?$/);
    expect(await badge.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(12);
    if (!isMobile(testInfo)) {
      // A slim footer row: it never pushes the list off the panel.
      expect((await badge.boundingBox())?.height).toBeLessThan(24);
      await page.getByTestId("tab-me").click();
      await expect(page.getByTestId("app-version")).toHaveCount(1);
    }
  });

  test("Me: the form validates, shows the counter and the privacy note, and sends exactly the allowed fields", async ({ page }) => {
    const reports = await captureFeedback(page);
    await openFromMe(page);
    const dialog = page.getByRole("dialog", { name: "Report a problem" });
    const send = page.getByTestId("report-send");
    const box = dialog.getByLabel("What went wrong?");
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute("maxlength", "1000");
    await expect(page.getByTestId("report-count")).toHaveText("0 / 1000");
    await expect(dialog).toContainText(
      "Please don't include personal information. We store the page, trail, screen size and app version with your message — nothing else.",
    );
    await expect(send).toBeDisabled(); // required
    await box.fill("   ");
    await expect(send).toBeDisabled(); // whitespace only
    await box.fill(`  ${MESSAGE}  `);
    await expect(page.getByTestId("report-count")).toHaveText(`${MESSAGE.length + 4} / 1000`);
    await expectNoSeriousA11y(page);

    await send.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText("Thanks, report sent")).toBeVisible();

    expect(reports).toHaveLength(1);
    const body = reports[0];
    expect(Object.keys(body).sort()).toEqual(["app_version", "message", "page", "viewport"]);
    expect(body.message).toBe(MESSAGE.trim());
    expect(body.page).toBe("/?tab=me");
    const viewport = page.viewportSize() as { width: number; height: number };
    expect(body.viewport).toBe(`${viewport.width}x${viewport.height}`);
    expect(body.app_version).toMatch(/^\d+\.\d+\.\d+(\+[0-9a-f]{7})?$/);
    // The toast belongs to the page, not the closed modal, and the focus is back on the trigger.
    await expect(page.getByTestId("report-problem")).toBeFocused();
  });

  test("a trail's header opens the same form with the trail id and only the trail/tab query", async ({ page }) => {
    const reports = await captureFeedback(page);
    await openTrail(page);
    await detailTab(page, "route").click();
    await page.getByTestId("detail-report-problem").click();
    const dialog = page.getByRole("dialog", { name: "Report a problem" });
    await dialog.getByLabel("What went wrong?").fill(MESSAGE);
    await page.getByTestId("report-send").click();
    await expect(page.getByText("Thanks, report sent")).toBeVisible();
    expect(reports).toHaveLength(1);
    expect(Object.keys(reports[0]).sort()).toEqual(["app_version", "message", "page", "trail_id", "viewport"]);
    expect(reports[0].trail_id).toBe(MESA);
    expect(new URL(reports[0].page as string, "http://x").searchParams.get("trail")).toBe(MESA);
    expect((reports[0].page as string).startsWith("/?")).toBe(true);
  });

  test("the detail header keeps 44px targets and its actions on one row", async ({ page }) => {
    await openTrail(page);
    const header = page.getByTestId("trail-detail").locator("header");
    for (const id of ["detail-back", "save-trail", "share-trail", "compare-trail", "detail-report-problem"]) {
      const box = await header.getByTestId(id).boundingBox();
      expect(box?.width, id).toBeGreaterThanOrEqual(44);
      expect(box?.height, id).toBeGreaterThanOrEqual(44);
    }
    const tops = await Promise.all(
      ["save-trail", "share-trail", "compare-trail", "detail-report-problem"].map(async (id) => (await header.getByTestId(id).boundingBox())?.y),
    );
    expect(new Set(tops).size).toBe(1);
    await expectNoSeriousA11y(page);
  });

  test("a rate limit shows the server's message inline and keeps the text", async ({ page }) => {
    const reports = await captureFeedback(page, {
      status: 429,
      headers: { "Retry-After": "60" },
      body: { detail: "Too many reports. Please try again later.", limit: "5/minute" },
    });
    await openFromMe(page);
    await page.getByLabel("What went wrong?").fill(MESSAGE);
    await page.getByTestId("report-send").click();
    await expect(page.getByTestId("report-error")).toHaveText("Too many reports. Please try again later.");
    await expect(page.getByLabel("What went wrong?")).toHaveValue(MESSAGE);
    await expect(page.getByTestId("report-send")).toBeEnabled();
    await expect(page.getByText("Thanks, report sent")).toHaveCount(0);
    expect(reports).toHaveLength(1);
  });

  test("a server error shows plain words inline and keeps the text", async ({ page }) => {
    await captureFeedback(page, { status: 500, body: { detail: "boom" } });
    await openFromMe(page);
    await page.getByLabel("What went wrong?").fill(MESSAGE);
    await page.getByTestId("report-send").click();
    await expect(page.getByTestId("report-error")).toHaveText("Something went wrong on our end. Please try again.");
    await expect(page.getByLabel("What went wrong?")).toHaveValue(MESSAGE);
    await expect(page.getByText("Thanks, report sent")).toHaveCount(0);
  });

  test("offline: an inline error with the text kept, Send disabled with a reason, enabled again once a request works", async ({ page }) => {
    let up = false;
    await page.route("**/api/feedback", (route) =>
      up ? route.fulfill({ status: 201, contentType: "application/json", body: '{"ok":true}' }) : route.abort("connectionrefused"),
    );
    // The form re-checks the connection through a cheap read while it is offline.
    let down = false;
    await page.route("**/api/conditions/recent**", (route) => (down && !up ? route.abort("connectionrefused") : route.fallback()));
    await openFromMe(page);
    down = true;
    const box = page.getByLabel("What went wrong?");
    await box.fill(MESSAGE);
    await page.getByTestId("report-send").click();
    await expect(page.getByTestId("report-error")).toContainText("Can't reach TrailBlaze");
    await expect(box).toHaveValue(MESSAGE);
    await expect(page.getByTestId("report-send")).toBeDisabled();
    await expect(page.getByTestId("form-offline")).toBeVisible();
    await expectNoSeriousA11y(page);

    // Any request that works clears the offline state; the form makes one by itself within a few seconds.
    up = true;
    await expect(page.getByTestId("report-send")).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByTestId("form-offline")).toHaveCount(0);
    await page.getByTestId("report-send").click();
    await expect(page.getByText("Thanks, report sent")).toBeVisible();
  });

  test("while sending the button shows it is busy; Escape closes the dialog and returns focus", async ({ page }) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/feedback", async (route) => {
      await gate;
      await route.fulfill({ status: 201, contentType: "application/json", body: '{"ok":true}' });
    });
    await openFromMe(page);
    await page.getByLabel("What went wrong?").fill(MESSAGE);
    await page.getByTestId("report-send").click();
    await expect(page.getByTestId("report-send")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByTestId("report-send")).toBeDisabled();
    release();
    await expect(page.getByText("Thanks, report sent")).toBeVisible();

    await page.getByTestId("report-problem").click();
    await expect(page.getByRole("dialog", { name: "Report a problem" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("report-problem")).toBeFocused();
  });

  test("Cancel closes without sending", async ({ page }) => {
    const reports = await captureFeedback(page);
    await openFromMe(page);
    await page.getByLabel("What went wrong?").fill(MESSAGE);
    await page.getByTestId("report-cancel").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(reports).toHaveLength(0);
    // Opening it again starts empty.
    await page.getByTestId("report-problem").click();
    await expect(page.getByLabel("What went wrong?")).toHaveValue("");
  });
});
