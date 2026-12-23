import { trailRef, type MapTrail } from "@/lib/api";

export type DifficultyKey = "easy" | "moderate" | "hard" | "unrated";
export type LengthBucket = "short" | "medium" | "long";
export type SortKey = "score" | "name" | "length";

export const DIFFICULTY_OPTIONS: Array<{ value: DifficultyKey; label: string }> = [
  { value: "easy", label: "Easy" },
  { value: "moderate", label: "Moderate" },
  { value: "hard", label: "Hard" },
  { value: "unrated", label: "Unrated" },
];

export const LENGTH_OPTIONS: Array<{ value: LengthBucket; label: string }> = [
  { value: "short", label: "< 3 mi" },
  { value: "medium", label: "3–8 mi" },
  { value: "long", label: "> 8 mi" },
];

export const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "score", label: "Top score" },
  { value: "name", label: "Name" },
  { value: "length", label: "Length" },
];

/** Any difficulty that is not easy, moderate or hard (the backend sends "unknown") is Unrated. */
export function difficultyKey(d?: string | null): DifficultyKey {
  const v = (d ?? "").trim().toLowerCase();
  return v === "easy" || v === "moderate" || v === "hard" ? v : "unrated";
}

export function lengthBucket(miles?: number | null): LengthBucket | null {
  if (typeof miles !== "number" || Number.isNaN(miles)) return null;
  if (miles < 3) return "short";
  return miles <= 8 ? "medium" : "long";
}

/** Ray casting; polygon points are [lng, lat], the point is [lat, lng]. */
export function pointInPolygon(point: [number, number], polygon: number[][]): boolean {
  const [y, x] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0], yi = polygon[i][1];
    const xj = polygon[j][0], yj = polygon[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface TrailFilters {
  /** Already debounced. */
  search: string;
  difficulties: DifficultyKey[];
  lengths: LengthBucket[];
  region: string | null;
  /** trailRefs of the trails in a clicked map cluster. */
  area: string[] | null;
  polygon: { coordinates: number[][][] } | null;
}

const haystacks = new WeakMap<MapTrail, string>();
function haystack(t: MapTrail): string {
  let h = haystacks.get(t);
  if (h === undefined) {
    h = [t.name, t.region, t.nearby_city, t.location].filter(Boolean).join("\n").toLowerCase();
    haystacks.set(t, h);
  }
  return h;
}

/**
 * The one filter pipeline. The Explore list and the map both draw its result, so
 * they can never disagree. (The fitness toggle is applied after this, in useExploreTrails.)
 */
export function filterTrails(trails: MapTrail[], f: TrailFilters): MapTrail[] {
  const q = f.search.trim().toLowerCase();
  const diff = f.difficulties.length ? new Set<string>(f.difficulties) : null;
  const len = f.lengths.length ? new Set<string>(f.lengths) : null;
  const area = f.area ? new Set(f.area) : null;
  const ring = f.polygon?.coordinates?.[0] ?? null;
  let bbox: [number, number, number, number] | null = null; // minLng, minLat, maxLng, maxLat
  if (ring) {
    bbox = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of ring) {
      if (x < bbox[0]) bbox[0] = x;
      if (y < bbox[1]) bbox[1] = y;
      if (x > bbox[2]) bbox[2] = x;
      if (y > bbox[3]) bbox[3] = y;
    }
  }

  return trails.filter((t) => {
    if (diff && !diff.has(difficultyKey(t.difficulty))) return false;
    if (len) {
      const b = lengthBucket(t.length_miles);
      if (!b || !len.has(b)) return false;
    }
    if (f.region && t.region !== f.region) return false;
    if (area && !area.has(trailRef(t))) return false;
    if (q && !haystack(t).includes(q)) return false;
    if (ring && bbox) {
      if (typeof t.lat !== "number" || typeof t.lng !== "number") return false;
      if (t.lng < bbox[0] || t.lng > bbox[2] || t.lat < bbox[1] || t.lat > bbox[3]) return false;
      if (!pointInPolygon([t.lat, t.lng], ring)) return false;
    }
    return true;
  });
}

/** Trails inside a drive-time polygon (used by tests and callers that only need that step). */
export function filterByDrive(trails: MapTrail[], polygon: { coordinates: number[][][] } | null): MapTrail[] | null {
  if (!polygon || !polygon.coordinates) return null;
  return filterTrails(trails, { search: "", difficulties: [], lengths: [], region: null, area: null, polygon });
}

export function sortTrails(trails: MapTrail[], sort: SortKey): MapTrail[] {
  const out = [...trails];
  if (sort === "name") return out.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "length") {
    return out.sort((a, b) => (a.length_miles ?? Infinity) - (b.length_miles ?? Infinity) || a.name.localeCompare(b.name));
  }
  return out.sort((a, b) => (b.trailblaze_score ?? -1) - (a.trailblaze_score ?? -1) || a.name.localeCompare(b.name));
}
