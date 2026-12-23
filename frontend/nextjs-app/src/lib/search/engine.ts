// The search engine: a parsed query plus the trail list in, one outcome out.
// Rule: show what was asked for and nothing else. Suggestions are a separate call.

import type { MapTrail } from "@/lib/api";
import { boundsAround, COLORADO_BOX, haversineMi, inBounds, PLACE_RADIUS_MI, type Bounds, type LatLng } from "./geo.ts";
import { hasFilters, parseQuery, type ParsedQuery } from "./parse.ts";
import type { PlaceIndex } from "./places.ts";
import { nameScore, norm, tokens, trigramSimilarity } from "./text.ts";

export type Focus = { type: "bounds"; bounds: Bounds } | { type: "keep" };
export type ListScope = "place" | "viewport" | "nearme" | "name" | "region" | "drive" | "area";

export interface Candidate {
  trail: MapTrail;
  /** Where it is: the closest town, else the area the data gives. */
  area: string;
}

export type Outcome =
  | { kind: "home" }
  | { kind: "trail"; parsed: ParsedQuery; trail: MapTrail; onMap: boolean }
  | { kind: "which"; parsed: ParsedQuery; name: string; candidates: Candidate[] }
  | {
      kind: "list";
      parsed: ParsedQuery;
      scope: ListScope;
      /** "Trails near Boulder" */
      title: string;
      trails: MapTrail[];
      focus: Focus;
    }
  | {
      kind: "none";
      parsed: ParsedQuery;
      message: string;
      /** Up to 3 close spellings of what was typed. */
      spellings: string[];
      /** Why, when it is not a plain "nothing matched" (the page then offers no suggestions). */
      reason?: "location" | "unavailable" | "empty";
    };

export interface SearchContext {
  trails: MapTrail[];
  index: PlaceIndex;
  /** The area the map shows now (for searches that name no place). */
  view: Bounds | null;
  /** Where the user is, when they asked for "near me" and allowed it. */
  user: LatLng | null;
}

/** A name this close to the query is "the trail". */
const SPECIFIC = 0.85;
const EXACT = 0.99;
/** Names this close to the best one are shown together. */
const TIE = 0.06;
const TIE_WORDS = 0.02;
const MAX_WHICH = 12;
/** A free-text word must match a trail name at least this well inside a place or filter search. */
const TEXT_MATCH = 0.8;

export const emptyParsed = (raw = ""): ParsedQuery => ({
  raw,
  difficulties: [],
  dogs: false,
  maxMiles: null,
  minMiles: null,
  features: [],
  popular: false,
  nearMe: false,
  place: null,
  text: "",
});

// ---- the trail table ---------------------------------------------------------------------

interface Entry {
  t: MapTrail;
  name: string;
  toks: string[];
  /** The trail has a real point on the map (not missing, outside Colorado, or a shared region-center fallback). */
  real: boolean;
}

interface Table {
  entries: Entry[];
  real: Set<MapTrail>;
  popularCutoff: number;
}

const tables = new WeakMap<MapTrail[], Table>();
/** Points that many trails share are the backend's "center of the region" fallback, not a trail location. */
const SHARED_POINT = 6;

export function hasPoint(t: MapTrail): boolean {
  return typeof t.lat === "number" && typeof t.lng === "number" && inBounds({ lat: t.lat, lng: t.lng }, COLORADO_BOX);
}

export function table(trails: MapTrail[]): Table {
  let tb = tables.get(trails);
  if (tb) return tb;
  const seen = new Map<string, number>();
  const key = (t: MapTrail) => `${t.lat?.toFixed(4)},${t.lng?.toFixed(4)}`;
  for (const t of trails) if (hasPoint(t)) seen.set(key(t), (seen.get(key(t)) ?? 0) + 1);
  const entries = trails.map((t) => ({
    t,
    name: norm(t.name),
    toks: tokens(t.name),
    real: hasPoint(t) && (seen.get(key(t)) ?? 0) < SHARED_POINT,
  }));
  const scores = trails.map((t) => t.trailblaze_score).filter((s): s is number => typeof s === "number").sort((a, b) => a - b);
  const popularCutoff = scores.length ? scores[Math.floor(scores.length * 0.75)] : Infinity;
  tb = { entries, popularCutoff, real: new Set(entries.filter((e) => e.real).map((e) => e.t)) };
  tables.set(trails, tb);
  return tb;
}

export function hasRealPoint(t: MapTrail, trails: MapTrail[]): boolean {
  return table(trails).real.has(t);
}

export const dogsAllowed = (t: MapTrail): boolean => {
  const d = (t.dogs ?? "").trim().toLowerCase();
  return d.startsWith("yes") || d === "yea" || d.includes("leash");
};

const WATERFALL = /\bwaterfalls?\b|\bfalls\b/i;

function sameLevel(t: MapTrail, levels: string[]): boolean {
  const d = (t.difficulty ?? "").trim().toLowerCase();
  return levels.includes(d);
}

function matchesFilters(e: Entry, p: ParsedQuery, cutoff: number): boolean {
  const t = e.t;
  if (p.difficulties.length && !sameLevel(t, p.difficulties)) return false;
  if (p.dogs && !dogsAllowed(t)) return false;
  if (p.maxMiles !== null && !(typeof t.length_miles === "number" && t.length_miles < p.maxMiles)) return false;
  if (p.minMiles !== null && !(typeof t.length_miles === "number" && t.length_miles > p.minMiles)) return false;
  if (p.features.includes("waterfall") && !WATERFALL.test(`${t.name} ${t.hp_summary ?? ""}`)) return false;
  if (p.popular && !((t.trailblaze_score ?? -1) >= cutoff)) return false;
  if (p.text) {
    if (nameScore(tokens(p.text), e.toks) < TEXT_MATCH) return false;
  }
  return true;
}

export function byScore(a: MapTrail, b: MapTrail): number {
  return (b.trailblaze_score ?? -1) - (a.trailblaze_score ?? -1) || a.name.localeCompare(b.name);
}

// ---- names -------------------------------------------------------------------------------

interface NameMatch {
  best: number;
  /** Distinct names that are about as good as the best, each with its trails. */
  groups: Entry[][];
  /** More than MAX_WHICH distinct names fit: too many to ask "which one". */
  many: Entry[];
}

function matchNames(entries: Entry[], text: string): NameMatch {
  const q = tokens(text);
  const scored: { e: Entry; s: number }[] = [];
  let best = 0;
  for (const e of entries) {
    const s = nameScore(q, e.toks);
    if (s >= SPECIFIC) {
      scored.push({ e, s });
      if (s > best) best = s;
    }
  }
  // An exact name stands alone; a typo or a partial name brings its near ties along.
  // A name with extra words costs 0.04, so for two or more words that is already "not as good".
  const cut = best >= EXACT ? EXACT : best - (q.length >= 2 ? TIE_WORDS : TIE);
  const near = scored.filter((x) => x.s >= cut).sort((a, b) => b.s - a.s || a.e.t.name.localeCompare(b.e.t.name));
  const byName = new Map<string, Entry[]>();
  for (const { e } of near) byName.set(e.name, [...(byName.get(e.name) ?? []), e]);
  const groups = [...byName.values()];
  return { best, groups, many: groups.length > MAX_WHICH ? scored.map((x) => x.e) : [] };
}

function areaOf(t: MapTrail, index: PlaceIndex): string {
  if (hasPoint(t)) {
    const p = index.nearest(t.lat!, t.lng!, 20);
    if (p) return p.name;
  }
  return t.nearby_city || t.location || "Colorado";
}

function specificOrWhich(parsed: ParsedQuery, m: NameMatch, ctx: SearchContext): Outcome | null {
  if (m.groups.length === 0) return null;
  if (m.many.length) {
    const trails = m.many.map((e) => e.t).sort(byScore);
    return { kind: "list", parsed, scope: "name", title: `Trails named "${parsed.raw.trim()}"`, trails, focus: { type: "keep" } };
  }
  const entries = m.groups.flat();
  if (entries.length === 1) {
    const e = entries[0];
    return { kind: "trail", parsed, trail: e.t, onMap: e.real };
  }
  const candidates = entries.map((e) => ({ trail: e.t, area: areaOf(e.t, ctx.index) }));
  return { kind: "which", parsed, name: m.groups.length === 1 ? entries[0].t.name : parsed.raw.trim(), candidates };
}

/** Up to `n` spellings close to the text: trail names and place names. */
export function closeSpellings(text: string, ctx: SearchContext, n = 3): string[] {
  const q = norm(text);
  if (q.length < 2) return [];
  const qt = tokens(text);
  const seen = new Set<string>();
  const pool: { label: string; s: number }[] = [];
  for (const e of table(ctx.trails).entries) {
    if (seen.has(e.name)) continue;
    seen.add(e.name);
    const s = Math.max(trigramSimilarity(q, e.name), nameScore(qt, e.toks) * 0.9);
    if (s >= 0.4) pool.push({ label: e.t.name, s });
  }
  for (const p of ctx.index.similar(text, n)) pool.push({ label: p, s: 0.6 });
  const out: string[] = [];
  for (const c of pool.sort((a, b) => b.s - a.s)) {
    if (out.some((o) => norm(o) === norm(c.label))) continue;
    out.push(c.label);
    if (out.length === n) break;
  }
  return out;
}

// ---- running a query -----------------------------------------------------------------------

function describe(p: ParsedQuery): string {
  const bits: string[] = [];
  if (p.difficulties.length) bits.push(p.difficulties.join(" or "));
  if (p.dogs) bits.push("dog-friendly");
  if (p.popular) bits.push("popular");
  const kind = bits.length ? `${bits.join(", ")} trails` : "trails";
  const more: string[] = [];
  if (p.maxMiles !== null) more.push(`under ${p.maxMiles} mi`);
  if (p.minMiles !== null) more.push(`over ${p.minMiles} mi`);
  if (p.features.length) more.push("with waterfalls");
  if (p.text) more.push(`named "${p.text}"`);
  return [kind, ...more].join(" ");
}

function capital(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Runs the text exactly as typed. */
export function runQuery(raw: string, ctx: SearchContext): Outcome {
  if (!norm(raw)) return { kind: "home" };
  return evaluate(parseQuery(raw, ctx.index), ctx);
}

/** The outcome for a parsed query (the caller supplies `ctx.user` when the query says "near me"). */
export function evaluate(parsed: ParsedQuery, ctx: SearchContext): Outcome {
  const { entries, popularCutoff } = table(ctx.trails);
  const raw = parsed.raw;
  const filtered = hasFilters(parsed);

  // 1. A name. A bare place ("Boulder") is a place unless a trail is called exactly that; a name that
  // merely contains a place ("Golden Gate Canyon") is a name first. Any filter word makes it a filter
  // search, unless the whole text is exactly a trail name.
  if (norm(raw)) {
    const m = matchNames(entries, raw);
    const exact = m.best >= EXACT;
    const plain = !filtered && !parsed.nearMe;
    // Typing just a town is asking for the town, even when a trail has the same name.
    const justAPlace = plain && !!parsed.place && !parsed.place.explicit && parsed.text === "" && norm(parsed.place.text) === norm(raw);
    const mayBeName = plain && (!parsed.place || (!parsed.place.explicit && parsed.text !== ""));
    if (!justAPlace && (exact || mayBeName)) {
      const hit = specificOrWhich(parsed, m, ctx);
      if (hit) return hit;
    }
    if (plain && !parsed.place) {
      const spellings = closeSpellings(raw, ctx);
      return {
        kind: "none",
        parsed,
        message: `No trail or place matches "${raw.trim()}".`,
        spellings,
      };
    }
  }

  // 2. Filters, a place, or both.
  let center: LatLng | null = null;
  let placeName = "";
  let scope: ListScope = "viewport";
  if (parsed.nearMe) {
    if (!ctx.user) return { kind: "none", parsed, message: "Your location is not available.", spellings: [], reason: "location" };
    center = ctx.user;
    placeName = "you";
    scope = "nearme";
  } else if (parsed.place) {
    if (!parsed.place.place) {
      return {
        kind: "none",
        parsed,
        message: `No place called "${capital(parsed.place.text)}" in Colorado.`,
        spellings: ctx.index.similar(parsed.place.text, 3),
      };
    }
    center = parsed.place.place;
    placeName = parsed.place.place.name;
    scope = "place";
  }

  let pool = entries.filter((e) => e.real);
  let focus: Focus = { type: "keep" };
  if (center) {
    const box = boundsAround(center, PLACE_RADIUS_MI);
    pool = pool.filter((e) => inBounds(e.t as LatLng, box) && haversineMi(center!, e.t as LatLng) <= PLACE_RADIUS_MI);
    focus = { type: "bounds", bounds: box };
  } else {
    const view = ctx.view ?? COLORADO_BOX;
    pool = pool.filter((e) => inBounds(e.t as LatLng, view));
  }
  const trails = pool
    .filter((e) => matchesFilters(e, parsed, popularCutoff))
    .map((e) => e.t)
    .sort(byScore);

  const what = describe(parsed);
  if (trails.length === 0) {
    const where = center ? ` within ${PLACE_RADIUS_MI} mi of ${placeName === "you" ? "you" : placeName}` : " in this map area";
    return {
      kind: "none",
      parsed,
      message: `No ${what}${where}.`,
      spellings: parsed.text ? closeSpellings(parsed.text, ctx) : [],
    };
  }
  const title = center
    ? `${capital(what)} near ${placeName}`
    : capital(what) + " in this map area";
  return { kind: "list", parsed, scope, title, trails, focus };
}

// ---- suggestions ---------------------------------------------------------------------------

const SUGGEST_RADIUS_MI = 15;

/**
 * 3 to 6 other trails of similar difficulty and length within about 15 miles of a trail.
 * First pass: the same difficulty and length within 40 percent (or 1.5 miles). If that finds fewer than three,
 * a second pass widens both (one level either way, length within 70 percent or 3 miles).
 */
export function suggestNearby(trail: MapTrail, trails: MapTrail[], limit = 6): MapTrail[] {
  if (!hasPoint(trail)) return [];
  const here = trail as LatLng;
  const len = trail.length_miles;
  const rank = (lv?: string) => ["easy", "moderate", "hard"].indexOf((lv ?? "").toLowerCase());
  const myLevel = rank(trail.difficulty);
  const name = norm(trail.name);
  const near = table(trails).entries.filter(
    (e) => e.real && e.t !== trail && e.name !== name && e.t.trail_id !== trail.trail_id && haversineMi(here, e.t as LatLng) <= SUGGEST_RADIUS_MI,
  );
  const pick = (levelGap: number, lenFrac: number, minTol: number) =>
    near
      .filter((e) => {
        const lv = rank(e.t.difficulty);
        if (myLevel >= 0 ? lv < 0 || Math.abs(lv - myLevel) > levelGap : false) return false;
        if (typeof len === "number" && typeof e.t.length_miles === "number") {
          return Math.abs(e.t.length_miles - len) <= Math.max(minTol, len * lenFrac);
        }
        return false;
      })
      .map((e) => ({ t: e.t, d: haversineMi(here, e.t as LatLng) }))
      // Better trails first, closer ones breaking ties.
      .sort((a, b) => (b.t.trailblaze_score ?? -1) - (a.t.trailblaze_score ?? -1) || a.d - b.d)
      .map((x) => x.t);
  let out = pick(0, 0.4, 1.5);
  if (out.length < 3) out = pick(1, 0.7, 3);
  const seen = new Set<string>();
  return out
    .filter((t) => {
      const k = norm(t.name);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, limit);
}

const PLAIN_NAME = /\b(road|rd|route|county|cr|fr|fs|hwy|highway|bikeway|ditch|access|connector|spur|street)\b|\d{3,}/i;

/** Good, well spread trails (no roads or route numbers), best score first. Used for the Featured row and popular suggestions. */
export function pickFeatured(trails: MapTrail[], n = 12): MapTrail[] {
  const cells = new Map<string, number>();
  const seen = new Set<string>();
  const out: MapTrail[] = [];
  const pool = table(trails).entries.filter((e) => e.real && !PLAIN_NAME.test(e.t.name) && typeof e.t.length_miles === "number" && e.t.length_miles >= 1);
  for (const e of pool.sort((a, b) => byScore(a.t, b.t))) {
    if (seen.has(e.name) || (e.t.difficulty ?? "") === "unknown") continue;
    const cell = `${Math.round(e.t.lat! * 2)}:${Math.round(e.t.lng! * 2)}`;
    if ((cells.get(cell) ?? 0) >= 1) continue;
    cells.set(cell, 1);
    seen.add(e.name);
    out.push(e.t);
    if (out.length === n) break;
  }
  return out;
}

/** Popular trails for the suggestions row after a search that matched nothing: the featured picks, best first. */
export function topTrails(trails: MapTrail[], n = 6): MapTrail[] {
  return pickFeatured(trails, n);
}

// ---- helpers for the store -------------------------------------------------------------------

/** The trails of a named region box (a region card). */
export function inRegion(trails: MapTrail[], box: Bounds): MapTrail[] {
  return table(trails)
    .entries.filter((e) => e.real && inBounds(e.t as LatLng, box))
    .map((e) => e.t)
    .sort(byScore);
}
