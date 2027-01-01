// The rule-based query parser: turns "easy dog-friendly near Boulder under 5 mi" into filters.
// Pure and dependency free; the place table is passed in.

import { norm } from "./text.ts";
import type { Place, PlaceIndex } from "./places.ts";

export type Level = "easy" | "moderate" | "hard";
export type Feature = "waterfall";

export interface PlaceMention {
  /** The words the user typed for the place ("estes park"). */
  text: string;
  /** The matching table entry, or null when the table does not know it. */
  place: Place | null;
  /** Said with "near" or "in" (true) or just a town name among the other words (false). */
  explicit: boolean;
}

export interface ParsedQuery {
  raw: string;
  difficulties: Level[];
  dogs: boolean;
  /** Trails shorter than this many miles. */
  maxMiles: number | null;
  /** Trails longer than this many miles. */
  minMiles: number | null;
  features: Feature[];
  popular: boolean;
  nearMe: boolean;
  place: PlaceMention | null;
  /** What is left over: matched against trail names. */
  text: string;
}

/** Miles that "short" and "long" mean (the same cut-offs as the length chips). */
export const SHORT_MILES = 3;
export const LONG_MILES = 8;

const DIFFICULTY_WORDS: Record<string, Level> = {
  easy: "easy",
  easier: "easy",
  beginner: "easy",
  beginners: "easy",
  gentle: "easy",
  moderate: "moderate",
  medium: "moderate",
  intermediate: "moderate",
  hard: "hard",
  difficult: "hard",
  challenging: "hard",
  strenuous: "hard",
  expert: "hard",
};

const STOPWORDS = new Set([
  "trail", "trails", "hike", "hikes", "hiking", "walk", "walks", "route", "routes", "a", "an", "the",
  "for", "with", "my", "me", "that", "are", "is", "some", "find", "show", "and", "or", "please", "of",
  "friendly", "allowed", "allow", "good", "great", "nice", "to", "go",
]);

const NUM = String.raw`(\d+(?:\.\d+)?)`;
const UNIT = String.raw`(?:\s*(?:miles?|mi)\b)?`;
const UNDER = new RegExp(String.raw`\b(?:under|below|less than|shorter than|up to|no more than|max(?:imum)?)\s+${NUM}${UNIT}`);
const OVER = new RegExp(String.raw`\b(?:over|above|more than|longer than|at least|greater than)\s+${NUM}${UNIT}`);
const NEAR_ME = /\b(?:near me|nearby|close to me|around me|near here|close by|closest)\b/;
const DOGS = /\b(?:dogs?\s+(?:friendly|allowed|ok|okay|welcome)|dog[\s-]*friendly|pet[\s-]*friendly|with (?:my |a )?dogs?|dogs?)\b/;
const WATERFALL = /\b(?:waterfalls?|falls)\b/;
const POPULAR = /\b(?:popular|best|top|top rated|highly rated|favou?rite|favou?rites)\b/;
const SHORT = /\b(?:short|shorter)\b/;
const LONG = /\b(?:long|longer)\b/;
const CONNECTOR = /(?:^|\s)(?:near|in|around|by|at|close to|outside of|outside|from)\s+(.+)$/;

function take(s: string, re: RegExp): { rest: string; match: RegExpMatchArray | null } {
  const m = s.match(re);
  if (!m || m.index === undefined) return { rest: s, match: null };
  return { rest: `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`, match: m };
}

/** Split "tokens" into a place at the end or start (exact table names, longest first). */
function barePlace(words: string[], index: PlaceIndex): { place: Place; text: string; said: string } | null {
  for (let len = Math.min(4, words.length); len >= 1; len--) {
    const tail = words.slice(words.length - len).join(" ");
    const tailPlace = index.find(tail);
    if (tailPlace) return { place: tailPlace, text: words.slice(0, words.length - len).join(" "), said: tail };
    const head = words.slice(0, len).join(" ");
    const headPlace = index.find(head);
    if (headPlace) return { place: headPlace, text: words.slice(len).join(" "), said: head };
  }
  return null;
}

export function parseQuery(raw: string, index: PlaceIndex | null): ParsedQuery {
  const out: ParsedQuery = {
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
  };

  // Symbols and decimals are read before normalising turns them into spaces.
  let s = ` ${raw.toLowerCase().replace(/<=?/g, " under ").replace(/>=?/g, " over ")} `;

  let t = take(s, NEAR_ME);
  if (t.match) out.nearMe = true;
  s = t.rest;

  t = take(s, UNDER);
  if (t.match) out.maxMiles = Number(t.match[1]);
  s = t.rest;
  t = take(s, OVER);
  if (t.match) out.minMiles = Number(t.match[1]);
  s = t.rest;

  t = take(s, DOGS);
  if (t.match) out.dogs = true;
  s = t.rest;

  t = take(s, WATERFALL);
  if (t.match) out.features.push("waterfall");
  s = t.rest;

  t = take(s, POPULAR);
  if (t.match) out.popular = true;
  s = t.rest;

  if (out.maxMiles === null) {
    t = take(s, SHORT);
    if (t.match) out.maxMiles = SHORT_MILES;
    s = t.rest;
  }
  if (out.minMiles === null) {
    t = take(s, LONG);
    if (t.match) out.minMiles = LONG_MILES;
    s = t.rest;
  }

  const words = norm(s)
    .split(" ")
    .filter(Boolean)
    .filter((w) => {
      const level = DIFFICULTY_WORDS[w];
      if (level) {
        if (!out.difficulties.includes(level)) out.difficulties.push(level);
        return false;
      }
      return !STOPWORDS.has(w);
    });

  let rest = words.join(" ");
  const conn = rest.match(CONNECTOR);
  if (conn && index) {
    const said = conn[1].replace(/\s+(co|colorado)$/, "");
    const before = rest.slice(0, rest.length - conn[0].length).trim();
    out.place = { text: said, place: index.find(said, true), explicit: true };
    rest = before;
  } else if (conn && !index) {
    out.place = { text: conn[1], place: null, explicit: true };
    rest = rest.slice(0, rest.length - conn[0].length).trim();
  } else if (index && words.length > 0 && !out.nearMe) {
    const bare = barePlace(words, index);
    if (bare) {
      out.place = { text: bare.said, place: bare.place, explicit: false };
      rest = bare.text;
    }
  }
  out.text = rest.trim();
  return out;
}

/** True when the query asked for anything beyond a name. */
export function hasFilters(p: ParsedQuery): boolean {
  return (
    p.difficulties.length > 0 || p.dogs || p.maxMiles !== null || p.minMiles !== null ||
    p.features.length > 0 || p.popular
  );
}

export interface QueryTag {
  key: string;
  label: string;
}

const miles = (n: number) => `${Number.isInteger(n) ? n : n.toString()} mi`;

/** The applied filters as removable tags, in reading order. */
export function queryTags(p: ParsedQuery): QueryTag[] {
  const tags: QueryTag[] = [];
  for (const d of p.difficulties) tags.push({ key: `d:${d}`, label: d[0].toUpperCase() + d.slice(1) });
  if (p.dogs) tags.push({ key: "dogs", label: "Dogs allowed" });
  if (p.maxMiles !== null) tags.push({ key: "max", label: `Under ${miles(p.maxMiles)}` });
  if (p.minMiles !== null) tags.push({ key: "min", label: `Over ${miles(p.minMiles)}` });
  for (const f of p.features) tags.push({ key: `f:${f}`, label: "Waterfalls" });
  if (p.popular) tags.push({ key: "popular", label: "Popular" });
  if (p.nearMe) tags.push({ key: "nearme", label: "Near you" });
  if (p.place) tags.push({ key: "place", label: `Near ${p.place.place?.name ?? titleCase(p.place.text)}` });
  if (p.text) tags.push({ key: "text", label: `Named "${p.text}"` });
  return tags;
}

function titleCase(s: string): string {
  return s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** Canonical text for a parsed query (what the box shows after a tag is removed). */
export function queryText(p: ParsedQuery): string {
  const parts: string[] = [];
  parts.push(...p.difficulties);
  if (p.dogs) parts.push("dog-friendly");
  if (p.maxMiles !== null) parts.push(`under ${miles(p.maxMiles)}`);
  if (p.minMiles !== null) parts.push(`over ${miles(p.minMiles)}`);
  if (p.features.includes("waterfall")) parts.push("waterfalls");
  if (p.popular) parts.push("popular");
  if (p.text) parts.push(p.text);
  if (p.nearMe) parts.push("near me");
  else if (p.place) parts.push(`near ${p.place.place?.name ?? p.place.text}`);
  return parts.join(" ");
}

/** The parsed query without one tag (tag keys come from queryTags). */
export function withoutTag(p: ParsedQuery, key: string): ParsedQuery {
  const q: ParsedQuery = { ...p, difficulties: [...p.difficulties], features: [...p.features] };
  if (key.startsWith("d:")) q.difficulties = q.difficulties.filter((d) => d !== key.slice(2));
  else if (key === "dogs") q.dogs = false;
  else if (key === "max") q.maxMiles = null;
  else if (key === "min") q.minMiles = null;
  else if (key.startsWith("f:")) q.features = [];
  else if (key === "popular") q.popular = false;
  else if (key === "nearme") q.nearMe = false;
  else if (key === "place") q.place = null;
  else if (key === "text") q.text = "";
  return q;
}
