// Unit tests for the query parser, name matching and the search engine.
// Run: npm run test:unit (Node's built-in test runner; Node strips the types, no extra packages).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluate, pickFeatured, runQuery, suggestNearby, type SearchContext } from "./engine.ts";
import { parseQuery, queryTags, queryText, withoutTag } from "./parse.ts";
import { buildPlaceIndex } from "./places.ts";
import { editDistance, nameScore, tokens, trigramSimilarity } from "./text.ts";

const index = buildPlaceIndex([
  ["Boulder", 40.0244, -105.2513],
  ["Estes Park", 40.367, -105.5339],
  ["Golden", 39.7425, -105.2106],
  ["Winter Park", 39.8787, -105.7829],
  ["Colorado Springs", 38.8673, -104.7607],
  ["Rocky Mountain National Park", 40.3428, -105.6836],
]);

type T = {
  trail_id: string; name: string; difficulty: string; length_miles?: number; lat: number; lng: number;
  dogs?: string; trailblaze_score?: number; hp_summary?: string; nearby_city?: string; review_count: number;
};
let n = 0;
const trail = (name: string, over: Partial<T> = {}): T => ({
  trail_id: `cotrex:${++n}`, name, difficulty: "easy", length_miles: 3, lat: 40.02, lng: -105.25,
  dogs: "yes", trailblaze_score: 60, review_count: 0, ...over,
});

const trails = [
  trail("Mesa Trail", { lat: 39.95, lng: -105.28, length_miles: 6.3, difficulty: "moderate", trailblaze_score: 80 }),
  trail("Mesa Trail", { lat: 38.88, lng: -104.78, length_miles: 0.7, trailblaze_score: 55 }),
  trail("Royal Arch Trail", { lat: 39.97, lng: -105.29, length_miles: 3.4, difficulty: "hard", trailblaze_score: 90 }),
  trail("Chautauqua Trail", { lat: 39.999, lng: -105.28, length_miles: 1.5, trailblaze_score: 85 }),
  trail("Meadow Loop", { lat: 40.0, lng: -105.26, length_miles: 2, dogs: "no", trailblaze_score: 70 }),
  trail("Bluebird Loop", { lat: 40.03, lng: -105.3, length_miles: 3.2, trailblaze_score: 66 }),
  trail("Sunrise Loop", { lat: 40.04, lng: -105.22, length_miles: 3.6, trailblaze_score: 64 }),
  trail("Ridge Trail", { lat: 40.01, lng: -105.21, length_miles: 3.0, difficulty: "moderate", trailblaze_score: 62 }),
  trail("Hidden Falls Trail", { lat: 40.31, lng: -105.6, length_miles: 5, difficulty: "moderate", trailblaze_score: 75 }),
  trail("Cascade Path", { lat: 40.35, lng: -105.5, length_miles: 1, hp_summary: "A short walk to a waterfall.", trailblaze_score: 72 }),
  trail("Summit Climb", { lat: 40.4, lng: -105.55, length_miles: 9, difficulty: "hard", trailblaze_score: 88 }),
  // a far-away easy trail that must never show up in a Boulder search
  trail("Garden Walk", { lat: 37.3, lng: -108.5, length_miles: 1, trailblaze_score: 99 }),
  // a bad coordinate (outside Colorado) and two sharing the region-center fallback point
  trail("Lost Trail", { lat: 51.9, lng: 5.9 }),
  ...Array.from({ length: 7 }, (_, i) => trail(`Center Trail ${i}`, { lat: 39.0, lng: -105.5 })),
] as never[];

const ctx = (over: Partial<SearchContext> = {}): SearchContext => ({ trails, index, view: null, user: null, ...over });

describe("text", () => {
  it("edit distance counts a swap as one", () => {
    assert.equal(editDistance("trail", "trial", 2), 1);
    assert.equal(editDistance("abc", "xyzxyz", 2), 3);
  });
  it("name scores", () => {
    assert.equal(nameScore(tokens("mesa trail"), tokens("Mesa Trail")), 1);
    assert.ok(nameScore(tokens("mesa trial"), tokens("Mesa Trail")) > 0.85);
    assert.ok(nameScore(tokens("royl arch"), tokens("Royal Arch Trail")) > 0.85);
    assert.ok(nameScore(tokens("garden"), tokens("Mesa Trail")) < 0.3);
    assert.ok(trigramSimilarity("boulder", "bolder") > 0.4);
  });
});

describe("parseQuery", () => {
  it("reads difficulty, dogs, length and place from words", () => {
    const p = parseQuery("easy dog-friendly near Boulder under 5 mi", index);
    assert.deepEqual(p.difficulties, ["easy"]);
    assert.equal(p.dogs, true);
    assert.equal(p.maxMiles, 5);
    assert.equal(p.place?.place?.name, "Boulder");
    assert.equal(p.text, "");
  });
  it("knows synonyms and symbols", () => {
    assert.deepEqual(parseQuery("challenging", index).difficulties, ["hard"]);
    assert.deepEqual(parseQuery("beginner or intermediate", index).difficulties, ["easy", "moderate"]);
    assert.equal(parseQuery("dogs allowed", index).dogs, true);
    assert.equal(parseQuery("< 3 miles", index).maxMiles, 3);
    assert.equal(parseQuery("trails over 8.5 miles", index).minMiles, 8.5);
    assert.equal(parseQuery("short", index).maxMiles, 3);
    assert.equal(parseQuery("long hikes", index).minMiles, 8);
    assert.deepEqual(parseQuery("Waterfalls", index).features, ["waterfall"]);
    assert.equal(parseQuery("popular", index).popular, true);
  });
  it("finds a place after near or in, or bare", () => {
    assert.equal(parseQuery("trails near Estes Park", index).place?.place?.name, "Estes Park");
    assert.equal(parseQuery("hikes in winter park co", index).place?.place?.name, "Winter Park");
    assert.equal(parseQuery("Boulder", index).place?.place?.name, "Boulder");
    assert.equal(parseQuery("near Bolder", index).place?.place?.name, "Boulder"); // one typo after "near"
    assert.equal(parseQuery("near Zzzzzz", index).place?.place, null);
    const mixed = parseQuery("mesa trail near Boulder", index);
    assert.equal(mixed.text, "mesa");
    assert.equal(mixed.place?.explicit, true);
  });
  it("near me", () => {
    assert.equal(parseQuery("easy trails near me", index).nearMe, true);
  });
  it("the remaining words are the name", () => {
    assert.equal(parseQuery("Royal Arch Trail", index).text, "royal arch");
  });
  it("round trips through tags and text", () => {
    const p = parseQuery("easy dog friendly under 5 mi near Boulder", index);
    assert.deepEqual(queryTags(p).map((t) => t.label), ["Easy", "Dogs allowed", "Under 5 mi", "Near Boulder"]);
    assert.equal(queryText(p), "easy dog-friendly under 5 mi near Boulder");
    assert.equal(queryText(withoutTag(p, "dogs")), "easy under 5 mi near Boulder");
    const again = parseQuery(queryText(p), index);
    assert.deepEqual(queryTags(again), queryTags(p));
  });
});

describe("search outcomes", () => {
  it("empty is home", () => {
    assert.equal(runQuery("   ", ctx()).kind, "home");
  });
  it("a specific trail, with a typo", () => {
    const o = runQuery("royl arch trail", ctx());
    assert.equal(o.kind, "trail");
    if (o.kind === "trail") assert.equal(o.trail.name, "Royal Arch Trail");
  });
  it("trails that share a name ask which one, with area and length", () => {
    const o = runQuery("Mesa Trail", ctx());
    assert.equal(o.kind, "which");
    if (o.kind === "which") {
      assert.equal(o.candidates.length, 2);
      assert.deepEqual(o.candidates.map((c) => c.area).sort(), ["Boulder", "Colorado Springs"]);
    }
  });
  it("an exact name does not drag in longer names", () => {
    const more = [...trails, trail("Coal Mesa Trail", { lat: 38.5, lng: -107 })] as never[];
    const o = runQuery("Mesa Trail", ctx({ trails: more }));
    assert.equal(o.kind, "which");
    if (o.kind === "which") assert.equal(o.candidates.length, 2);
  });
  it("a typo picks the closest name, not every longer name", () => {
    const more = [...trails, trail("Coal Mesa Trail", { lat: 38.5, lng: -107 })] as never[];
    const o = runQuery("Mesa Trial", ctx({ trails: more }));
    assert.equal(o.kind, "which"); // two trails are called Mesa Trail; Coal Mesa Trail is not among them
    if (o.kind === "which") assert.equal(o.candidates.length, 2);
  });
  it("a town wins over a trail with the same name", () => {
    const more = [...trails, trail("BOULDER", { lat: 37.27, lng: -107.1 })] as never[];
    const o = runQuery("Boulder", ctx({ trails: more }));
    assert.equal(o.kind, "list");
    assert.equal(runQuery("boulder", ctx({ trails: more })).kind, "list");
  });
  it("a partial name lists the names that contain it", () => {
    const more = [...trails, trail("Coal Mesa Trail", { lat: 38.5, lng: -107 }), trail("Mesa View Trail", { lat: 37.3, lng: -108.5 })] as never[];
    const o = runQuery("mesa", ctx({ trails: more }));
    assert.equal(o.kind, "which");
  });
  it("a place gives only trails within 15 miles", () => {
    const o = runQuery("Boulder", ctx());
    assert.equal(o.kind, "list");
    if (o.kind === "list") {
      assert.equal(o.scope, "place");
      const names = o.trails.map((t) => t.name);
      assert.ok(names.includes("Royal Arch Trail"));
      assert.ok(!names.includes("Garden Walk"));
      assert.ok(!names.includes("Hidden Falls Trail"));
      assert.ok(!names.includes("Lost Trail")); // outside Colorado
      assert.ok(!names.some((x) => x.startsWith("Center Trail"))); // shared fallback point
    }
  });
  it("place plus filters", () => {
    const o = runQuery("easy dog-friendly under 5 mi near Boulder", ctx());
    assert.equal(o.kind, "list");
    if (o.kind === "list") {
      const names = o.trails.map((t) => t.name);
      assert.deepEqual(names.includes("Meadow Loop"), false); // dogs: no
      assert.deepEqual(names.includes("Royal Arch Trail"), false); // hard
      assert.ok(names.includes("Chautauqua Trail"));
      assert.ok(o.trails.every((t) => t.difficulty === "easy" && (t.length_miles ?? 99) < 5));
    }
  });
  it("filters only use the map area", () => {
    const whole = runQuery("easy", ctx());
    const view = runQuery("easy", ctx({ view: [[39.9, -105.4], [40.1, -105.1]] }));
    assert.equal(whole.kind, "list");
    assert.equal(view.kind, "list");
    if (whole.kind === "list" && view.kind === "list") {
      assert.ok(whole.trails.some((t) => t.name === "Garden Walk"));
      assert.ok(!view.trails.some((t) => t.name === "Garden Walk"));
      assert.equal(view.scope, "viewport");
    }
  });
  it("waterfalls match the name or the summary, nothing else", () => {
    const o = runQuery("waterfalls near Estes Park", ctx());
    assert.equal(o.kind, "list");
    if (o.kind === "list") assert.deepEqual(o.trails.map((t) => t.name).sort(), ["Cascade Path", "Hidden Falls Trail"]);
  });
  it("no match says so and offers close spellings", () => {
    const o = runQuery("Royal Archs Trial Loopy", ctx());
    assert.equal(o.kind, "none");
    const q = runQuery("Chatauqua", ctx());
    assert.equal(q.kind, "trail"); // one typo is still that trail
    const none = runQuery("Chatauq Zzz", ctx());
    assert.equal(none.kind, "none");
    const b = runQuery("Bolder", ctx());
    assert.equal(b.kind, "none");
    if (b.kind === "none") assert.ok(b.spellings.includes("Boulder"));
  });
  it("an empty filter search is a plain no match", () => {
    const o = runQuery("hard dog-friendly under 1 mi near Boulder", ctx());
    assert.equal(o.kind, "none");
    if (o.kind === "none") assert.match(o.message, /within 15 mi of Boulder/);
  });
  it("unknown place", () => {
    const o = runQuery("easy near Zzzzzz", ctx());
    assert.equal(o.kind, "none");
  });
  it("near me needs a location", () => {
    assert.equal(runQuery("easy near me", ctx()).kind, "none");
    const o = runQuery("easy near me", ctx({ user: { lat: 40.02, lng: -105.25 } }));
    assert.equal(o.kind, "list");
    if (o.kind === "list") assert.equal(o.scope, "nearme");
  });
  it("evaluate accepts a parsed query", () => {
    const p = parseQuery("hard", index);
    assert.equal(evaluate(p, ctx()).kind, "list");
  });
});

describe("suggestions", () => {
  it("3 to 6 similar trails within 15 miles, never the trail itself", () => {
    const base = trails[3]; // Chautauqua Trail: easy, 1.5 mi
    const s = suggestNearby(base, trails);
    assert.ok(s.length >= 3 && s.length <= 6, `got ${s.length}`);
    assert.ok(!s.includes(base));
    assert.ok(!s.some((t) => t.name === "Garden Walk"));
  });
  it("featured trails are real, unique and plain", () => {
    const f = pickFeatured(trails, 12);
    assert.ok(f.length > 0);
    assert.ok(!f.some((t) => /Center Trail|Lost Trail/.test(t.name)));
    assert.equal(new Set(f.map((t) => t.name)).size, f.length);
  });
});
