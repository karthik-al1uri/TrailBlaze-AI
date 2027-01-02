"use client";

import { useMemo } from "react";
import { DifficultyBadge, Skeleton } from "@/components/ui";
import type { MapTrail } from "@/lib/api";
import { trailRef } from "@/lib/api";
import { pickFeatured } from "@/lib/search/engine";
import RoutePreview from "@/features/map/RoutePreview";
import { usePreviews } from "@/features/map/previews";
import { lengthText } from "@/features/trail/quality";
import { useAppStore } from "@/store/app";
import { useRowTouch } from "./useRowTouch";

/** How many cards the row shows. */
const SHOWN = 8;

function FeaturedCard({ trail, onOpen, preview }: { trail: MapTrail; onOpen: (t: MapTrail) => void; preview: React.ReactNode }) {
  const meta = [
    lengthText(trail),
    trail.nearby_city || null,
  ].filter(Boolean);
  return (
    <article
      data-testid="trail-card"
      className="relative flex h-full w-56 shrink-0 snap-start flex-col gap-2 rounded-lg border border-border bg-surface p-2 text-text hover:shadow-1"
    >
      <div className="relative">
        {preview}
      </div>
      <h4 className="truncate px-1 text-base font-semibold">
        <button
          type="button"
          title={trail.name}
          onClick={() => onOpen(trail)}
          className="block w-full truncate py-2.5 -my-2.5 text-left after:absolute after:inset-0 after:rounded-lg after:content-['']"
        >
          {trail.name}
        </button>
      </h4>
      <div className="flex min-w-0 items-center gap-2 px-1 pb-1">
        <span className="shrink-0"><DifficultyBadge difficulty={trail.difficulty} /></span>
        {meta.length > 0 && <p className="min-w-0 truncate text-sm text-muted">{meta.join(" · ")}</p>}
      </div>
    </article>
  );
}

/**
 * The home's "Featured trails" row. All the route pictures come from one batch request. Trails whose
 * route is known come first; a trail without a stored route still shows, with a plain "No route map yet".
 */
export default function FeaturedRow() {
  const trails = useAppStore((s) => s.trails);
  const cards = useAppStore((s) => s.featuredCards);
  const loading = useAppStore((s) => s.trailsLoad.state === "loading" && s.trails.length === 0 && s.featuredCards.length === 0);
  const hasDetail = useAppStore((s) => !!s.selectedTrail || !!s.detailPending);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const rowTouch = useRowTouch();
  // The small /featured/cards answer when there is one (it draws before the full list); else the same pick from the full list.
  const candidates = useMemo(() => (cards.length ? cards : pickFeatured(trails, 12)), [cards, trails]);
  const ids = useMemo(() => candidates.map((t) => t.trail_id).filter((x): x is string => !!x), [candidates]);
  // A shared trail link opens the trail first; the row loads its pictures when the home is on screen.
  const linked = typeof window !== "undefined" && /[?&]trail=/.test(window.location.search);
  const preview = usePreviews(ids, !hasDetail && !linked);

  const shown = useMemo(() => {
    const has = (t: MapTrail) => (t.trail_id ? preview(t.trail_id).state === "ok" : false);
    const known = candidates.filter(has);
    const rest = candidates.filter((t) => !has(t));
    return [...known, ...rest].slice(0, SHOWN);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, ids.map((id) => preview(id).state).join()]);

  return (
    <section aria-labelledby="featured-h" data-testid="featured">
      <h3 id="featured-h" className="px-3 text-sm font-semibold text-muted">Featured trails</h3>
      <ul className="mt-2 flex snap-x gap-3 overflow-x-auto px-3 pb-2" style={rowTouch} aria-label="Featured trails">
        {loading || candidates.length === 0
          ? Array.from({ length: 3 }).map((_, i) => (
              <li key={i} className="shrink-0" aria-hidden="true">
                <Skeleton className="h-44 w-56 rounded-lg" />
              </li>
            ))
          : shown.map((t) => (
              <li key={trailRef(t)} className="flex shrink-0">
                <FeaturedCard
                  trail={t}
                  onOpen={selectTrail}
                  preview={<RoutePreview preview={t.trail_id ? preview(t.trail_id) : { state: "none" }} name={t.name} className="h-24 w-full" />}
                />
              </li>
            ))}
      </ul>
    </section>
  );
}
