"use client";

import { useMemo } from "react";
import type { MapTrail } from "@/lib/api";
import { hasRealPoint } from "@/lib/search/engine";
import { matchesFitnessProfile } from "@/features/me/fitness";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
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
  const view = useAppStore((s) => s.viewBounds);
  const moved = useAppStore((s) => s.mapMoved);
  const isDesktop = useIsDesktop();

  /** Every result trail, before the fitness toggle. */
  const matched = useMemo<MapTrail[]>(() => (outcome?.kind === "list" ? outcome.trails : []), [outcome]);

  const fits = useMemo(() => {
    const m = new Map<MapTrail, boolean>();
    if (fitnessSet) matched.forEach((t) => m.set(t, matchesFitnessProfile(t, profile)));
    return m;
  }, [matched, fitnessSet, profile]);

  /** Everything the search found (after the fitness toggle), sorted: what the map draws. */
  const all = useMemo(() => {
    const kept = fitnessOn ? matched.filter((t) => fits.get(t)) : matched;
    return sortTrails(kept, sort);
  }, [matched, fits, fitnessOn, sort]);

  // On a phone the sheet follows the map: once the user drags or zooms it, the list is what is in view.
  const follow = !isDesktop && moved && !!view && outcome?.kind === "list";
  const list = useMemo(() => {
    if (!follow || !view) return all;
    const [[s, w], [n, e]] = view;
    return all.filter((t) => typeof t.lat === "number" && typeof t.lng === "number" && t.lat >= s && t.lat <= n && t.lng >= w && t.lng <= e);
  }, [all, follow, view]);

  const pins = useMemo<MapTrail[]>(() => {
    let base: MapTrail[] = [];
    if (outcome?.kind === "trail") base = outcome.onMap ? [outcome.trail] : [];
    else if (outcome?.kind === "which") base = outcome.candidates.map((c) => c.trail);
    else if (outcome?.kind === "list") base = all;
    if (suggestionsOnMap) base = [...base, ...suggestions.trails];
    const seen = new Set<MapTrail>();
    return base.filter((t) => {
      if (seen.has(t) || !hasRealPoint(t, trails)) return false;
      seen.add(t);
      return true;
    });
  }, [outcome, all, suggestionsOnMap, suggestions.trails, trails]);

  return { list, pins, fits, outcome, hiddenByFitness: matched.length - (fitnessOn ? all.length : matched.length), followsMap: follow };
}
