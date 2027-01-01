// Run with: node --experimental-strip-types --no-warnings --test src/features/ask/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAppContext } from "./appContext.ts";

test("nothing in the store means no context", () => {
  assert.equal(buildAppContext({}), undefined);
  assert.equal(buildAppContext({ viewBounds: null, favorites: [], outcome: null }), undefined);
});

test("view, place, filters, open trail and saved ids are read as they are", () => {
  const ctx = buildAppContext({
    viewBounds: [[39.9, -105.4], [40.1, -105.1]],
    selectedTrail: { trail_id: "cotrex:28996873" },
    favorites: ["cotrex:1", "Mesa Trail", "osm:22"],
    outcome: { kind: "list", parsed: { difficulties: ["easy"], dogs: true, maxMiles: 5, minMiles: null, features: [], place: { text: "boulder" } } },
  });
  assert.deepEqual(ctx, {
    view: { south: 39.9, west: -105.4, north: 40.1, east: -105.1 },
    place: "boulder",
    filters: { difficulty: ["easy"], dogs: true, max_miles: 5 },
    open_trail: "cotrex:28996873",
    saved_trail_ids: ["cotrex:1", "osm:22"], // a name is not an id: skipped
  });
});

test("a bad view or an id that is not a trail id is skipped", () => {
  const ctx = buildAppContext({ viewBounds: [[NaN, 1], [2, 3]], selectedTrail: { trail_id: "x y" }, favorites: ["nope"] });
  assert.equal(ctx, undefined);
});

test("the user's location is never part of the payload", () => {
  const ctx = buildAppContext({ viewBounds: [[1, 2], [3, 4]] }) as Record<string, unknown>;
  assert.equal("user_location" in ctx, false);
});
