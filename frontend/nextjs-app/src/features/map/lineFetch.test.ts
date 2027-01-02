import assert from "node:assert/strict";
import { test } from "node:test";
import { GEOMETRY_CHUNK, loadLines, type GeometryAnswer, type LineRef } from "./lineFetch.ts";

const refs = (n: number): LineRef[] => Array.from({ length: n }, (_, i) => ({ trail_id: `t:${i}`, name: `T${i}` }));
const line: [number, number][][] = [[[-105, 40], [-105.1, 40.1]]];

/** A fake server: takes at most 5 ids, routes exist for ids in `has`, `down` ids are unreachable. */
function server(has: Set<string>, down = new Set<string>()) {
  const calls: string[][] = [];
  const fetchChunk = async (r: LineRef[]): Promise<GeometryAnswer> => {
    const ids = r.map((x) => x.trail_id);
    calls.push(ids);
    const took = ids.slice(0, GEOMETRY_CHUNK);
    const ok = took.filter((i) => !down.has(i));
    return {
      status: "ok",
      data: { trails: ok.filter((i) => has.has(i)).map((i) => ({ trail_id: i, paths: line })), processed: ok },
    };
  };
  return { calls, fetchChunk };
}

test("12 ids go out as chunks of at most 5 and every route comes back", async () => {
  const all = refs(12);
  const s = server(new Set(all.map((r) => r.trail_id)));
  const out = await loadLines(all, s.fetchChunk);
  assert.deepEqual(s.calls.map((c) => c.length), [5, 5, 2]);
  assert.equal(out.size, 12);
  assert.ok([...out.values()].every((v) => v && v.length === 1));
});

test("no route is remembered as null only for ids the server answered", async () => {
  const all = refs(7);
  const s = server(new Set(["t:0"]), new Set(["t:6"])); // t:6 source unreachable
  const out = await loadLines(all, s.fetchChunk);
  assert.ok(out.get("t:0"));
  assert.equal(out.get("t:1"), null);
  assert.equal(out.get("t:5"), null);
  assert.equal(out.has("t:6"), false); // unanswered: not cached, asked again later
});

test("a failed chunk or a server without `processed` caches nothing", async () => {
  const out1 = await loadLines(refs(6), async (r) => (r[0].trail_id === "t:0" ? { status: "error", kind: "offline" } : { status: "ok", data: { trails: [], processed: r.map((x) => x.trail_id) } }));
  assert.equal(out1.size, 1); // only the second chunk (t:5) was answered
  assert.equal(out1.get("t:5"), null);
  const out2 = await loadLines(refs(3), async () => ({ status: "ok", data: { trails: [] } }));
  assert.equal(out2.size, 0);
});
