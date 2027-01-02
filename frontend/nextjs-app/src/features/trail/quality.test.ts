import assert from "node:assert/strict";
import { test } from "node:test";
import { displayTime } from "./quality.ts";

test("server estimate is preferred", () => {
  assert.equal(displayTime({ length_miles: 3, est_time_min: 100 }), "1 hr 40 min");
});

test("null or absent estimate falls back to the client estimate (no metrics row)", () => {
  const a = displayTime({ length_miles: 3, elevation_gain_ft: 500, est_time_min: null });
  const b = displayTime({ length_miles: 3, elevation_gain_ft: 500 });
  assert.ok(a && a === b);
});

test("no fallback when time or length is hidden, or the trail is low_confidence", () => {
  assert.equal(displayTime({ length_miles: 3, est_time_min: null, hidden_fields: ["time"] }), null);
  assert.equal(displayTime({ length_miles: null, est_time_min: null, hidden_fields: ["length"] }), null);
  assert.equal(displayTime({ length_miles: 3, est_time_min: null, low_confidence: true }), null);
  assert.equal(displayTime({ est_time_min: null }), null);
});
