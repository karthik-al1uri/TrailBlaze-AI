import type { MapTrail } from "@/lib/api";

export type DifficultyKey = "easy" | "moderate" | "hard" | "unrated";
export type SortKey = "score" | "name" | "length";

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

export const DIFFICULTY_LABEL: Record<DifficultyKey, string> = {
  easy: "Easy",
  moderate: "Moderate",
  hard: "Hard",
  unrated: "Unrated",
};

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

/** Trails inside a drive-time polygon (a bounding box test first, then the exact ring test). */
export function filterByDrive(trails: MapTrail[], polygon: { coordinates: number[][][] } | null): MapTrail[] | null {
  const ring = polygon?.coordinates?.[0];
  if (!ring) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return trails.filter((t) => {
    if (typeof t.lat !== "number" || typeof t.lng !== "number") return false;
    if (t.lng < minX || t.lng > maxX || t.lat < minY || t.lat > maxY) return false;
    return pointInPolygon([t.lat, t.lng], ring);
  });
}

export function sortTrails(trails: MapTrail[], sort: SortKey): MapTrail[] {
  const out = [...trails];
  if (sort === "name") return out.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "length") {
    return out.sort((a, b) => (a.length_miles ?? Infinity) - (b.length_miles ?? Infinity) || a.name.localeCompare(b.name));
  }
  return out.sort((a, b) => (b.trailblaze_score ?? -1) - (a.trailblaze_score ?? -1) || a.name.localeCompare(b.name));
}
