"use client";

import { useState } from "react";
import { Dog, Footprints, Mountain, Ruler, Star, TrendingUp, Clock, Wind, Droplets, Sun, CloudSnow, TriangleAlert, type LucideIcon } from "lucide-react";
import { Button, Card, DifficultyBadge, EmptyState, LoadingStatus, Skeleton } from "@/components/ui";
import {
  fetchNearbyTrails,
  fetchSimilarTrails,
  trailRef,
  type MapTrail,
  type SimilarTrail,
  type Trail,
  type WeatherResponse,
} from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useAppStore } from "@/store/app";
import { estimateHikingTime, formatDay } from "./format";
import RouteThumbnail from "./RouteThumbnail";
import { displayManager } from "@/lib/manager";
import { Section } from "./Section";
import { useSessionApi } from "./sessionCache";
import { useNarrative, usePhotos, useWeather } from "./useOverviewData";

function Stat({ icon: Icon, label, value, cap, hint }: { icon: LucideIcon; label: string; value: string; cap?: boolean; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <dt className="flex items-center gap-1 text-xs text-muted">
        <Icon className="size-4" aria-hidden="true" />
        {label}
      </dt>
      <dd className={`mt-1 text-base font-semibold text-text${cap ? " capitalize" : ""}`}>{value}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  );
}

/** "Photo: Unsplash" from the image host, when the API gives no credit. */
function sourceHost(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^(www|images|source|cdn)\./, "");
    return /unsplash/i.test(host) ? "Unsplash" : host;
  } catch {
    return null;
  }
}

/**
 * Photos are secondary: fetched only after "Show similar and nearby trails" is clicked. A photo whose image
 * fails to load is dropped (never a broken image), and with none left the section disappears.
 * Every shown photo carries a credit; the licence is shown when the API sends one.
 * TODO: verify: the photos API has no credit or licence field yet, so the credit falls back to the
 * image host and the licence is missing. Stage 4.5 builds the real photo pipeline.
 */
function PhotosSection({ trail, inView }: { trail: MapTrail; inView: boolean }) {
  const photos = usePhotos(trail, inView);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());
  const shown = (photos.data?.photos ?? []).filter((p) => !failed.has(p.thumb_url || p.url)).slice(0, 3);
  if (shown.length === 0) return null;
  return (
    <section aria-label={shown.length === 1 ? "Photo near this trail" : "Photos near this trail"} className="space-y-2">
      <h3 className="text-base font-semibold text-text">{shown.length === 1 ? "Photo near this trail" : "Photos near this trail"}</h3>
      {shown.map((photo) => {
        const src = photo.thumb_url || photo.url;
        const host = sourceHost(photo.url);
        const credit = photo.credit || (host ? `Photo: ${host}` : null);
        return (
          <figure key={src} data-testid="trail-photo" className="overflow-hidden rounded-lg border border-border bg-surface-2">
            {/* eslint-disable-next-line @next/next/no-img-element -- third-party photo URLs, not optimizable here */}
            <img
              src={src}
              alt={photo.description || `Photo near ${trail.name}`}
              loading="lazy"
              onError={() => setFailed((f) => new Set(f).add(src))}
              className="h-40 w-full object-cover"
            />
            <figcaption className="px-3 py-1 text-xs text-muted">
              {[credit, photo.license].filter(Boolean).join(" · ")}
            </figcaption>
          </figure>
        );
      })}
    </section>
  );
}

function SummaryCard({ trail, enabled }: { trail: MapTrail; enabled: boolean }) {
  const api = useNarrative(trail, enabled);
  const loading = !enabled || api.state === "idle" || api.state === "loading";
  const ok = api.state === "ok" && api.data?.narrative;
  return (
    <Card data-testid="ai-summary" aria-busy={loading || undefined} className="space-y-2">
      <h3 className="text-base font-semibold text-text">AI summary</h3>
      {loading && (
        <div>
          <LoadingStatus>Writing the AI summary…</LoadingStatus>
          <Skeleton className="mb-2 h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}
      {ok && <p className="text-sm text-text">{api.data?.narrative}</p>}
      {!loading && !ok && (
        <div role="status" className="space-y-2">
          <p className="text-sm font-semibold text-text">Summary unavailable</p>
          {api.error?.kind === "rate_limited" && api.error.message && <p className="text-sm text-muted">{api.error.message}</p>}
          <Button variant="secondary" size="sm" onClick={api.retry} data-testid="summary-retry">
            Retry
          </Button>
        </div>
      )}
    </Card>
  );
}

/** Weather can make a trail harder than its rating. Shown only when conditions are notable. */
function difficultyToday(base: string | undefined, w: WeatherResponse): string | null {
  const cur = w.current;
  if (!cur || !base) return null;
  const reasons: string[] = [];
  if (cur.temp_f < 20) reasons.push("extreme cold");
  if (cur.wind_mph > 35) reasons.push("high winds");
  return reasons.length ? `Harder today: ${reasons.join(", ")}` : null;
}

function WeatherSection({ trail, enabled }: { trail: MapTrail; enabled: boolean }) {
  const api = useWeather(trail, enabled);
  const noPosition = !Number.isFinite(trail.lat) || !Number.isFinite(trail.lng);
  if (noPosition && enabled) {
    return (
      <section aria-label="Weather" className="space-y-2">
        <h3 className="text-base font-semibold text-text">Weather</h3>
        <EmptyState title="No weather for this trail" text="This trail has no map position, so we can't look up its weather." className="py-4" />
      </section>
    );
  }
  return (
    <Section<WeatherResponse>
      title="Weather"
      api={api}
      emptyTitle="No weather right now"
      emptyText="The forecast service returned nothing for this spot."
      skeleton="h-32"
      testId="weather"
    >
      {(w) => {
        const cur = w.current;
        if (!cur) {
          return <EmptyState title="No weather right now" text="The forecast service returned nothing for this spot." className="py-4" />;
        }
        const today = difficultyToday(trail.difficulty, w);
        return (
          <div className="space-y-3">
            <Card className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xl" aria-hidden="true">{cur.weather_icon}</span>
                  <div>
                    <p className="text-lg font-semibold text-text">{Math.round(cur.temp_f)}°F</p>
                    <p className="text-xs text-muted">Feels like {Math.round(cur.feels_like_f)}°F</p>
                  </div>
                </div>
                <p className="text-sm text-text">{cur.weather_desc}</p>
              </div>
              <dl className="grid grid-cols-3 gap-2 text-center text-sm">
                <div>
                  <dt className="flex items-center justify-center gap-1 text-xs text-muted"><Wind className="size-4" aria-hidden="true" />Wind</dt>
                  <dd className="font-semibold text-text">{Math.round(cur.wind_mph)} mph</dd>
                </div>
                <div>
                  <dt className="flex items-center justify-center gap-1 text-xs text-muted"><Droplets className="size-4" aria-hidden="true" />Humidity</dt>
                  <dd className="font-semibold text-text">{Math.round(cur.humidity_pct)}%</dd>
                </div>
                <div>
                  <dt className="flex items-center justify-center gap-1 text-xs text-muted"><Sun className="size-4" aria-hidden="true" />UV index</dt>
                  <dd className="font-semibold text-text">{cur.uv_index.toFixed(0)}</dd>
                </div>
              </dl>
              {today && (
                <p className="flex items-center gap-1 rounded-sm bg-warning-subtle px-2 py-1 text-xs font-semibold text-warning">
                  <TriangleAlert className="size-4" aria-hidden="true" />
                  {today}
                </p>
              )}
            </Card>
            {w.hiking_advisory && (
              <p className="rounded-sm bg-surface-2 px-3 py-2 text-sm text-text">
                {w.hiking_advisory.replace(/^[^\p{L}\p{N}]+/u, "")}
              </p>
            )}
            {w.forecast?.length > 0 && (
              <ul className="space-y-1" aria-label="Forecast">
                {w.forecast.slice(0, 3).map((d) => (
                  <li key={d.date} className="flex items-center justify-between gap-2 rounded-sm bg-surface-2 px-3 py-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden="true">{d.weather_icon}</span>
                      <span className="min-w-0">
                        <span className="block font-semibold text-text">{formatDay(d.date)}</span>
                        <span className="block truncate text-xs text-muted">{d.weather_desc}</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      {d.snowfall_sum_in > 0 && (
                        <span className="flex items-center gap-1 text-xs text-muted">
                          <CloudSnow className="size-4" aria-hidden="true" />
                          {d.snowfall_sum_in.toFixed(1)}&quot;
                        </span>
                      )}
                      <span className="font-semibold text-text">
                        {Math.round(d.temp_high_f)}° <span className="font-normal text-muted">/ {Math.round(d.temp_low_f)}°</span>
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </Section>
  );
}

function MiniTrail({ name, difficulty, meta, onClick }: { name: string; difficulty?: string; meta?: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="mini-trail"
      className="flex min-h-11 w-40 shrink-0 flex-col items-start gap-1 rounded-lg border border-border bg-surface p-3 text-left text-text hover:bg-surface-2"
    >
      <span className="line-clamp-2 text-sm font-semibold">{name}</span>
      <DifficultyBadge difficulty={difficulty} />
      {meta && <span className="text-xs text-muted">{meta}</span>}
    </button>
  );
}

function SimilarSection({ trail, inView }: { trail: MapTrail; inView: boolean }) {
  const select = useAppStore((s) => s.selectTrail);
  const ref = trailRef(trail);
  const api = useSessionApi<SimilarTrail[]>(inView ? `similar:${ref}` : null, () => fetchSimilarTrails(ref, 4));
  return (
    <Section<SimilarTrail[]>
      title="Similar trails"
      api={api}
      emptyTitle="No similar trails found"
      emptyText="We couldn't find trails like this one."
      skeleton="h-24"
      testId="similar"
      unavailableNote={{ title: COPY.similarUnavailableTitle, text: COPY.similarUnavailableText }}
    >
      {(list) => (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {list.map((t, i) => (
            <MiniTrail
              key={`${trailRef(t)}-${i}`}
              name={t.name}
              difficulty={t.difficulty}
              meta={typeof t.length_miles === "number" ? `${t.length_miles.toFixed(1)} mi` : undefined}
              onClick={() =>
                select({
                  trail_id: t.trail_id,
                  source: t.source,
                  name: t.name,
                  difficulty: t.difficulty,
                  length_miles: t.length_miles,
                  elevation_gain_ft: t.elevation_gain_ft,
                  nearby_city: t.nearby_city,
                  location: t.location,
                  trailblaze_score: t.trailblaze_score,
                  surface: t.surface,
                  review_count: 0,
                })
              }
            />
          ))}
        </div>
      )}
    </Section>
  );
}

function NearbySection({ trail, inView }: { trail: MapTrail; inView: boolean }) {
  const select = useAppStore((s) => s.selectTrail);
  const ref = trailRef(trail);
  const positioned = Number.isFinite(trail.lat) && Number.isFinite(trail.lng);
  const api = useSessionApi<Trail[]>(inView && positioned ? `nearby:${ref}` : null, () =>
    fetchNearbyTrails(trail.lat as number, trail.lng as number, 5, trail),
  );
  if (!positioned) return null;
  return (
    <Section<Trail[]>
      title="Nearby trails"
      api={api}
      emptyTitle="No trails nearby"
      emptyText="No other trails within 5 miles of this one."
      skeleton="h-24"
      testId="nearby"
    >
      {(list) => (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {list.map((t, i) => {
            const away = (t as { distance_from_here_miles?: number }).distance_from_here_miles;
            return (
              <MiniTrail
                key={`${trailRef(t)}-${i}`}
                name={t.name}
                difficulty={t.difficulty}
                meta={typeof away === "number" ? `${away} mi away` : undefined}
                onClick={() =>
                  select({
                    trail_id: t.trail_id,
                    source: t.source,
                    name: t.name,
                    difficulty: t.difficulty,
                    length_miles: t.length_miles,
                    elevation_gain_ft: t.elevation_gain_ft,
                    manager: t.manager,
                    review_count: 0,
                  })
                }
              />
            );
          })}
        </div>
      )}
    </Section>
  );
}

/**
 * Similar trails, Nearby trails and photos load only after an explicit click, so nothing beyond the
 * four opening calls fires on its own, however short the Overview is. Cached per trail afterwards.
 */
function MoreTrails({ trail }: { trail: MapTrail }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      {!open && (
        <Button variant="secondary" onClick={() => setOpen(true)} aria-expanded={false} data-testid="show-more-trails" className="w-full">
          Show similar and nearby trails
        </Button>
      )}
      {open && (
        <>
          <SimilarSection trail={trail} inView />
          <NearbySection trail={trail} inView />
          <PhotosSection trail={trail} inView />
        </>
      )}
    </div>
  );
}

export default function OverviewTab({ trail, recordLoading }: { trail: MapTrail; recordLoading: boolean }) {
  const est = estimateHikingTime(trail.length_miles, trail.elevation_gain_ft);
  const hasLength = typeof trail.length_miles === "number" && trail.length_miles > 0;
  const hasGain = typeof trail.elevation_gain_ft === "number" && trail.elevation_gain_ft > 0;
  const rated = typeof trail.avg_rating === "number" && trail.avg_rating > 0;
  const enabled = !recordLoading;
  const manager = displayManager(trail.manager);

  return (
    <div className="space-y-4 px-4 pb-2 pt-4">
      <RouteThumbnail trail={trail} />

      <dl className="grid grid-cols-2 gap-2" aria-label="Key stats">
        {hasLength && <Stat icon={Ruler} label="Listed length" value={`${trail.length_miles?.toFixed(1)} mi`} />}
        {hasGain && <Stat icon={TrendingUp} label="Elevation gain" value={`${Math.round(trail.elevation_gain_ft as number).toLocaleString("en-US")} ft`} />}
        {est && <Stat icon={Clock} label="Estimated time" value={est} hint={hasLength ? "from listed length" : undefined} />}
        {trail.surface && <Stat icon={Footprints} label="Surface" value={trail.surface} cap />}
        {trail.dogs && <Stat icon={Dog} label="Dogs" value={trail.dogs} cap />}
        {manager && <Stat icon={Mountain} label="Managed by" value={manager} />}
      </dl>

      {(rated || typeof trail.trailblaze_score === "number") && (
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text">
          {rated && (
            <span className="inline-flex items-center gap-1">
              <Star className="size-4 text-warning" fill="currentColor" aria-hidden="true" />
              <span className="font-semibold">{trail.avg_rating?.toFixed(1)}</span>
              <span className="text-muted">({trail.review_count} reviews)</span>
            </span>
          )}
          {typeof trail.trailblaze_score === "number" && (
            <span>
              <span className="font-semibold">{trail.trailblaze_score.toFixed(1)}</span>{" "}
              <span className="text-muted">TrailBlaze score</span>
            </span>
          )}
        </p>
      )}

      <SummaryCard trail={trail} enabled={enabled} />

      {trail.hp_summary && (
        <p className="text-sm text-muted">
          {trail.hp_summary} <span className="text-xs">(REI Hiking Project)</span>
        </p>
      )}

      <WeatherSection trail={trail} enabled={enabled} />

      <MoreTrails trail={trail} />
    </div>
  );
}
