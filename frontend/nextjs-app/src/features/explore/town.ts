import type { MapTrail } from "@/lib/api";
import { formatTrailMeta } from "@/components/ui";
import { hasPoint } from "@/lib/search/engine";
import { loadedPlaceIndex } from "@/lib/search/places";

/** The closest town within 20 miles, once the place table is loaded (after the first search). */
export function townOf(t: MapTrail): string | undefined {
  const index = loadedPlaceIndex();
  if (!index || !hasPoint(t)) return undefined;
  return index.nearest(t.lat!, t.lng!, 20)?.name;
}

/** The card's meta line with the closest town, which is more exact than the region the record names. */
export function trailMeta(t: MapTrail): string {
  return formatTrailMeta(t, townOf(t));
}
