import { test, expect, type Page } from "./fixtures";
import { expectNoSeriousA11y } from "./helpers";
import { mockAll } from "./mocks";

/**
 * Ask AI streaming. The page's fetch for the chat stream is replaced by one that hands the test a
 * controller, so the test decides when each server-sent event arrives and can look at the page
 * between them (Playwright's route.fulfill cannot send a body in pieces).
 */
async function installStream(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    const orig = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const accept = new Headers(init?.headers).get("accept") ?? "";
      if (url.endsWith("/api/chat") && accept.includes("text/event-stream")) {
        const enc = new TextEncoder();
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            ctrl = c;
          },
        });
        w.__tbStream = {
          send: (event: string, data: unknown) =>
            ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
          close: () => ctrl.close(),
          sentBody: init?.body,
        };
        return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
      }
      return orig(input, init);
    };
  });
}

const send = (page: Page, event: string, data: unknown) =>
  page.evaluate(([e, d]) => (window as unknown as { __tbStream: { send: (e: string, d: unknown) => void } }).__tbStream.send(e as string, d), [event, data] as const);
const close = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tbStream: { close: () => void } }).__tbStream.close());

const DONE = {
  answer: "Mesa Trail is a gentle option near Boulder.",
  route: "trail",
  session_id: "s-stream",
  message_id: "a".repeat(24),
  trails_referenced: [{ trail_id: "cotrex:28996873", source: "cotrex", name: "Mesa Trail", difficulty: "easy", length_miles: 3.9 }],
  trail_ids: ["cotrex:28996873"],
};

async function ask(page: Page) {
  await page.goto("/?tab=ask");
  await page.getByTestId("chat-input").fill("Easy hike near Boulder?");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-message")).toHaveCount(2); // greeting and the question
}

test.beforeEach(async ({ page }) => {
  await mockAll(page);
  await installStream(page);
});

test.describe("Ask AI streaming @ci", () => {
  test("the answer appears as it is written; thumbs and quota update at the end", async ({ page }) => {
    await ask(page);
    const quota = page.getByTestId("ai-quota");
    const before = Number((await quota.textContent())?.match(/^(\d+)/)?.[1]);
    await send(page, "meta", { session_id: "s-stream" });
    await send(page, "status", { step: "searching" });
    await expect(page.getByTestId("chat-typing")).toBeVisible(); // typing dots until the first text
    await send(page, "delta", { text: "Mesa Trail is " });
    const streaming = page.getByTestId("chat-streaming");
    await expect(streaming).toContainText("Mesa Trail is");
    await expect(page.getByTestId("chat-typing")).toHaveCount(0);
    await send(page, "delta", { text: "a gentle option" });
    await expect(streaming).toContainText("Mesa Trail is a gentle option");
    await expect(page.getByTestId("chat-message")).toHaveCount(2); // still not an answer in the conversation
    await expect(page.getByTestId("chat-input")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Good answer" })).toHaveCount(0); // no thumbs before the end

    await send(page, "delta", { text: " near Boulder." });
    await send(page, "done", DONE);
    await close(page);
    const messages = page.getByTestId("chat-message");
    await expect(messages).toHaveCount(3);
    await expect(messages.last()).toContainText("Mesa Trail is a gentle option near Boulder.");
    await expect(streaming).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Good answer" })).toBeVisible(); // thumbs: message_id arrived at the end
    await expect(messages.last().getByRole("button", { name: "Mesa Trail", exact: true })).toBeVisible();
    await expect(quota).toContainText(`${before - 1} of`);
    await expect(page.getByTestId("chat-input")).toBeEnabled();
    await expectNoSeriousA11y(page);
  });

  test("a replace event swaps the checked text in; only the checked answer is kept", async ({ page }) => {
    await ask(page);
    await send(page, "delta", { text: "Try **Mesa Trail**, 9 miles long." });
    const streaming = page.getByTestId("chat-streaming");
    await expect(streaming).toContainText("9 miles long");
    await send(page, "replace", { text: "Try **Mesa Trail**, 3.9 miles long." });
    await expect(streaming).toContainText("3.9 miles long");
    await expect(streaming).not.toContainText("Mesa Trail, 9 miles");
    await send(page, "done", { ...DONE, answer: "Try **Mesa Trail**, 3.9 miles long." });
    await close(page);
    const last = page.getByTestId("chat-message").last();
    await expect(last).toContainText("3.9 miles long");
    await expect(last).not.toContainText("Mesa Trail, 9 miles");
    // the trail card comes from the structured ids and shows difficulty and length
    const card = last.getByRole("button", { name: "Mesa Trail", exact: true });
    await expect(card).toBeVisible();
    await expect(card).toContainText("easy");
    await expect(card).toContainText("3.9 mi");
  });

  test("the question carries the app context (map area), and nothing the store does not have", async ({ page }) => {
    await ask(page);
    const body = await page.evaluate(() => (window as unknown as { __tbStream: { sentBody: string } }).__tbStream.sentBody);
    const sent = JSON.parse(body);
    expect(sent.query).toBe("Easy hike near Boulder?");
    expect(sent.user_location).toBeUndefined();
    expect(sent.app_context?.user_location).toBeUndefined();
    if (sent.app_context?.view) {
      expect(Object.keys(sent.app_context.view).sort()).toEqual(["east", "north", "south", "west"]);
    }
    await send(page, "done", DONE);
    await close(page);
  });

  test("an error event after some text drops the partial answer and offers Retry", async ({ page }) => {
    await ask(page);
    await send(page, "delta", { text: "Half an answer that must not stay" });
    await expect(page.getByTestId("chat-streaming")).toContainText("Half an answer");
    await send(page, "error", { reason: "assistant_unavailable", refunded: false });
    await close(page);
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveAttribute("data-kind", "unavailable");
    await expect(notice).toContainText("cut off");
    await expect(page.getByText("Half an answer")).toHaveCount(0);
    await expect(page.getByTestId("chat-message")).toHaveCount(2); // nothing partial kept as an answer
    await expect(notice.getByTestId("chat-retry")).toBeEnabled();
    await expectNoSeriousA11y(page);
  });

  test("an unavailable assistant without any text shows the honest unavailable notice", async ({ page }) => {
    await ask(page);
    const quota = page.getByTestId("ai-quota");
    const before = await quota.textContent();
    await send(page, "error", { reason: "assistant_unavailable", refunded: true });
    await close(page);
    const notice = page.getByTestId("chat-notice");
    await expect(notice).toContainText("The assistant is unavailable right now");
    await expect(page.getByTestId("chat-message")).toHaveCount(2);
    await expect(quota).toHaveText(before ?? ""); // refunded: the question was not used
  });

  test("a connection that ends without done is a cut-off answer, not an answer", async ({ page }) => {
    await ask(page);
    await send(page, "delta", { text: "Almost there" });
    await expect(page.getByTestId("chat-streaming")).toBeVisible();
    await close(page);
    await expect(page.getByTestId("chat-notice")).toContainText("cut off");
    await expect(page.getByTestId("chat-message")).toHaveCount(2);
    await expect(page.getByTestId("chat-streaming")).toHaveCount(0);
  });

  test("the question is sent once as JSON with the language and session", async ({ page }) => {
    await page.goto("/?tab=ask");
    await page.getByTestId("chat-input").fill("Hello there");
    await page.getByTestId("chat-send").click();
    await expect(page.getByTestId("chat-message")).toHaveCount(2);
    const body = await page.evaluate(() => (window as unknown as { __tbStream: { sentBody: string } }).__tbStream.sentBody);
    expect(JSON.parse(body)).toMatchObject({ query: "Hello there", language: "en" });
    await send(page, "done", DONE);
    await close(page);
    await expect(page.getByTestId("chat-message")).toHaveCount(3);
  });
});
