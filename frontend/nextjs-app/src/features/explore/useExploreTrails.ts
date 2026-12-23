"use client";

import { useMemo } from "react";
import type { MapTrail } from "@/lib/api";
import { hasRealPoint } from "@/lib/search/engine";
import { matchesFitnessProfile } from "@/features/me/fitness";
import { useAppStore } from "@/store/app";
import { sortTrails } from "./filters";

/**
 * What the current search shows. ExploreTab draws `list`, MapView draws `pins`; both come from
 * the one outcome in the store, so they cannot disagree. Nothing outside the outcome is ever
 * drawn, except suggestions the user asked to see on the map.
 */
export function useExploreTrails() {
  const trails = useAppStore((s) => s.trails);
  const outcome = useAppStore((s) => s.outcome);
  const suggestions = useAppStore((s) => s.suggestions);
  const suggestionsOnMap = useAppStore((s) => s.suggestionsOnMap);
  const sort = useAppStore((s) => s.sort);
  const profile = useAppStore((s) => s.fitnessProfile);
  const fitnessSet = useAppStore((s) => s.fitnessSet);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);

  /** Every result trail, before the fitness toggle. */
  const matched = useMemo<MapTrail[]>(() => (outcome?.kind === "list" ? outcome.trails : []), [outcome]);

  const fits = useMemo(() => {
    const m = new Map<MapTrail, boolean>();
    if (fitnessSet) matched.forEach((t) => m.set(t, matchesFitnessProfile(t, profile)));
    return m;
  }, [matched, fitnessSet, profile]);

  const list = useMemo(() => {
    const kept = fitnessOn ? matched.filter((t) => fits.get(t)) : matched;
    return sortTrails(kept, sort);
  }, [matched, fits, fitnessOn, sort]);

  const pins = useMemo<MapTrail[]>(() => {
    let base: MapTrail[] = [];
    if (outcome?.kind === "trail") base = outcome.onMap ? [outcome.trail] : [];
    else if (outcome?.kind === "which") base = outcome.candidates.map((c) => c.trail);
    else if (outcome?.kind === "list") base = list;
    if (suggestionsOnMap) base = [...base, ...suggestions.trails];
    const seen = new Set<MapTrail>();
    return base.filter((t) => {
      if (seen.has(t) || !hasRealPoint(t, trails)) return false;
      seen.add(t);
      return true;
    });
  }, [outcome, list, suggestionsOnMap, suggestions.trails, trails]);

  return { list, pins, fits, outcome, hiddenByFitness: matched.length - (fitnessOn ? list.length : matched.length) };
}
