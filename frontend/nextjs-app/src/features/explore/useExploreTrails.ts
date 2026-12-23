"use client";

import { useMemo } from "react";
import type { MapTrail } from "@/lib/api";
import { matchesFitnessProfile } from "@/features/me/fitness";
import { useAppStore } from "@/store/app";
import { filterTrails, sortTrails } from "./filters";

/**
 * The filtered trail list. ExploreTab and MapView both call this, so the list
 * rows and the map points are the same set by construction.
 */
export function useExploreTrails() {
  const trails = useAppStore((s) => s.trails);
  const search = useAppStore((s) => s.search);
  const difficulties = useAppStore((s) => s.difficulties);
  const lengths = useAppStore((s) => s.lengths);
  const region = useAppStore((s) => s.region);
  const area = useAppStore((s) => s.area);
  const polygon = useAppStore((s) => s.drive.polygon);
  const sort = useAppStore((s) => s.sort);
  const profile = useAppStore((s) => s.fitnessProfile);
  const fitnessSet = useAppStore((s) => s.fitnessSet);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);

  /** Every filter except the fitness toggle. */
  const matched = useMemo(
    () => filterTrails(trails, { search, difficulties, lengths, region, area, polygon }),
    [trails, search, difficulties, lengths, region, area, polygon],
  );

  const fits = useMemo(() => {
    const m = new Map<MapTrail, boolean>();
    if (fitnessSet) matched.forEach((t) => m.set(t, matchesFitnessProfile(t, profile)));
    return m;
  }, [matched, fitnessSet, profile]);

  const shown = useMemo(() => {
    const list = fitnessOn ? matched.filter((t) => fits.get(t)) : matched;
    return sortTrails(list, sort);
  }, [matched, fits, fitnessOn, sort]);

  return { shown, fits, hiddenByFitness: matched.length - (fitnessOn ? shown.length : matched.length) };
}
