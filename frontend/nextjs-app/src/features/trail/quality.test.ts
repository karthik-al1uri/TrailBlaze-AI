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

test("hidden numbers are never shown, even when the record still carries them", async () => {
  const { lengthText, gainText, displayRegion } = await import("./quality.ts");
  assert.equal(lengthText({ length_miles: 0.1, hidden_fields: ["length"] }), null);
  assert.equal(gainText({ elevation_gain_ft: 20, hidden_fields: ["elevation"] }), null);
  assert.equal(lengthText({ length_miles: 2.04 }), "2.0 mi");
  assert.equal(gainText({ elevation_gain_ft: 1234.4 }), "1,234 ft gain");
  assert.equal(displayTime({ length_miles: 0.1, est_time_min: 3, hidden_fields: ["length"] }), null);
  assert.equal(displayRegion({ location: "Central Colorado Mountains, Glenwood Springs area", region: "Colorado" }), "Central Colorado Mountains, Glenwood Springs area");
  assert.equal(displayRegion({ region: "Colorado" }), null);
  assert.equal(displayRegion({ location: "Boulder", nearby_city: "Boulder", region: "Front Range" }), "Front Range");
  assert.equal(displayRegion({}), null);
});

test("chat trail cards show no length for a hidden one, even when the reference carries it", async () => {
  const { chatCardMeta } = await import("./quality.ts");
  assert.equal(chatCardMeta({ difficulty: "moderate", length_miles: 0.1, hidden_fields: ["length", "elevation", "time"] }), "moderate");
  assert.equal(chatCardMeta({ difficulty: "easy", length_miles: 3.94, hidden_fields: [] }), "easy · 3.9 mi");
  assert.equal(chatCardMeta({ difficulty: "easy", length_miles: 3.94 }), "easy · 3.9 mi");
  assert.equal(chatCardMeta({ length_miles: 0.1, hidden_fields: ["length"] }), "");
});
