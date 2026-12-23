import type { MapTrail } from "@/lib/api";
import type { FitnessProfile } from "@/store/app";

export function matchesFitnessProfile(trail: MapTrail, profile: FitnessProfile): boolean {
  if (trail.length_miles && trail.length_miles > profile.max_distance_miles) return false;
  if (trail.elevation_gain_ft && trail.elevation_gain_ft > profile.max_elevation_gain_ft) return false;
  if (
    profile.preferred_surface !== "any" &&
    trail.surface &&
    !trail.surface.toLowerCase().includes(profile.preferred_surface)
  ) {
    return false;
  }
  return true;
}
