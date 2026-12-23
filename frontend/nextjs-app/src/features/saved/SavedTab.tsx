"use client";

import { useState } from "react";
import { Heart } from "lucide-react";
import TrailComparison from "@/components/TrailComparison";
import { Button, EmptyState, ErrorState, TrailCard } from "@/components/ui";
import { trailRef } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { MAX_COMPARE, useAppStore } from "@/store/app";
import { useFavorites } from "./useFavorites";
import { useSavedTrails } from "./useSavedTrails";

export default function SavedTab() {
  const { trails: saved, unresolved, removed, retry } = useSavedTrails();
  const loaded = useAppStore((s) => s.favoritesLoaded);
  const selected = useAppStore((s) => s.selectedTrail);
  const compare = useAppStore((s) => s.compareTrails);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const toggleCompare = useAppStore((s) => s.toggleCompare);
  const removeCompare = useAppStore((s) => s.removeCompare);
  const clearCompare = useAppStore((s) => s.clearCompare);
  const { toggle } = useFavorites();
  const [showCompare, setShowCompare] = useState(false);
  const selectedRef = selected ? trailRef(selected) : null;
  // Trails added to compare from their detail page may not be saved: list them too, so the selection can be managed.
  const savedRefs = new Set(saved.map(trailRef));
  const rows = [...saved, ...compare.filter((c) => !savedRefs.has(trailRef(c)))];
  const full = compare.length >= MAX_COMPARE;
  const ready = compare.length >= 2;

  return (
    <div className="h-full overflow-y-auto">
      <h2 className="px-4 pb-1 pt-3 text-lg font-semibold text-text">Saved</h2>
      {unresolved.length > 0 && (
        <ErrorState
          headingLevel={3}
          title={COPY.offlineTitle}
          message={`${unresolved.length === 1 ? "1 saved trail" : `${unresolved.length} saved trails`} can't be shown right now. ${COPY.offlineHint}`}
          onRetry={retry}
        />
      )}
      {removed.length > 0 && (
        <p className="px-4 pt-1 text-sm text-muted">
          {removed.length === 1 ? "1 saved trail is" : `${removed.length} saved trails are`} no longer in the trail database.
        </p>
      )}
      {loaded && rows.length === 0 && unresolved.length === 0 && removed.length === 0 && (
        <EmptyState icon={<Heart />} title="No saved trails yet" text="Tap ♡ on a trail to keep it here." />
      )}
      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4">
            <p className="text-sm text-muted">
              {full ? `You can compare up to ${MAX_COMPARE} trails.` : "Select 2 or 3 trails to compare."}
            </p>
            {compare.length > 0 && (
              <Button variant="ghost" size="sm" onClick={clearCompare} data-testid="saved-compare-clear" className="shrink-0">
                Clear selection
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={!ready}
              onClick={() => setShowCompare(true)}
              data-testid="saved-compare-button"
              className="shrink-0"
            >
              Compare ({compare.length})
            </Button>
          </div>
          <ul className="space-y-2 px-3 py-2" data-testid="saved-list">
            {rows.map((t) => {
              const ref = trailRef(t);
              const checked = compare.some((c) => trailRef(c) === ref);
              return (
                <li key={ref} className="flex items-center gap-1">
                  <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && full}
                      onChange={() => (checked ? removeCompare(ref) : toggleCompare(t))}
                      aria-label={`Select ${t.name} to compare`}
                      data-testid="saved-compare-toggle"
                      className="size-5 accent-accent"
                    />
                  </label>
                  <TrailCard
                    className="min-w-0 flex-1"
                    trail={t}
                    saved={savedRefs.has(ref)}
                    selected={selectedRef === ref}
                    onSelect={selectTrail}
                    onToggleSave={toggle}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}
      {showCompare && ready && (
        <div className="px-3 pb-4 pt-2">
          <TrailComparison trails={compare} onRemove={removeCompare} />
        </div>
      )}
    </div>
  );
}
