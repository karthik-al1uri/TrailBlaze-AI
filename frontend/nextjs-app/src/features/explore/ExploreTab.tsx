"use client";

import { useMemo, useState } from "react";
import { Search, Car, Dices } from "lucide-react";
import ConditionsFeed from "@/components/ConditionsFeed";
import { Button, Chip, EmptyState, ErrorState, LoadingStatus, Skeleton, TrailCard } from "@/components/ui";
import {
  fetchSurpriseTrail,
  fetchTrailById,
  fetchTrailsByRegion,
  looksLikeTrailId,
  trailRef,
  type MapTrail,
} from "@/lib/api";
import { dataOr } from "@/lib/apiFetch";
import { COPY } from "@/lib/copy";
import { COLORADO_BOUNDS, REGION_BOUNDS, useAppStore } from "@/store/app";
import { matchesFitnessProfile } from "@/features/me/fitness";
import { useFavorites } from "@/features/saved/useFavorites";
import { useDriveFiltered, useDriveTime } from "./useDriveTime";

const PAGE = 100;
const DIFFICULTIES: Array<{ label: string; value: string | undefined }> = [
  { label: "All", value: undefined },
  { label: "Easy", value: "easy" },
  { label: "Moderate", value: "moderate" },
  { label: "Hard", value: "hard" },
];
const DRIVE_OPTIONS = [
  { label: "30 min", value: 30 },
  { label: "1 hr", value: 60 },
  { label: "1.5 hr", value: 90 },
  { label: "2 hr", value: 120 },
];
const FIELD = "h-11 w-full rounded-sm border border-border-strong bg-surface px-3 text-base text-text placeholder:text-muted";

function ExploreMore() {
  const region = useAppStore((s) => s.region);
  const difficulty = useAppStore((s) => s.difficulty);
  const [surpriseLoading, setSurpriseLoading] = useState(false);
  const drive = useDriveTime();

  async function toggleRegion(r: string) {
    const s = useAppStore.getState();
    s.clearCluster();
    if (s.region === r) {
      s.setRegion(null);
      s.setRegionTrails(null);
      s.setMapBounds(COLORADO_BOUNDS);
      return;
    }
    s.setRegion(r);
    s.setMapBounds(REGION_BOUNDS[r]);
    const res = await fetchTrailsByRegion(r, s.difficulty || undefined, undefined, 200);
    // On failure keep the current list; only a real answer replaces it.
    if (res.status !== "error" && useAppStore.getState().region === r) {
      s.setRegionTrails(
        res.data.map((t) => ({
          trail_id: t.trail_id,
          source: t.source,
          name: t.name,
          difficulty: t.difficulty,
          length_miles: t.length_miles,
          elevation_gain_ft: t.elevation_gain_ft,
          manager: t.manager,
          review_count: 0,
          trailblaze_score: t.trailblaze_score,
        })),
      );
    }
  }

  async function surprise() {
    setSurpriseLoading(true);
    const result = dataOr(await fetchSurpriseTrail(difficulty), null);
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
    <details className="border-b border-border" data-testid="explore-more">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold text-text">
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
            value={drive.address}
            onChange={(e) => drive.setAddress(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void drive.search();
            }}
            className={`${FIELD} mt-2`}
          />
          {drive.error && <p role="alert" className="mt-1 text-sm text-danger">{drive.error}</p>}
          <div className="mt-2 flex gap-2">
            <Button onClick={() => void drive.search()} loading={drive.loading} disabled={!drive.address.trim()} className="flex-1">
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
              <Chip key={r} selected={region === r} onClick={() => void toggleRegion(r)}>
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
  );
}

export default function ExploreTab() {
  const trails = useAppStore((s) => s.trails);
  const regionTrails = useAppStore((s) => s.regionTrails);
  const clusterTrails = useAppStore((s) => s.clusterTrails);
  const trailsLoad = useAppStore((s) => s.trailsLoad);
  const retryTrails = useAppStore((s) => s.retryTrails);
  const search = useAppStore((s) => s.search);
  const difficulty = useAppStore((s) => s.difficulty);
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const weather = useAppStore((s) => s.weatherContext);
  const selected = useAppStore((s) => s.selectedTrail);
  const fitnessProfile = useAppStore((s) => s.fitnessProfile);
  const fitnessSet = useAppStore((s) => s.fitnessSet);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);
  const setSearch = useAppStore((s) => s.setSearch);
  const setDifficulty = useAppStore((s) => s.setDifficulty);
  const clearFilters = useAppStore((s) => s.clearFilters);
  const clearCluster = useAppStore((s) => s.clearCluster);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const openTrailRef = useAppStore((s) => s.openTrailRef);
  const updateFitness = useAppStore((s) => s.updateFitness);
  const { isFavorite, toggle } = useFavorites();
  const [limit, setLimit] = useState(PAGE);
  const [sortScore, setSortScore] = useState(false);

  const base = regionTrails ?? trails;
  const driveFiltered = useDriveFiltered(base);

  const visible = useMemo(() => {
    let list = clusterTrails ?? driveFiltered ?? base;
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          (t.nearby_city || "").toLowerCase().includes(q) ||
          (t.location || "").toLowerCase().includes(q),
      );
    }
    if (sortScore) list = [...list].sort((a, b) => (b.trailblaze_score ?? -1) - (a.trailblaze_score ?? -1));
    return list;
  }, [base, driveFiltered, clusterTrails, search, sortScore]);

  const fits = useMemo(() => {
    const m = new Map<MapTrail, boolean>();
    if (fitnessSet) visible.forEach((t) => m.set(t, matchesFitnessProfile(t, fitnessProfile)));
    return m;
  }, [visible, fitnessSet, fitnessProfile]);
  const shown = useMemo(() => (fitnessOn ? visible.filter((t) => fits.get(t)) : visible), [visible, fits, fitnessOn]);
  const hiddenCount = visible.length - shown.length;

  const loading = trailsLoad.state === "loading" && trails.length === 0;
  const failed = trailsLoad.state === "error" && !clusterTrails;
  const selectedRef = selected ? trailRef(selected) : null;
  const countText = loading
    ? COPY.trailListLoading
    : failed
      ? "Trails unavailable"
      : `${shown.length.toLocaleString()} trails ${clusterTrails ? "in this area" : "found"}`;

  return (
    <div className="flex h-full flex-col">
      <h2 className="sr-only">Explore</h2>
      <div className="shrink-0 px-3 pb-1">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            type="search"
            placeholder="Search trails..."
            aria-label="Search trails"
            data-testid="explore-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={`${FIELD} pl-9`}
          />
        </div>
        <div className="flex h-6 items-center justify-between">
          <p role="status" data-testid="results-count" className="text-sm text-muted">
            {countText}
          </p>
          {clusterTrails && (
            <button type="button" onClick={clearCluster} className="text-sm font-semibold text-accent">
              Show all
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 pt-1 pb-2">
          {DIFFICULTIES.map((f) => (
            <Chip key={f.label} selected={difficulty === f.value} onClick={() => setDifficulty(f.value)} data-testid={`filter-chip-${f.value ?? "all"}`}>
              {f.label}
            </Chip>
          ))}
          <Chip selected={sortScore} onClick={() => setSortScore((v) => !v)}>
            Top score
          </Chip>
          {fitnessSet && (
            <Chip selected={fitnessOn} onClick={() => updateFitness({ _filterOn: !fitnessOn })} data-testid="fitness-toggle">
              Only trails that fit me
            </Chip>
          )}
        </div>
      </div>

      <div id="results" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto border-t border-border">
        <ExploreMore />

        {fitnessOn && hiddenCount > 0 && (
          <div className="flex items-center justify-between gap-2 px-4 py-2 text-sm text-muted">
            <span data-testid="fitness-hidden">{hiddenCount.toLocaleString()} trails hidden (above your fitness level)</span>
            <button type="button" onClick={() => updateFitness({ _filterOn: false })} className="min-h-11 shrink-0 font-semibold text-accent">
              Show all
            </button>
          </div>
        )}

        {highlighted.length > 0 && !clusterTrails && (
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
            title={COPY.trailListErrorTitle}
            message={trailsLoad.message ?? ""}
            onRetry={() => retryTrails?.()}
          />
        )}
        {!loading && !failed && shown.length === 0 && (
          <EmptyState
            title="No trails match these filters"
            text="Try a different search or clear the filters."
            action={<Button variant="secondary" onClick={clearFilters}>Clear filters</Button>}
          />
        )}
        {!loading && !failed && shown.length > 0 && (
          <ul className="space-y-2 px-3 py-2">
            {shown.slice(0, limit).map((t: MapTrail, i) => (
              <li key={`${trailRef(t)}-${i}`}>
                <TrailCard
                  trail={t}
                  selected={selectedRef === trailRef(t)}
                  saved={isFavorite(t)}
                  subdued={fits.get(t) === false}
                  flag={fits.get(t) === false ? "Above your fitness level" : undefined}
                  onSelect={selectTrail}
                  onToggleSave={toggle}
                />
              </li>
            ))}
            {shown.length > limit && (
              <li className="pt-1">
                <Button variant="secondary" className="w-full" onClick={() => setLimit((n) => n + PAGE)}>
                  Show {Math.min(PAGE, shown.length - limit)} more
                </Button>
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
