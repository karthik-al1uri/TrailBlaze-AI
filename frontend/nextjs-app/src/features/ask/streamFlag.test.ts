// Run with: node --experimental-strip-types --no-warnings --test src/features/ask/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { chatAccept, streamingEnabled } from "./streamFlag.ts";

test("streaming is on by default and for any value but 0", () => {
  assert.equal(streamingEnabled(undefined), true);
  assert.equal(streamingEnabled(""), true);
  assert.equal(streamingEnabled("1"), true);
  assert.equal(streamingEnabled("0"), false);
  assert.equal(streamingEnabled(" 0 "), false);
});

test("the flag picks the Accept header: stream or plain JSON", () => {
  assert.equal(chatAccept(true), "text/event-stream");
  assert.equal(chatAccept(false), "application/json");
});
