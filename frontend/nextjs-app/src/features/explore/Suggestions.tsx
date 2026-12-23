"use client";

import { MapPinned } from "lucide-react";
import { Button, Skeleton, TrailCard } from "@/components/ui";
import { trailRef } from "@/lib/api";
import { useFavorites } from "@/features/saved/useFavorites";
import { hasRealPoint } from "@/lib/search/engine";
import { useAppStore } from "@/store/app";
import { boundsOf } from "./search";
import { useRowTouch } from "./useRowTouch";
import { trailMeta } from "./town";

/**
 * The suggestions, kept apart from the result: "Suggested nearby" under a specific trail, "Popular
 * trails" after a search that matched nothing. They load after the result, and are drawn on the map
 * only when the user taps "Show suggestions on map".
 */
export default function Suggestions({ title }: { title: string }) {
  const suggestions = useAppStore((s) => s.suggestions);
  const outcome = useAppStore((s) => s.outcome);
  const onMap = useAppStore((s) => s.suggestionsOnMap);
  const hovered = useAppStore((s) => s.hoveredRef);
  const selected = useAppStore((s) => s.selectedTrail);
  const trails = useAppStore((s) => s.trails);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const setHovered = useAppStore((s) => s.setHovered);
  const { isFavorite, toggle } = useFavorites();
  const rowTouch = useRowTouch();

  if (suggestions.state === "idle") return null;
  const list = suggestions.trails;
  const selectedRef = selected ? trailRef(selected) : null;

  function toggleOnMap() {
    const s = useAppStore.getState();
    const next = !s.suggestionsOnMap;
    s.setSuggestionsOnMap(next);
    if (!next) return;
    const base = outcome?.kind === "trail" ? [outcome.trail] : [];
    const box = boundsOf([...base, ...list].filter((t) => hasRealPoint(t, trails)));
    if (box) s.flyTo(box);
  }

  return (
    <section aria-labelledby="suggestions-h" data-testid="suggestions" className="border-t border-border px-3 py-3">
      <h3 id="suggestions-h" className="text-sm font-semibold text-muted">{title}</h3>
      {suggestions.state === "loading" ? (
        <div className="mt-2 flex gap-2 overflow-hidden md:flex-col" data-testid="suggestions-loading" aria-busy="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-18 w-72 shrink-0 rounded-lg md:w-full" />
          ))}
        </div>
      ) : list.length === 0 ? (
        <p className="mt-2 text-sm text-muted" data-testid="suggestions-empty">
          No similar trails found within 15 miles.
        </p>
      ) : (
        <>
          <ul className="scrollbar-hide mt-2 flex snap-x gap-2 overflow-x-auto md:flex-col md:overflow-visible" style={rowTouch} data-testid="suggestions-list">
            {list.map((t) => (
              <li key={trailRef(t)} className="w-72 shrink-0 snap-start md:w-auto">
                <TrailCard
                  trail={t}
                  meta={trailMeta(t)}
                  selected={selectedRef === trailRef(t)}
                  saved={isFavorite(t)}
                  highlighted={hovered === trailRef(t)}
                  onHoverChange={(h) => setHovered(h ? trailRef(t) : null)}
                  onSelect={selectTrail}
                  onToggleSave={toggle}
                />
              </li>
            ))}
          </ul>
          <Button variant="secondary" onClick={toggleOnMap} aria-pressed={onMap} data-testid="suggestions-on-map" className="mt-2 w-full">
            <MapPinned className="size-4" aria-hidden="true" />
            {onMap ? "Hide suggestions on map" : "Show suggestions on map"}
          </Button>
        </>
      )}
    </section>
  );
}
