"use client";

import { useMemo, useRef, useState } from "react";
import { Car, Dices, LocateFixed } from "lucide-react";
import ConditionsFeed from "@/components/ConditionsFeed";
import { Button, Chip } from "@/components/ui";
import { fetchSurpriseTrail, fetchTrailById, looksLikeTrailId } from "@/lib/api";
import { dataOr } from "@/lib/apiFetch";
import { inRegion } from "@/lib/search/engine";
import { useAppStore } from "@/store/app";
import FeaturedRow from "./FeaturedRow";
import { REGIONS } from "./regions";
import { showRegion, submitSearch } from "./search";
import { useDriveTime } from "./useDriveTime";
import { useRowTouch } from "./useRowTouch";

const FIELD = "h-11 w-full rounded-sm border border-border-strong bg-surface px-3 text-base text-text placeholder:text-muted";

const DRIVE_OPTIONS = [
  { label: "30 min", value: 30 },
  { label: "1 hr", value: 60 },
  { label: "1.5 hr", value: 90 },
  { label: "2 hr", value: 120 },
];

/** Quick searches. Each one runs a normal search, so what it does is what the same words would do. */
const QUICK = [
  { label: "Near me", query: "near me", icon: true },
  { label: "Easy", query: "easy" },
  { label: "Dog-friendly", query: "dog-friendly" },
  { label: "Under 5 mi", query: "under 5 mi" },
  { label: "Waterfalls", query: "waterfalls" },
  { label: "Popular", query: "popular" },
];

function QuickChips() {
  const searching = useAppStore((s) => s.searching);
  const rowTouch = useRowTouch();
  return (
    <div className="scrollbar-hide flex gap-2 overflow-x-auto px-3" style={rowTouch} role="group" aria-label="Quick searches" data-testid="quick-chips">
      {QUICK.map((q) => (
        <button
          key={q.label}
          type="button"
          disabled={searching}
          data-testid={`quick-${q.label.toLowerCase().replace(/[^a-z]+/g, "-")}`}
          onClick={() => void submitSearch(q.query)}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-1 rounded-sm border border-border bg-surface-2 px-3 text-sm text-text transition-[color,background-color,border-color] duration-200 ease-out hover:border-border-strong disabled:opacity-60 md:h-9"
        >
          {q.icon && <LocateFixed className="size-4" aria-hidden="true" />}
          {q.label}
        </button>
      ))}
    </div>
  );
}

function RegionCards() {
  const trails = useAppStore((s) => s.trails);
  const counts = useMemo(() => REGIONS.map((r) => inRegion(trails, r.bounds).length), [trails]);
  return (
    <section aria-labelledby="regions-h" data-testid="regions">
      <h3 id="regions-h" className="px-3 text-sm font-semibold text-muted">Regions</h3>
      <ul className="mt-2 grid grid-cols-2 gap-2 px-3">
        {REGIONS.map((r, i) => (
          <li key={r.id}>
            <button
              type="button"
              data-testid="region-card"
              onClick={() => showRegion(r)}
              className="flex min-h-18 w-full flex-col items-start justify-center rounded-lg border border-border bg-surface px-3 py-2 text-left text-text hover:border-border-strong hover:shadow-1"
            >
              <span className="text-sm font-semibold">{r.name}</span>
              <span className="text-xs text-muted">{r.blurb}</span>
              <span className="text-xs text-muted">
                {trails.length ? `${counts[i].toLocaleString()} trails` : "Loading…"}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ExploreMore() {
  const [surpriseLoading, setSurpriseLoading] = useState(false);
  const drive = useDriveTime();
  const detailsRef = useRef<HTMLDetailsElement>(null);

  async function surprise() {
    setSurpriseLoading(true);
    const result = dataOr(await fetchSurpriseTrail(undefined), null);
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
    <details ref={detailsRef} data-testid="explore-more" className="border-t border-border">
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

/** The Explore home: what to try first. No pins on the map until something is searched. */
export default function Home() {
  return (
    <div className="space-y-4 pb-4 pt-1" data-testid="explore-home">
      <QuickChips />
      <FeaturedRow />
      <RegionCards />
      <ExploreMore />
    </div>
  );
}
