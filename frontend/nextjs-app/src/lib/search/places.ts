// The Colorado places table: towns, cities and a few well-known parks, from the US Census
// Gazetteer (see scripts/build-places.mjs). The data file is loaded on the first search, never
// with the first page.

import { allowedTypos, editDistance, norm, trigramSimilarity } from "./text.ts";
import { haversineMi } from "./geo.ts";

export interface Place {
  name: string;
  lat: number;
  lng: number;
}

export type PlaceRow = [string, number, number];

export interface PlaceIndex {
  places: Place[];
  /** The place with this name; `fuzzy` also accepts one typo in a name of 5 letters or more. */
  find(text: string, fuzzy?: boolean): Place | null;
  /** The closest place within `maxMi` miles of a point. */
  nearest(lat: number, lng: number, maxMi: number): Place | null;
  /** Up to `n` place names that are close in spelling to the text. */
  similar(text: string, n: number): string[];
}

/** "Boulder, CO", "boulder colorado" -> "boulder". */
export function placeKey(text: string): string {
  return norm(text).replace(/\s+(co|colorado)$/, "");
}

export function buildPlaceIndex(rows: PlaceRow[]): PlaceIndex {
  const places: Place[] = rows.map(([name, lat, lng]) => ({ name, lat, lng }));
  const byKey = new Map<string, Place>();
  for (const p of places) byKey.set(placeKey(p.name), p);
  const keys = [...byKey.keys()];
  return {
    places,
    find(text, fuzzy = false) {
      const k = placeKey(text);
      if (!k) return null;
      const hit = byKey.get(k);
      if (hit || !fuzzy || k.length < 5) return hit ?? null;
      let best: { key: string; d: number } | null = null;
      for (const key of keys) {
        if (Math.abs(key.length - k.length) > 1) continue;
        const d = editDistance(k, key, 1);
        if (d <= 1 && (!best || d < best.d)) best = { key, d };
      }
      return best ? (byKey.get(best.key) ?? null) : null;
    },
    nearest(lat, lng, maxMi) {
      let best: Place | null = null;
      let bestD = maxMi;
      for (const p of places) {
        const d = haversineMi({ lat, lng }, p);
        if (d <= bestD) {
          best = p;
          bestD = d;
        }
      }
      return best;
    },
    similar(text, n) {
      const k = placeKey(text);
      if (k.length < 3) return [];
      return keys
        .map((key) => {
          const typo = editDistance(k, key, allowedTypos(Math.max(k.length, key.length)) + 1);
          return { key, score: trigramSimilarity(k, key) + (typo <= 2 ? 0.3 : 0) };
        })
        .filter((x) => x.score >= 0.5)
        .sort((a, b) => b.score - a.score)
        .slice(0, n)
        .map((x) => byKey.get(x.key)!.name);
    },
  };
}

let loading: Promise<PlaceIndex> | null = null;
let loaded: PlaceIndex | null = null;

/** The table when it has been loaded already (after the first search), else null. */
export function loadedPlaceIndex(): PlaceIndex | null {
  return loaded;
}

/** Loads the table once (a separate chunk, so it is not part of the first page). */
export function loadPlaceIndex(): Promise<PlaceIndex> {
  loading ??= import("./data/co-places.json").then((m) => (loaded = buildPlaceIndex(m.default as PlaceRow[])));
  return loading;
}
