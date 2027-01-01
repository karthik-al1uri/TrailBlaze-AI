import { test, expect, type Page } from "./fixtures";
import { MESA, expectNoSeriousA11y, isMobile, openTrail, detailTab } from "./helpers";
import { E2E_ADMIN, E2E_USER, meBody, mockAll, signInAs, signedOut } from "./mocks";

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test.beforeEach(async ({ page }) => {
  await mockAll(page);
});

async function dark(page: Page) {
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(500); // let the color transitions end before axe reads colors
}

test.describe("Ask AI gating @ci", () => {
  test("signed out: sign-in card instead of the input, then sign in", async ({ page }) => {
    await signedOut(page);
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).__TB_E2E_AUTH_NEXT__ = {
        uid: "u-hiker",
        name: "Test Hiker",
        email: "hiker@example.com",
        token: "token-hiker",
      };
    });
    await page.goto("/?tab=ask");
    await expect(page.getByTestId("ai-signin")).toBeVisible();
    await expect(page.getByTestId("chat-input")).toHaveCount(0);
    await expectNoSeriousA11y(page);
    await page.getByTestId("ai-signin-button").click();
    const dialog = page.getByRole("dialog", { name: "Sign in" });
    await expect(dialog.getByTestId("pilot-consent")).toContainText("take part in the TrailBlaze pilot");
    await expect(dialog.getByRole("link", { name: "Privacy notice" })).toHaveAttribute("href", "/privacy");
    await dialog.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page.getByTestId("chat-input")).toBeVisible();
    await expect(page.getByTestId("ai-quota")).toHaveText("26 of 30 questions left today");
  });

  test("sign-in popup closed shows a friendly message", async ({ page }) => {
    await signedOut(page);
    await page.goto("/?tab=me");
    await page.getByTestId("me-signin").click();
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page.getByTestId("signin-error")).toContainText("closed");
  });

  test("signed in, not enabled: invite-only card, request access, pending", async ({ page }) => {
    const me = await signInAs(page, { ai_enabled: false, ai_access: "none" });
    await page.goto("/?tab=ask");
    const card = page.getByTestId("ai-invite-only");
    await expect(card).toContainText("Ask AI is invite-only during the pilot");
    await expect(page.getByTestId("chat-input")).toHaveCount(0);
    await expectNoSeriousA11y(page);
    await card.getByLabel(/Why would you like access/).fill("I hike every weekend");
    await page.getByTestId("request-access").click();
    await expect(page.getByTestId("access-pending")).toContainText("Request sent");
    expect(me.accessRequests).toEqual([{ note: "I hike every weekend" }]);
  });

  test("access request already pending and denied states", async ({ page }) => {
    await signInAs(page, { ai_enabled: false, ai_access: "pending" });
    await page.goto("/?tab=ask");
    await expect(page.getByTestId("access-pending")).toBeVisible();
    await expect(page.getByTestId("request-access")).toHaveCount(0);

    await page.unroute("**/api/me");
    await signInAs(page, { ai_enabled: false, ai_access: "denied" });
    await page.reload();
    await expect(page.getByTestId("access-denied")).toBeVisible();
    await expect(page.getByTestId("request-access")).toBeVisible();
  });

  test("a 403 ai_not_enabled from chat switches to the invite-only card", async ({ page }) => {
    await signInAs(page);
    await page.route("**/api/chat", (route) =>
      route.fulfill(json({ detail: "Ask AI is invite-only during the pilot.", reason: "ai_not_enabled" }, 403)),
    );
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("Hello?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("ai-invite-only")).toBeVisible();
  });

  test("signed in and enabled: the token is sent with the question", async ({ page }) => {
    let auth = "";
    await page.route("**/api/chat", (route) => {
      auth = route.request().headers()["authorization"] ?? "";
      return route.fulfill(json({ answer: "A mocked answer.", session_id: "s1", message_id: "a".repeat(24), trails_referenced: [] }));
    });
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("An easy hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByText("A mocked answer.")).toBeVisible();
    expect(auth).toBe(`Bearer ${E2E_USER.token}`);
    await expect(page.getByTestId("ai-quota")).toHaveText("25 of 30 questions left today");
  });

  test("itinerary builder is gated too", async ({ page }) => {
    await signedOut(page);
    await page.goto("/?tab=ask");
    await page.getByTestId("plan-trip").click();
    await expect(page.getByRole("dialog", { name: "Plan a trip" }).getByTestId("ai-signin")).toBeVisible();
  });
});

test.describe("thumbs on answers @ci", () => {
  async function ask(page: Page) {
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("An easy hike?");
    await page.getByTestId("chat-send").click();
    await expect(page.getByText("A mocked answer.")).toBeVisible();
  }

  test("thumbs up posts the rating", async ({ page }) => {
    const bodies: Record<string, unknown>[] = [];
    await page.route("**/api/chat/feedback", (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill(json({ rating: "up", reason: null }));
    });
    await ask(page);
    const up = page.getByRole("button", { name: "Good answer" });
    await up.click();
    await expect(up).toHaveAttribute("aria-pressed", "true");
    expect(bodies).toEqual([{ message_id: "msg-1", session_id: "mock", rating: "up" }]);
  });

  test("thumbs down asks for a reason, then posts it; errors are honest", async ({ page }) => {
    const bodies: Record<string, unknown>[] = [];
    let fail = true;
    await page.route("**/api/chat/feedback", (route) => {
      if (fail) return route.fulfill(json({ detail: "x" }, 500));
      bodies.push(route.request().postDataJSON());
      return route.fulfill(json({ rating: "down", reason: "wrong_facts" }));
    });
    await ask(page);
    await page.getByRole("button", { name: "Bad answer" }).click();
    await expect(page.getByTestId("feedback-send")).toBeDisabled();
    await page.getByRole("button", { name: "Wrong facts" }).click();
    await page.getByLabel("Anything to add? (optional)").fill("Distance is off");
    await expectNoSeriousA11y(page);
    await page.getByTestId("feedback-send").click();
    await expect(page.getByTestId("feedback-error")).toBeVisible();
    fail = false;
    await page.getByTestId("feedback-send").click();
    await expect(page.getByRole("button", { name: "Bad answer" })).toHaveAttribute("aria-pressed", "true");
    expect(bodies).toEqual([
      { message_id: "msg-1", session_id: "mock", rating: "down", reason: "wrong_facts", comment: "Distance is off" },
    ]);
  });
});

const REVIEW = {
  id: "r1",
  rating: 4,
  title: "Great loop",
  body: "Lovely views.",
  hike_date: "2026-11-01",
  difficulty_felt: "As expected",
  condition_tags: ["dry", "wet_crossings"],
  accuracy: { length: "accurate", difficulty: "not_sure" },
  created_at: "2026-11-02T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
  mine: false,
};
const SUMMARY = {
  average_rating: 4,
  total_reviews: 1,
  rating_breakdown: { 4: 1 },
  difficulty_breakdown: { easier: 0, as_expected: 1, harder: 0 },
  accuracy: {
    length: { accurate: 3, inaccurate: 1, not_sure: 0 },
    difficulty: { accurate: 0, inaccurate: 0, not_sure: 1 },
    conditions: { accurate: 0, inaccurate: 0, not_sure: 0 },
  },
};

async function mockReviews(page: Page, initial: unknown[]) {
  const state = { list: initial as Record<string, unknown>[], posts: [] as Record<string, unknown>[], puts: [] as Record<string, unknown>[], deletes: 0, reports: [] as Record<string, unknown>[], conflict: false };
  await page.route("**/api/reviews/**", (route) => {
    const req = route.request();
    const url = req.url();
    if (url.endsWith("/summary")) return route.fulfill(json(SUMMARY));
    if (url.endsWith("/report")) {
      state.reports.push(req.postDataJSON());
      return route.fulfill(json({ reported: true }));
    }
    if (req.method() === "PUT") {
      state.puts.push(req.postDataJSON());
      return route.fulfill(json({ ...state.list[0], ...req.postDataJSON() }));
    }
    if (req.method() === "DELETE") {
      state.deletes += 1;
      state.list = [];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill(json(state.list));
  });
  await page.route("**/api/reviews", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (state.conflict) {
      state.list = [{ ...REVIEW, id: "mine1", mine: true }];
      return route.fulfill(json({ detail: "You already reviewed this trail.", reason: "review_exists" }, 409));
    }
    const body = route.request().postDataJSON();
    state.posts.push(body);
    state.list = [{ ...REVIEW, ...body, id: "mine1", mine: true }];
    return route.fulfill(json(state.list[0], 201));
  });
  return state;
}

test.describe("reviews @ci", () => {
  test("signed out: browse reviews, Write opens sign-in", async ({ page }) => {
    await signedOut(page);
    await mockReviews(page, [REVIEW]);
    await openTrail(page, MESA);
    await detailTab(page, "reviews").click();
    const list = page.getByTestId("review-list");
    await expect(list.getByText("Verified hiker")).toBeVisible();
    await expect(list.getByText("Wet crossings")).toBeVisible();
    await expect(list.getByText("Length: accurate")).toBeVisible();
    await expect(page.getByTestId("accuracy-summary")).toContainText("Length: 3 accurate, 1 inaccurate, 0 not sure");
    await page.getByTestId("write-review").first().click();
    await expect(page.getByRole("dialog", { name: "Sign in" })).toBeVisible();
  });

  test("empty state", async ({ page }) => {
    await mockReviews(page, []);
    await openTrail(page, MESA);
    await detailTab(page, "reviews").click();
    await expect(page.getByText("No reviews yet")).toBeVisible();
    await expect(page.getByText("Be the first to share how it went.")).toBeVisible();
  });

  test("write, edit and delete your review", async ({ page }) => {
    const st = await mockReviews(page, []);
    await openTrail(page, MESA);
    await detailTab(page, "reviews").click();
    await page.getByTestId("write-review").first().click();
    const form = page.getByTestId("review-form");
    await form.getByRole("button", { name: "5 stars" }).click();
    await form.getByRole("button", { name: "Muddy" }).click();
    await form.getByRole("radio", { name: "Accurate" }).first().check();
    await form.getByLabel("Your review (optional)").fill("Muddy but fun.");
    await expect(form.getByLabel("Hike date")).toHaveAttribute("max", /^\d{4}-\d{2}-\d{2}$/);
    await expectNoSeriousA11y(page);
    await dark(page);
    await expectNoSeriousA11y(page);
    await page.getByTestId("review-submit").click();
    await expect(page.getByTestId("review-item")).toContainText("Verified hiker (you)");
    expect(st.posts[0]).toMatchObject({
      trail_id: MESA,
      rating: 5,
      condition_tags: ["muddy"],
      accuracy: { length: "accurate" },
      body: "Muddy but fun.",
    });
    // Edit replaces Write
    await expect(page.getByTestId("write-review")).toHaveCount(0);
    await page.getByTestId("review-edit").click();
    await page.getByRole("form", { name: "Edit your review" }).getByLabel("Title (optional)").fill("Updated");
    await page.getByTestId("review-submit").click();
    await expect.poll(() => st.puts.length).toBe(1);
    expect(st.puts[0]).toMatchObject({ title: "Updated" });
    // Delete
    await page.getByTestId("review-delete").click();
    await page.getByTestId("review-delete-confirm").click();
    await expect.poll(() => st.deletes).toBe(1);
    await expect(page.getByText("Be the first to share how it went.")).toBeVisible();
  });

  test("409 review_exists switches to edit", async ({ page }) => {
    const st = await mockReviews(page, []);
    st.conflict = true;
    await openTrail(page, MESA);
    await detailTab(page, "reviews").click();
    await page.getByTestId("write-review").first().click();
    await page.getByTestId("review-form").getByRole("button", { name: "3 stars" }).click();
    await page.getByTestId("review-submit").click();
    await expect(page.getByRole("form", { name: "Edit your review" })).toBeVisible();
  });

  test("report someone else's review", async ({ page }) => {
    const st = await mockReviews(page, [REVIEW]);
    await openTrail(page, MESA);
    await detailTab(page, "reviews").click();
    await page.getByTestId("review-report").click();
    const dlg = page.getByRole("dialog", { name: "Report this review" });
    await dlg.getByLabel("Reason (optional)").fill("Spam");
    await dlg.getByTestId("report-send").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(st.reports).toEqual([{ reason: "Spam" }]);
  });
});

test.describe("Me account @ci", () => {
  test("account card, sign out", async ({ page }) => {
    await page.goto("/?tab=me");
    await expect(page.getByTestId("account-name")).toHaveText(E2E_USER.name);
    await expect(page.getByTestId("account-email")).toHaveText(E2E_USER.email);
    await expect(page.getByTestId("account-initial")).toHaveText("T");
    await expect(page.getByTestId("admin-link")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Privacy notice" })).toBeVisible();
    await expectNoSeriousA11y(page);
    await dark(page);
    await expectNoSeriousA11y(page);
    await page.getByTestId("signout").click();
    await expect(page.getByTestId("me-signin")).toBeVisible();
  });

  test("admin sees the Admin link", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    await page.goto("/?tab=me");
    await expect(page.getByTestId("admin-link")).toBeVisible();
  });

  test("delete account asks first, then deletes and signs out", async ({ page }) => {
    const me = await signInAs(page);
    await page.goto("/?tab=me");
    await page.getByTestId("delete-account").click();
    const dlg = page.getByRole("dialog", { name: "Delete my account?" });
    await expect(dlg).toContainText("reviews you wrote");
    await expectNoSeriousA11y(page);
    await dlg.getByRole("button", { name: "Cancel" }).click();
    expect(me.deleted()).toBe(0);
    await page.getByTestId("delete-account").click();
    await page.getByTestId("delete-account-confirm").click();
    await expect(page.getByTestId("me-signin")).toBeVisible();
    await expect(page.getByTestId("toast")).toContainText("deleted");
    expect(me.deleted()).toBe(1);
  });
});

test.describe("/privacy @ci", () => {
  test("renders and is accessible in light and dark", async ({ page }) => {
    await page.goto("/privacy");
    await expect(page.getByRole("heading", { level: 1, name: "Privacy notice" })).toBeVisible();
    await expect(page.getByText("Last updated December 2026")).toBeVisible();
    for (const t of ["OpenAI", "MongoDB Atlas", "Delete my account", "Report a problem"]) {
      await expect(page.getByText(t).first()).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Back to TrailBlaze" }).first()).toHaveAttribute("href", "/");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expectNoSeriousA11y(page);
    await dark(page);
    await expectNoSeriousA11y(page);
  });
});

const OVERVIEW = {
  users_total: 12,
  users_ai_enabled: 5,
  active_users_7d: 4,
  ai_by_day: [
    { day: "2026-12-21", calls: 3, input_tokens: 100, output_tokens: 50, cost_usd: 0.002 },
    { day: "2026-12-22", calls: 9, input_tokens: 300, output_tokens: 150, cost_usd: 0.006 },
  ],
  ai_cost_total_usd: 0.31,
  thumbs: { up: 6, down: 2, up_rate: 0.75 },
  reviews_total: 7,
  reviews_reported: 1,
  client_errors_7d: 2,
  feedback_new: 3,
  access_requests_pending: 2,
};
const USERS = [
  { uid: "u1", name: "Ann Hiker", email: "ann@example.com", created_at: "2026-12-01T00:00:00Z", last_seen_at: "2026-12-22T08:00:00Z", ai_enabled: false, is_admin: false, ai_calls_today: 0, ai_calls_total: 0, reviews_count: 1 },
];

interface AdminMock {
  patches: Record<string, unknown>[];
  hides: Record<string, unknown>[];
  decisions: Record<string, unknown>[];
  failPatch: boolean;
  exports: number;
}

async function mockAdmin(page: Page): Promise<AdminMock> {
  const st: AdminMock = { patches: [], hides: [], decisions: [], failPatch: false, exports: 0 };
  await page.route("**/api/admin/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace("/api/admin/", "");
    if (p === "overview") return route.fulfill(json(OVERVIEW));
    if (p === "users") return route.fulfill(json(USERS));
    if (p.startsWith("users/")) {
      st.patches.push(req.postDataJSON());
      return st.failPatch ? route.fulfill(json({ detail: "x" }, 500)) : route.fulfill(json({ ...USERS[0], ai_enabled: true }));
    }
    if (p === "questions")
      return route.fulfill(json({ top: [{ question: "best easy hike", count: 4 }], recent: [{ question: "recent one", model: "gemma-4-31b-it", fallback_reason: null, created_at: "2026-12-20T00:00:00Z" }], thumbs_down: [{ question: "q", answer_snippet: "snippet", reason: "wrong_facts", comment: "c", created_at: "2026-12-20T00:00:00Z" }] }));
    if (p === "reviews")
      return route.fulfill(json({ accuracy: SUMMARY.accuracy, reviews: [{ id: "r9", trail_id: MESA, trail_name: "Mesa Trail", rating: 2, body: "Bad", condition_tags: ["muddy"], report_count: 2, hidden: false, created_at: "2026-12-10T00:00:00Z" }] }));
    if (p.startsWith("reviews/")) {
      st.hides.push(req.postDataJSON());
      return route.fulfill(json({ id: "r9", hidden: true }));
    }
    if (p === "client-errors") return route.fulfill(json([{ kind: "js_error", message: "boom", page: "/", app_version: "0.1.0", created_at: "2026-12-20T00:00:00Z" }]));
    if (p === "feedback") return route.fulfill(json([{ message: "Map is slow", page: "/", app_version: "0.1.0", created_at: "2026-12-20T00:00:00Z", status: "new" }]));
    if (p === "top-trails") return route.fulfill(json([{ trail_id: MESA, name: "Mesa Trail", views: 11 }]));
    if (p === "access-requests" && req.method() === "GET")
      return route.fulfill(json([{ uid: "u1", name: "Ann Hiker", email: "ann@example.com", note: "Please", status: "pending", created_at: "2026-12-21T00:00:00Z", decided_at: null }]));
    if (p.startsWith("access-requests/")) {
      const body = req.postDataJSON();
      st.decisions.push(body);
      return route.fulfill(json({ uid: "u1", status: body.decision === "approve" ? "approved" : "denied", ai_enabled: body.decision === "approve" }));
    }
    if (p === "export") {
      st.exports += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: { "Content-Disposition": 'attachment; filename="trailblaze-backup-2026-12-23.json"' },
        body: JSON.stringify({ exported_at: "x", counts: {} }),
      });
    }
    return route.fulfill(json({ detail: "nope" }, 404));
  });
  return st;
}

test.describe("/admin @ci", () => {
  test("signed out shows a sign-in prompt", async ({ page }) => {
    await signedOut(page);
    await page.goto("/admin");
    await expect(page.getByTestId("admin-signin")).toBeVisible();
    await expectNoSeriousA11y(page, undefined, true);
  });

  test("non-admin sees the admin-only message", async ({ page }) => {
    await signInAs(page, { is_admin: false });
    await page.goto("/admin");
    await expect(page.getByText("This page is for the TrailBlaze admin.")).toBeVisible();
    await expectNoSeriousA11y(page, undefined, true);
  });

  test("a 403 from the server also shows the admin-only message", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    await page.route("**/api/admin/**", (route) => route.fulfill(json({ detail: "x", reason: "admin_only" }, 403)));
    await page.goto("/admin");
    await expect(page.getByText("This page is for the TrailBlaze admin.")).toBeVisible();
  });

  test("overview, users toggle (with rollback), questions, reviews, lists, no sideways page scroll", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    const st = await mockAdmin(page);
    await page.goto("/admin");
    await expect(page.getByTestId("kpi-users")).toContainText("12");
    await expect(page.getByTestId("kpi-requests")).toContainText("2");
    await expect(page.getByRole("list", { name: "AI calls per day" })).toContainText("Dec 22");
    await expectNoSeriousA11y(page, undefined, true);
    await dark(page);
    await expectNoSeriousA11y(page, undefined, true);

    await page.getByTestId("admin-tab-users").click();
    const sw = page.getByRole("switch", { name: "AI access for Ann Hiker" });
    await expect(sw).toHaveAttribute("aria-checked", "false");
    st.failPatch = true;
    await sw.click();
    await expect(page.getByTestId("users-error")).toBeVisible();
    await expect(sw).toHaveAttribute("aria-checked", "false");
    st.failPatch = false;
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", "true");
    expect(st.patches.at(-1)).toEqual({ ai_enabled: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expectNoSeriousA11y(page);

    await page.getByTestId("admin-tab-questions").click();
    await expect(page.getByText("best easy hike")).toBeVisible();
    await expect(page.getByText("Wrong facts")).toBeVisible();
    await expect(page.getByTestId("answer-model")).toHaveText("gemma-4-31b-it");

    await page.getByTestId("admin-tab-reviews").click();
    await page.getByTestId("review-hide").click();
    await expect(page.getByTestId("review-unhide")).toBeVisible();
    expect(st.hides).toEqual([{ hidden: true }]);
    await page.getByRole("button", { name: "Hidden" }).click();

    await page.getByTestId("admin-tab-errors").click();
    await expect(page.getByText("boom")).toBeVisible();
    await page.getByTestId("admin-tab-feedback").click();
    await expect(page.getByText("Map is slow")).toBeVisible();
    await page.getByTestId("admin-tab-trails").click();
    await expect(page.getByText("Mesa Trail")).toBeVisible();
  });

  test("access requests: approve and deny", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    const st = await mockAdmin(page);
    await page.goto("/admin");
    await page.getByTestId("admin-tab-requests").click();
    await expect(page.getByTestId("access-request")).toContainText("Please");
    await expectNoSeriousA11y(page);
    await page.getByTestId("request-approve").click();
    await expect(page.getByTestId("request-status")).toHaveText("Approved");
    expect(st.decisions).toEqual([{ decision: "approve" }]);
    await page.reload();
    await page.getByTestId("admin-tab-requests").click();
    await page.getByTestId("request-deny").click();
    await expect(page.getByTestId("request-status")).toHaveText("Denied");
    expect(st.decisions.at(-1)).toEqual({ decision: "deny" });
  });

  test("export backup downloads the file with the auth header", async ({ page }) => {
    await signInAs(page, { is_admin: true }, E2E_ADMIN);
    const st = await mockAdmin(page);
    let auth = "";
    await page.route("**/api/admin/export", (route) => {
      auth = route.request().headers()["authorization"] ?? "";
      return route.fallback();
    });
    await page.goto("/admin");
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("export-backup").click()]);
    expect(download.suggestedFilename()).toBe("trailblaze-backup-2026-12-23.json");
    expect(auth).toBe(`Bearer ${E2E_ADMIN.token}`);
    expect(st.exports).toBe(1);
  });
});

test.describe("share metadata @ci", () => {
  test("og and twitter tags, and the image route", async ({ page, request }) => {
    await page.goto("/");
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toContain("https://trailblaze-ai-theta.vercel.app/opengraph-image");
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
    await expect(page.locator('meta[name="twitter:image"]')).toHaveCount(1);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", "TrailBlaze AI");
    for (const path of ["/opengraph-image", "/twitter-image"]) {
      const res = await request.get(path);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("image/png");
    }
    expect(meBody().uid).toBeTruthy();
  });
});

test.describe("mobile tap targets", () => {
  test("new controls are at least 44px", async ({ page }, testInfo) => {
    test.skip(!isMobile(testInfo), "mobile only");
    await signInAs(page, { ai_enabled: false, ai_access: "none" });
    await page.goto("/?tab=ask");
    const small = await page.getByTestId("ai-invite-only").evaluate((root) => {
      const out: string[] = [];
      root.querySelectorAll<HTMLElement>("button, textarea").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.height < 43.5) out.push(`${el.tagName} ${Math.round(r.height)}`);
      });
      return out;
    });
    expect(small).toEqual([]);
  });
});
