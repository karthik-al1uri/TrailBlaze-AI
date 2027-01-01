// Run with: node --experimental-strip-types --no-warnings --test src/features/ask/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFrames } from "./sseFrames.ts";
import { createStallTimer } from "./stallTimer.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("keep-alive comments give no frame and do not break the next event", () => {
  const a = parseFrames(": keep-alive\n\n: keep-alive\n\nevent: status\ndata: {\"step\":\"starting\"}\n\n");
  assert.deepEqual(a.frames, [{ event: "status", data: '{"step":"starting"}' }]);
  assert.equal(a.rest, "");
});

test("the stall timer does not fire while bytes (keep-alives) keep arriving", async () => {
  let stalled = false;
  const t = createStallTimer(60, () => (stalled = true));
  t.arm();
  for (let i = 0; i < 6; i++) {
    await sleep(30); // total 180 ms, three times the limit, but never 60 ms without a byte
    t.arm();
  }
  assert.equal(stalled, false);
  await sleep(120);
  assert.equal(stalled, true); // silence does stall it
  t.stop();
});
