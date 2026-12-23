"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { List, Map as MapIcon, X } from "lucide-react";
import { Button, EmptyState, ErrorState, LoadingStatus, Skeleton, TrailCard } from "@/components/ui";
import { trailRef } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { queryTags } from "@/lib/search/parse";
import { useAppStore } from "@/store/app";
import { useFavorites } from "@/features/saved/useFavorites";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import { SORT_OPTIONS, type SortKey } from "./filters";
import Home from "./Home";
import SearchBox from "./SearchBox";
import Suggestions from "./Suggestions";
import { trailMeta } from "./town";
import { clearSearch, pickCandidate, removeTag, submitSearch } from "./search";
import { useExploreTrails } from "./useExploreTrails";
import { useRowTouch } from "./useRowTouch";

/** Row height before it is measured: a 72px card plus 8px gap. */
const ROW_ESTIMATE = 80;
const OVERSCAN = 6;

/** Scroll position of the results, kept across tab switches (the detail slide-over keeps the list mounted). */
let lastScrollTop = 0;
/** The result `lastScrollTop` belongs to: a different one starts at the top. */
let lastOutcome: unknown = null;

/** An applied filter that can be removed: "Easy ✕". */
function FilterTag({ label, onRemove, testId }: { label: string; onRemove: () => void; testId: string }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove filter: ${label}`}
      data-testid={testId}
      className="inline-flex min-h-11 max-w-full shrink-0 items-center gap-1 rounded-sm border border-accent bg-accent-subtle px-3 text-sm font-semibold text-accent md:min-h-9"
    >
      <span className="truncate">{label}</span>
      <X className="size-4 shrink-0" aria-hidden="true" />
    </button>
  );
}

/** Phone only: results as a list (sheet raised) or the map (sheet lowered). */
function ViewToggle() {
  const snap = useAppStore((s) => s.sheetSnap);
  const setSheetSnap = useAppStore((s) => s.setSheetSnap);
  const map = snap === "peek";
  const base = "inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-sm text-sm font-semibold";
  return (
    <div role="group" aria-label="Results view" data-testid="view-toggle" className="flex gap-1 rounded-sm bg-surface-2 p-0.5 md:hidden">
      <button
        type="button"
        aria-pressed={!map}
        data-testid="view-list"
        onClick={() => setSheetSnap("full")}
        className={`${base} ${!map ? "bg-surface text-accent shadow-1" : "text-text"}`}
      >
        <List className="size-4" aria-hidden="true" /> List
      </button>
      <button
        type="button"
        aria-pressed={map}
        data-testid="view-map"
        onClick={() => setSheetSnap("peek")}
        className={`${base} ${map ? "bg-surface text-accent shadow-1" : "text-text"}`}
      >
        <MapIcon className="size-4" aria-hidden="true" /> Map
      </button>
    </div>
  );
}

function ResultHeader({ count }: { count: string }) {
  const outcome = useAppStore((s) => s.outcome);
  const searching = useAppStore((s) => s.searching);
  const sort = useAppStore((s) => s.sort);
  const setSort = useAppStore((s) => s.setSort);
  const approximate = useAppStore((s) => !!s.drive.polygon && s.drive.approximate);
  const rowTouch = useRowTouch();
  if (!outcome) return null;
  const tags = outcome.kind === "list" || outcome.kind === "none" ? queryTags(outcome.parsed).filter((t) => t.key !== "text" || outcome.kind === "list") : [];
  const scopeTag =
    outcome.kind === "list" && (outcome.scope === "region" || outcome.scope === "area" || outcome.scope === "drive") ? outcome.title : null;
  return (
    <div className="space-y-1" data-testid="result-header">
      <div className="flex items-start justify-between gap-2">
        <p role="status" data-testid="results-count" className="pt-0.5 text-sm text-muted">
          {searching ? "Searching…" : count}
        </p>
        {outcome.kind === "list" && (
          <label className="flex items-center gap-2 text-sm text-muted">
            Sort
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
              data-testid="explore-sort"
              className="h-11 rounded-sm border border-border-strong bg-surface px-2 text-sm text-text md:h-9"
            >
              {SORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {(tags.length > 0 || scopeTag) && (
        <div className="scrollbar-hide flex gap-2 overflow-x-auto" style={rowTouch} role="group" aria-label="Applied filters" data-testid="filter-row">
          {scopeTag && <FilterTag label={scopeTag} onRemove={clearSearch} testId="scope-chip" />}
          {tags.map((t) => (
            <FilterTag key={t.key} label={t.label} onRemove={() => removeTag(t.key)} testId={`tag-${t.key.replace(/[^a-z0-9]+/gi, "-")}`} />
          ))}
        </div>
      )}
      {approximate && outcome.kind === "list" && outcome.scope === "drive" && (
        <p className="rounded-sm bg-warning-subtle px-3 py-2 text-sm text-warning">
          Approximate area based on distance, not driving time.
        </p>
      )}
      <ViewToggle />
    </div>
  );
}

function AiPicks() {
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const weather = useAppStore((s) => s.weatherContext);
  const selected = useAppStore((s) => s.selectedTrail);
  const openTrailRef = useAppStore((s) => s.openTrailRef);
  const { isFavorite, toggle } = useFavorites();
  if (highlighted.length === 0) return null;
  const selectedRef = selected ? trailRef(selected) : null;
  return (
    <section aria-labelledby="explore-recs" className="border-b border-border px-3 py-2">
      <h3 id="explore-recs" className="text-sm font-semibold text-muted">AI recommendations</h3>
      {weather && <p className="mt-1 line-clamp-2 rounded-sm bg-accent-subtle px-3 py-2 text-sm text-text">{weather}</p>}
      <ul className="mt-2 space-y-2">
        {highlighted.map((t) => (
          <li key={`rec-${trailRef(t)}`}>
            <TrailCard
              trail={{ ...t, review_count: 0 }}
              selected={selectedRef === trailRef(t)}
              saved={isFavorite(t)}
              onSelect={() => openTrailRef(t)}
              onToggleSave={toggle}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A virtualized list of trail cards: a few DOM rows however long the result is. */
function ResultList({ scroller, preRef }: { scroller: HTMLDivElement | null; preRef: React.RefObject<HTMLDivElement | null> }) {
  const { list, fits } = useExploreTrails();
  const selected = useAppStore((s) => s.selectedTrail);
  const hovered = useAppStore((s) => s.hoveredRef);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const setHovered = useAppStore((s) => s.setHovered);
  const { isFavorite, toggle } = useFavorites();
  const selectedRef = selected ? trailRef(selected) : null;
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // Rows start below the notices above them, so tell the virtualizer where.
  useLayoutEffect(() => {
    const pre = preRef.current;
    if (!pre) return;
    const update = () => setScrollMargin(listRef.current?.offsetTop ?? 0);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(pre);
    return () => ro.disconnect();
  }, [scroller, preRef]);
  const virtualizer = useVirtualizer({
    count: list.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW_ESTIMATE,
    overscan: OVERSCAN,
    scrollMargin,
  });

  // A pin was hovered on the map: bring its row into view (nothing moves when it is already visible).
  useEffect(() => {
    if (!hovered) return;
    const i = list.findIndex((t) => trailRef(t) === hovered);
    if (i >= 0) virtualizer.scrollToIndex(i, { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hovered]);

  // Restore the scroll position when the list comes back (tab switch); a new result starts at the top.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!scroller || restored.current || list.length === 0) return;
    restored.current = true;
    scroller.scrollTop = lastScrollTop;
  }, [scroller, list.length]);

  return (
    <div ref={listRef}>
      {list.length > 0 && (
        <ul aria-label="Trails" data-testid="trail-list" className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((v) => {
            const t = list[v.index];
            if (!t) return null;
            const unfit = fits.get(t) === false;
            const ref = trailRef(t);
            return (
              <li
                key={v.key}
                ref={virtualizer.measureElement}
                data-index={v.index}
                aria-posinset={v.index + 1}
                aria-setsize={list.length}
                className="absolute left-0 top-0 w-full px-3 pb-2"
                style={{ transform: `translateY(${v.start - virtualizer.options.scrollMargin}px)` }}
              >
                <TrailCard
                  trail={t}
                  meta={trailMeta(t)}
                  selected={selectedRef === ref}
                  saved={isFavorite(t)}
                  subdued={unfit}
                  flag={unfit ? "Above your fitness level" : undefined}
                  highlighted={hovered === ref}
                  onHoverChange={(h) => setHovered(h ? ref : null)}
                  onSelect={selectTrail}
                  onToggleSave={toggle}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CountLine(outcomeKind: string, n: number): string {
  if (outcomeKind === "which") return `${n} trails share this name`;
  if (outcomeKind === "none") return "No matches";
  return `${n.toLocaleString()} ${n === 1 ? "trail" : "trails"}`;
}

export default function ExploreTab() {
  const trailsLoad = useAppStore((s) => s.trailsLoad);
  const trailCount = useAppStore((s) => s.trails.length);
  const retryTrails = useAppStore((s) => s.retryTrails);
  const outcome = useAppStore((s) => s.outcome);
  const selected = useAppStore((s) => s.selectedTrail);
  const fitnessSet = useAppStore((s) => s.fitnessSet);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);
  const updateFitness = useAppStore((s) => s.updateFitness);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const hovered = useAppStore((s) => s.hoveredRef);
  const setHovered = useAppStore((s) => s.setHovered);
  const { isFavorite, toggle } = useFavorites();
  const { list, hiddenByFitness } = useExploreTrails();
  const isDesktop = useIsDesktop();
  const sheetSnap = useAppStore((s) => s.sheetSnap);

  const loading = trailsLoad.state === "loading" && trailCount === 0;
  const failed = trailsLoad.state === "error" && trailCount === 0;
  const selectedRef = selected ? trailRef(selected) : null;

  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const preRef = useRef<HTMLDivElement>(null);

  // A new result starts at the top.
  useEffect(() => {
    if (lastOutcome === outcome) return;
    lastOutcome = outcome;
    lastScrollTop = 0;
    if (scroller) scroller.scrollTop = 0;
  }, [outcome, scroller]);

  const count =
    outcome?.kind === "list"
      ? CountLine("list", list.length)
      : outcome?.kind === "which"
        ? CountLine("which", outcome.candidates.length)
        : outcome?.kind === "trail"
          ? "1 trail"
          : outcome?.kind === "none"
            ? "No matches"
            : "";

  return (
    <div className="flex h-full flex-col">
      <h2 className="sr-only">Explore</h2>

      {/* Search and the result's header stay put; only what is below scrolls. */}
      <div className="min-w-0 shrink-0 space-y-1 px-3 pb-2" data-testid="explore-header">
        <SearchBox />
        {outcome && !failed && <ResultHeader count={count} />}
      </div>

      <div
        id="results"
        ref={setScroller}
        tabIndex={-1}
        onScroll={(e) => {
          lastScrollTop = e.currentTarget.scrollTop;
        }}
        // min-h-2: at peek the sheet leaves no room; a zero-height scroller would render no rows.
        // On a phone the content scrolls only when the sheet is at full; below that a drag moves the sheet.
        className={`relative min-h-2 flex-1 border-t border-border ${
          loading || failed ? "overflow-hidden" : sheetSnap === "full" ? "overflow-y-auto" : "touch-pan-x overflow-hidden md:touch-auto md:overflow-y-auto"
        }`}
      >
        <div ref={preRef}>
          {fitnessOn && outcome?.kind === "list" && hiddenByFitness > 0 && (
            <div className="flex items-center justify-between gap-2 px-4 py-2 text-sm text-muted">
              <span data-testid="fitness-hidden">{hiddenByFitness.toLocaleString()} trails hidden (above your fitness level)</span>
              <button type="button" onClick={() => updateFitness({ _filterOn: false })} className="min-h-11 shrink-0 font-semibold text-accent">
                Show all
              </button>
            </div>
          )}
          {fitnessSet && outcome?.kind === "list" && (
            <div className="px-3 pt-2">
              <button
                type="button"
                aria-pressed={fitnessOn}
                data-testid="fitness-toggle"
                onClick={() => updateFitness({ _filterOn: !fitnessOn })}
                className="inline-flex min-h-11 items-center rounded-sm border border-border bg-surface-2 px-3 text-sm text-text aria-pressed:border-accent aria-pressed:bg-accent-subtle aria-pressed:font-semibold aria-pressed:text-accent md:min-h-9"
              >
                Only trails that fit me
              </button>
            </div>
          )}
          <AiPicks />
          {loading && (
            <div className="space-y-2 px-3 py-2" data-testid="trail-list-loading">
              <LoadingStatus>{COPY.trailListLoading}</LoadingStatus>
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-18 w-full rounded-lg" />
              ))}
            </div>
          )}
          {failed && (
            <ErrorState
              title={trailsLoad.kind === "offline" ? COPY.trailListErrorTitle : COPY.trailListLoadFailedTitle}
              // The title already says "Can't reach TrailBlaze"; don't repeat it in the body.
              message={trailsLoad.kind === "offline" ? COPY.offlineHint : (trailsLoad.message ?? "")}
              onRetry={() => retryTrails?.()}
              className="px-4 pb-10 pt-4"
            />
          )}

          {!failed && !outcome && !loading && <Home />}

          {outcome?.kind === "list" && (
            <>
              <h3 data-testid="results-title" className="px-3 pt-2 text-base font-semibold text-text">{outcome.title}</h3>
              {list.length === 0 && (
                <EmptyState title="Nothing left to show" text="The fitness filter hides every trail in this result." action={<Button variant="secondary" onClick={() => updateFitness({ _filterOn: false })}>Show all</Button>} />
              )}
            </>
          )}

          {outcome?.kind === "trail" && (
            <section aria-labelledby="result-trail-h" className="space-y-2 px-3 py-2" data-testid="result-trail">
              <h3 id="result-trail-h" className="text-sm font-semibold text-muted">Your trail</h3>
              <TrailCard
                trail={outcome.trail}
                meta={trailMeta(outcome.trail)}
                selected={selectedRef === trailRef(outcome.trail)}
                saved={isFavorite(outcome.trail)}
                highlighted={hovered === trailRef(outcome.trail)}
                onHoverChange={(h) => setHovered(h ? trailRef(outcome.trail) : null)}
                onSelect={selectTrail}
                onToggleSave={toggle}
              />
              {!outcome.onMap && (
                <p className="text-sm text-muted" data-testid="not-on-map">
                  This trail has no exact map location yet, so it is not drawn on the map.
                </p>
              )}
            </section>
          )}

          {outcome?.kind === "which" && (
            <section aria-labelledby="which-h" className="px-3 py-2" data-testid="which-one">
              <h3 id="which-h" className="text-base font-semibold text-text">Which one?</h3>
              <p className="mt-0.5 text-sm text-muted">
                {outcome.candidates.length} trails match “{outcome.name}”. Pick the one you mean.
              </p>
              <ul className="mt-2 space-y-2">
                {outcome.candidates.map(({ trail: t, area }) => {
                  const ref = trailRef(t);
                  const bits = [area, typeof t.length_miles === "number" ? `${t.length_miles.toFixed(1)} mi` : "Length not listed"];
                  return (
                    <li key={ref}>
                      <TrailCard
                        trail={t}
                        meta={bits.join(" · ")}
                        saved={isFavorite(t)}
                        highlighted={hovered === ref}
                        onHoverChange={(h) => setHovered(h ? ref : null)}
                        onSelect={pickCandidate}
                        onToggleSave={toggle}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {outcome?.kind === "none" && (
            <section className="px-3 py-3" data-testid="no-match" aria-labelledby="no-match-h">
              <h3 id="no-match-h" className="text-base font-semibold text-text">No match</h3>
              <p className="mt-1 text-sm text-text" data-testid="no-match-message">{outcome.message}</p>
              {outcome.spellings.length > 0 && (
                <div className="mt-3" data-testid="spellings">
                  <p className="text-sm text-muted">Did you mean</p>
                  <ul className="mt-1 flex flex-wrap gap-2">
                    {outcome.spellings.map((s) => (
                      <li key={s}>
                        <button
                          type="button"
                          data-testid="spelling"
                          onClick={() => void submitSearch(s)}
                          className="inline-flex min-h-11 items-center rounded-sm border border-border-strong bg-surface px-3 text-sm font-semibold text-accent hover:bg-accent-subtle md:min-h-9"
                        >
                          {s}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
        </div>

        {!failed && outcome?.kind === "list" && <ResultList scroller={scroller} preRef={preRef} />}

        {outcome?.kind === "trail" && <Suggestions title="Suggested nearby" />}
        {outcome?.kind === "none" && !outcome.reason && <Suggestions title="Popular trails" />}
        {/* keeps the sheet's bottom padding on phones */}
        {outcome && !isDesktop && <div className="h-4" aria-hidden="true" />}
      </div>
    </div>
  );
}
