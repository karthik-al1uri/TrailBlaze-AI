"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search, Car, Dices, X } from "lucide-react";
import ConditionsFeed from "@/components/ConditionsFeed";
import { Button, Chip, EmptyState, ErrorState, LoadingStatus, Skeleton, TrailCard } from "@/components/ui";
import { fetchSurpriseTrail, fetchTrailById, looksLikeTrailId, trailRef } from "@/lib/api";
import { dataOr } from "@/lib/apiFetch";
import { COPY } from "@/lib/copy";
import { COLORADO_BOUNDS, REGION_BOUNDS, useAppStore } from "@/store/app";
import { useFavorites } from "@/features/saved/useFavorites";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import { DIFFICULTY_OPTIONS, LENGTH_OPTIONS, SORT_OPTIONS, type SortKey } from "./filters";
import { useDriveTime } from "./useDriveTime";
import { useExploreTrails } from "./useExploreTrails";

const DRIVE_OPTIONS = [
  { label: "30 min", value: 30 },
  { label: "1 hr", value: 60 },
  { label: "1.5 hr", value: 90 },
  { label: "2 hr", value: 120 },
];
const FIELD = "h-11 w-full rounded-sm border border-border-strong bg-surface px-3 text-base text-text placeholder:text-muted";
/** Row height before it is measured: a 72px card plus 8px gap. */
const ROW_ESTIMATE = 80;
const OVERSCAN = 6;

/** Scroll position of the results, kept across tab switches (the detail slide-over keeps the list mounted). */
let lastScrollTop = 0;
/** First visible row and how far into it the list is scrolled; restores the same row after a remount even when row sizes are re-estimated. */
let anchor: { index: number; offset: number } | null = null;

function SearchBox() {
  const search = useAppStore((s) => s.search);
  const setSearch = useAppStore((s) => s.setSearch);
  const [text, setText] = useState(search);
  /** The last value this box wrote to (or read from) the store. */
  const synced = useRef(search);

  // Something else changed the store (Clear filters): follow it.
  useEffect(() => {
    if (search !== synced.current) {
      synced.current = search;
      setText(search);
    }
  }, [search]);

  // Debounce typing by 200 ms.
  useEffect(() => {
    if (text === synced.current) return;
    const id = setTimeout(() => {
      synced.current = text;
      setSearch(text);
    }, 200);
    return () => clearTimeout(id);
  }, [text, setSearch]);

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
      <input
        type="search"
        placeholder="Search trails, regions, towns..."
        aria-label="Search trails"
        data-testid="explore-search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        className={`${FIELD} pl-9`}
      />
    </div>
  );
}

/** An applied filter that can be removed: "Within 60 min of Denver ✕". */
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

function ExploreMore() {
  const region = useAppStore((s) => s.region);
  const difficulties = useAppStore((s) => s.difficulties);
  const isDesktop = useIsDesktop();
  const [surpriseLoading, setSurpriseLoading] = useState(false);
  const drive = useDriveTime();
  const sheetSnap = useAppStore((s) => s.sheetSnap);
  const tagCount = useAppStore((s) => (s.area ? 1 : 0) + (s.drive.polygon ? 1 : 0) + (s.region ? 1 : 0));
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const prevTags = useRef(tagCount);

  // The extras yield to the results on a phone: they close when a filter tag appears (the tag row
  // takes height) and whenever the sheet is not at full, so the list never drops below ~2 cards.
  useEffect(() => {
    const grew = tagCount > prevTags.current;
    prevTags.current = tagCount;
    if (isDesktop || !detailsRef.current?.open) return;
    if (grew || sheetSnap !== "full") detailsRef.current.open = false;
  }, [tagCount, sheetSnap, isDesktop]);

  function toggleRegion(r: string) {
    const s = useAppStore.getState();
    if (s.region === r) {
      s.setRegion(null);
      s.setMapBounds(COLORADO_BOUNDS);
    } else {
      s.setRegion(r);
      s.setMapBounds(REGION_BOUNDS[r]);
    }
  }

  async function surprise() {
    setSurpriseLoading(true);
    const only = difficulties.length === 1 && difficulties[0] !== "unrated" ? difficulties[0] : undefined;
    const result = dataOr(await fetchSurpriseTrail(only), null);
    if (result?.trail) {
      const s = useAppStore.getState();
      s.setHighlighted([result.trail], result.tagline);
      s.openTrailRef(result.trail);
    }
    setSurpriseLoading(false);
  }

  function openCondition(ref: string) {
    const s = useAppStore.getState();
    if (looksLikeTrailId(ref)) {
      fetchTrailById(ref).then((res) =>
        useAppStore.getState().selectTrail(dataOr(res, null) ?? { trail_id: ref, name: ref, review_count: 0 }),
      );
    } else {
      s.openTrailRef({ name: ref });
    }
  }

  return (
    // The wrapper caps the open section at half the tab and scrolls it; the list keeps the rest.
    <div className="max-h-2/5 shrink-0 overflow-y-auto border-t border-border bg-surface">
    <details
      ref={detailsRef}
      data-testid="explore-more"
      onToggle={(e) => {
        // The sheet only scrolls at full, so opening the extras on a phone raises it.
        if (e.currentTarget.open && !isDesktop) useAppStore.getState().setSheetSnap("full");
      }}
    >
      <summary className="sticky top-0 flex min-h-11 cursor-pointer items-center bg-surface px-4 text-sm font-semibold text-text">
        Explore more
      </summary>
      <div className="space-y-4 px-4 pb-4">
        <Button variant="secondary" onClick={surprise} loading={surpriseLoading} className="w-full">
          <Dices className="size-4" aria-hidden="true" />
          {surpriseLoading ? "Finding a gem..." : "Surprise me"}
        </Button>

        <section aria-labelledby="explore-drive">
          <h3 id="explore-drive" className="flex items-center gap-1 text-sm font-semibold text-muted">
            <Car className="size-4" aria-hidden="true" /> Within drive time
          </h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {DRIVE_OPTIONS.map((o) => (
              <Chip key={o.value} selected={drive.minutes === o.value} onClick={() => drive.setMinutes(o.value)}>
                {o.label}
              </Chip>
            ))}
          </div>
          <input
            type="text"
            placeholder="e.g. Denver, CO"
            aria-label="Town or address to drive from"
            data-testid="drive-address"
            value={drive.address}
            onChange={(e) => drive.setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void drive.search();
            }}
            className={`${FIELD} mt-2`}
          />
          {drive.error && (
            <p role="alert" data-testid="drive-error" className="mt-1 text-sm text-danger">
              {drive.error}
            </p>
          )}
          <div className="mt-2 flex gap-2">
            <Button
              onClick={() => void drive.search()}
              loading={drive.loading}
              disabled={!drive.address.trim()}
              data-testid="drive-submit"
              className="flex-1"
            >
              Show trails
            </Button>
            {drive.polygon && (
              <Button variant="secondary" onClick={drive.clear}>
                Clear
              </Button>
            )}
          </div>
          {drive.polygon && drive.approximate && (
            <p className="mt-2 rounded-sm bg-warning-subtle px-3 py-2 text-sm text-warning">
              Approximate area based on distance, not driving time.
            </p>
          )}
        </section>

        <section aria-labelledby="explore-regions">
          <h3 id="explore-regions" className="text-sm font-semibold text-muted">Regions</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {Object.keys(REGION_BOUNDS).map((r) => (
              <Chip key={r} selected={region === r} onClick={() => toggleRegion(r)}>
                {r}
              </Chip>
            ))}
          </div>
        </section>

        <section aria-labelledby="explore-conditions">
          <h3 id="explore-conditions" className="text-sm font-semibold text-muted">Recent conditions</h3>
          <div className="mt-2">
            <ConditionsFeed onTrailClick={openCondition} />
          </div>
        </section>
      </div>
    </details>
    </div>
  );
}

export default function ExploreTab() {
  const trailsLoad = useAppStore((s) => s.trailsLoad);
  const trailCount = useAppStore((s) => s.trails.length);
  const retryTrails = useAppStore((s) => s.retryTrails);
  const difficulties = useAppStore((s) => s.difficulties);
  const lengths = useAppStore((s) => s.lengths);
  const sort = useAppStore((s) => s.sort);
  const region = useAppStore((s) => s.region);
  const area = useAppStore((s) => s.area);
  const drive = useAppStore((s) => s.drive);
  const search = useAppStore((s) => s.search);
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const weather = useAppStore((s) => s.weatherContext);
  const selected = useAppStore((s) => s.selectedTrail);
  const fitnessSet = useAppStore((s) => s.fitnessSet);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);
  const toggleDifficulty = useAppStore((s) => s.toggleDifficulty);
  const toggleLength = useAppStore((s) => s.toggleLength);
  const setSort = useAppStore((s) => s.setSort);
  const setRegion = useAppStore((s) => s.setRegion);
  const clearFilters = useAppStore((s) => s.clearFilters);
  const clearArea = useAppStore((s) => s.clearArea);
  const clearDrive = useAppStore((s) => s.clearDrive);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const openTrailRef = useAppStore((s) => s.openTrailRef);
  const updateFitness = useAppStore((s) => s.updateFitness);
  const { isFavorite, toggle } = useFavorites();
  const { shown, fits, hiddenByFitness } = useExploreTrails();

  const loading = trailsLoad.state === "loading" && trailCount === 0;
  const failed = trailsLoad.state === "error" && trailCount === 0;
  const selectedRef = selected ? trailRef(selected) : null;
  const countText = loading
    ? COPY.trailListLoading
    : `${shown.length.toLocaleString()} ${shown.length === 1 ? "trail" : "trails"}`;

  // --- virtualized results ---
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  // Rows start below the notices (AI picks, hidden-by-fitness), so tell the virtualizer where.
  useLayoutEffect(() => {
    const pre = preRef.current;
    if (!pre) return;
    const update = () => setScrollMargin(listRef.current?.offsetTop ?? 0);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(pre);
    return () => ro.disconnect();
  }, [scroller]);
  const virtualizer = useVirtualizer({
    count: shown.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW_ESTIMATE,
    overscan: OVERSCAN,
    scrollMargin,
  });

  // Restore the scroll position when the list comes back (tab switch); jump to the top when a filter changes.
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!scroller || restored.current || shown.length === 0) return;
    restored.current = true;
    if (anchor && anchor.index < shown.length) {
      const start = virtualizer.getOffsetForIndex(anchor.index, "start")?.[0];
      scroller.scrollTop = start !== undefined ? start + anchor.offset : lastScrollTop;
    } else {
      scroller.scrollTop = lastScrollTop;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scroller, shown.length]);
  // Opening a trail remembers the first visible row; Back puts that row at the top again.
  const hasDetail = !!selected;
  const openAnchor = useRef<{ index: number; offset: number } | null>(null);
  const hadDetail = useRef(false);
  useLayoutEffect(() => {
    if (hasDetail && !hadDetail.current) openAnchor.current = anchor ? { ...anchor } : null;
    if (!hasDetail && hadDetail.current && scroller && openAnchor.current) {
      const a = openAnchor.current;
      const start = a.index < shown.length ? virtualizer.getOffsetForIndex(a.index, "start")?.[0] : undefined;
      if (start !== undefined && Math.abs(scroller.scrollTop - (start + a.offset)) > 1) scroller.scrollTop = start + a.offset;
    }
    hadDetail.current = hasDetail;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDetail]);
  const filterSig = [
    search, difficulties.join(), lengths.join(), region, area?.length ?? "-", drive.polygon ? drive.appliedMinutes + drive.place : "-", sort, fitnessOn,
  ].join("|");
  const prevSig = useRef(filterSig);
  useEffect(() => {
    if (prevSig.current === filterSig) return;
    prevSig.current = filterSig;
    if (scroller) scroller.scrollTop = 0;
    lastScrollTop = 0;
    anchor = null;
  }, [filterSig, scroller]);

  const driveLabel = drive.polygon ? `Within ${drive.appliedMinutes} min of ${drive.place || "your location"}` : null;
  const showHighlighted = highlighted.length > 0 && !area;

  return (
    <div className="flex h-full flex-col">
      <h2 className="sr-only">Explore</h2>

      {/* Search, chips and count stay put; only the results below scroll. */}
      <div className="min-w-0 shrink-0 space-y-1 px-3 pb-1" data-testid="explore-header">
        <SearchBox />
        {/* Count first so the peek sheet (handle, search, count) shows it; Sort sits on the same line. */}
        {/* No count or Sort while the list failed to load: the error below says it all. */}
        {!failed && (
        <div className="flex items-start justify-between gap-2">
          <p role="status" data-testid="results-count" className="pt-0.5 text-sm text-muted">
            {countText}
          </p>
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
        </div>
        )}
        {/* One scrollable row of chips (no wrapping), so results get the room. */}
        <div
          className="scrollbar-hide flex gap-2 overflow-x-auto"
          role="group"
          aria-label="Filters"
          data-testid="filter-row"
        >
          {/* Applied filters lead the row so they never cost the results an extra line. */}
          {driveLabel && <FilterTag label={driveLabel} onRemove={clearDrive} testId="drive-chip" />}
          {area && <FilterTag label={`In this area: ${shown.length.toLocaleString()} trails`} onRemove={clearArea} testId="area-chip" />}
          {region && <FilterTag label={`Region: ${region}`} onRemove={() => setRegion(null)} testId="region-chip" />}
          {DIFFICULTY_OPTIONS.map((o) => (
            <Chip
              key={o.value}
              selected={difficulties.includes(o.value)}
              onClick={() => toggleDifficulty(o.value)}
              data-testid={`filter-chip-${o.value}`}
              className="shrink-0"
            >
              {o.label}
            </Chip>
          ))}
          {LENGTH_OPTIONS.map((o) => (
            <Chip
              key={o.value}
              selected={lengths.includes(o.value)}
              onClick={() => toggleLength(o.value)}
              data-testid={`filter-chip-${o.value}`}
              className="shrink-0"
            >
              {o.label}
            </Chip>
          ))}
          {fitnessSet && (
            <Chip
              selected={fitnessOn}
              onClick={() => updateFitness({ _filterOn: !fitnessOn })}
              data-testid="fitness-toggle"
              className="shrink-0"
            >
              Only trails that fit me
            </Chip>
          )}
        </div>
      </div>

      <div
        id="results"
        ref={setScroller}
        tabIndex={-1}
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          lastScrollTop = top;
          const first = virtualizer.getVirtualItems().find((v) => v.end > top);
          if (first) anchor = { index: first.index, offset: top - first.start };
        }}
        // min-h-2: at peek the sheet leaves no room; a zero-height scroller would render no rows.
        className={`relative min-h-2 flex-1 border-t border-border ${loading || failed ? "overflow-hidden" : "overflow-y-auto"}`}
      >
        <div ref={preRef}>
        {fitnessOn && hiddenByFitness > 0 && (
          <div className="flex items-center justify-between gap-2 px-4 py-2 text-sm text-muted">
            <span data-testid="fitness-hidden">{hiddenByFitness.toLocaleString()} trails hidden (above your fitness level)</span>
            <button type="button" onClick={() => updateFitness({ _filterOn: false })} className="min-h-11 shrink-0 font-semibold text-accent">
              Show all
            </button>
          </div>
        )}

        {showHighlighted && (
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
        )}

        {loading && (
          <div className="space-y-2 px-3 py-2" data-testid="trail-list-loading">
            <LoadingStatus>{COPY.trailListLoading}</LoadingStatus>
            {Array.from({ length: 8 }).map((_, i) => (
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
        {!loading && !failed && shown.length === 0 && (
          <EmptyState
            title="No trails match these filters"
            text="Try a different search or clear the filters."
            action={<Button variant="secondary" onClick={clearFilters}>Clear filters</Button>}
          />
        )}

        </div>

        <div ref={listRef}>
          {shown.length > 0 && (
            <ul
              aria-label="Trails"
              data-testid="trail-list"
              className="relative w-full"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((v) => {
                const t = shown[v.index];
                if (!t) return null;
                const unfit = fits.get(t) === false;
                return (
                  <li
                    key={v.key}
                    ref={virtualizer.measureElement}
                    data-index={v.index}
                    aria-posinset={v.index + 1}
                    aria-setsize={shown.length}
                    className="absolute left-0 top-0 w-full px-3 pb-2"
                    style={{ transform: `translateY(${v.start - virtualizer.options.scrollMargin}px)` }}
                  >
                    <TrailCard
                      trail={t}
                      selected={selectedRef === trailRef(t)}
                      saved={isFavorite(t)}
                      subdued={unfit}
                      flag={unfit ? "Above your fitness level" : undefined}
                      onSelect={selectTrail}
                      onToggleSave={toggle}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <ExploreMore />
    </div>
  );
}
