"use client";

import { CircleCheck, Droplets, Leaf, Snowflake, ThermometerSnowflake, TreePine, Waves, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { useToast } from "@/components/ui";
import {
  fetchBestDayPrediction,
  fetchCrowdPrediction,
  fetchNPSAlerts,
  fetchSeasonalHeatmap,
  fetchSunTimes,
  fetchTrailConditions,
  fetchWildlifeNearTrail,
  submitTrailCondition,
  trailRef,
  type BestDayPrediction,
  type ConditionReport,
  type CrowdPrediction,
  type MapTrail,
  type NPSAlertsResponse,
  type SeasonalHeatmap,
  type SunTimesResponse,
  type WildlifeObservation,
} from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useOnline } from "@/lib/network";
import { timeAgo } from "@/lib/time";
import { formatDay, monthLabel } from "./format";
import { Section } from "./Section";
import { useAuth } from "@/lib/auth";
import { useSessionApi } from "./sessionCache";

const CONDITIONS: { label: string; icon: LucideIcon }[] = [
  { label: "Clear", icon: CircleCheck },
  { label: "Muddy", icon: Droplets },
  { label: "Snow", icon: Snowflake },
  { label: "Icy", icon: ThermometerSnowflake },
  { label: "Downed Tree", icon: TreePine },
  { label: "Washed Out", icon: Waves },
];

const TIME_ZONE = "America/Denver"; // every trail in the app is in Colorado

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE });

function isNpsTrail(t: MapTrail): boolean {
  const mgr = (t.manager || "").toLowerCase();
  return (t.source || "").toLowerCase() === "nps" || mgr.includes("national park") || mgr.includes("nps");
}

function ReportsSection({ trail }: { trail: MapTrail }) {
  const ref = trailRef(trail);
  const api = useSessionApi<ConditionReport[]>(`conditions:${ref}`, () => fetchTrailConditions(ref));
  const toast = useToast();
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = useOnline();
  const auth = useAuth();

  async function submit(condition: string) {
    if (sending || !online) return;
    if (auth.status !== "signed-in") {
      auth.signIn();
      return;
    }
    setSending(condition);
    setError(null);
    const res = await submitTrailCondition(trail, condition);
    setSending(null);
    if (res.status === "error") {
      setError(res.message);
      return;
    }
    toast.show("Thanks, report sent");
    api.reload();
  }

  return (
    <div className="space-y-3">
      <Section<ConditionReport[]>
        title="Condition reports"
        api={api}
        emptyTitle="No condition reports yet"
        emptyText="Nobody has reported conditions on this trail yet. Be the first."
        skeleton="h-16"
        testId="condition-reports"
      >
        {(reports) => (
          <ul className="space-y-2">
            {reports.slice(0, 5).map((r) => (
              <li key={r.id} className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                <p>
                  <span className="font-semibold text-text">{r.condition}</span>
                  <span className="text-muted">{" · "}{timeAgo(r.reported_at)}</span>
                </p>
                {r.note && <p className="mt-1 text-muted">&quot;{r.note}&quot;</p>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <div className="space-y-2" data-testid="condition-form">
        <h3 className="text-base font-semibold text-text">Report conditions</h3>
        {auth.status === "signed-out" && (
          <p className="text-sm text-muted">Sign in with Google to report conditions.</p>
        )}
        <div className="grid grid-cols-3 gap-2">
          {CONDITIONS.map(({ label, icon: Icon }) => (
            <button
              key={label}
              type="button"
              disabled={sending !== null || !online}
              aria-busy={sending === label || undefined}
              onClick={() => submit(label)}
              className="flex min-h-14 flex-col items-center justify-center gap-1 rounded-sm border border-border-strong bg-surface px-1 py-2 text-xs font-semibold text-text hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Icon className="size-5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {!online && (
          <p role="status" data-testid="form-offline" className="text-sm text-muted">
            {COPY.formOffline}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function BestDaySection({ ref_ }: { ref_: string }) {
  const api = useSessionApi<BestDayPrediction>(`bestday:${ref_}`, () => fetchBestDayPrediction(ref_));
  return (
    <Section<BestDayPrediction>
      title="Best day this week"
      api={api}
      emptyTitle="No best day yet"
      emptyText="There isn't enough forecast data to pick a best day."
      skeleton="h-12"
    >
      {(d) => (
        <p className="rounded-sm bg-success-subtle px-3 py-2 text-sm text-success">
          <span className="font-semibold">{formatDay(d.best_date)}</span> — {d.reason}
        </p>
      )}
    </Section>
  );
}

const crowdBar = (score: number) => (score >= 75 ? "bg-danger" : score >= 50 ? "bg-warning" : "bg-success");

function CrowdSection({ ref_ }: { ref_: string }) {
  const api = useSessionApi<CrowdPrediction>(`crowd:${ref_}`, () => fetchCrowdPrediction(ref_));
  return (
    <Section<CrowdPrediction>
      title="Expected crowds"
      api={api}
      emptyTitle="No crowd estimate"
      emptyText="We have no crowd estimate for this trail."
      skeleton="h-24"
    >
      {(c) => (
        <div className="space-y-2">
          <p className="text-sm text-text">
            {formatDay(c.target_date)}: <span className="font-semibold">{c.level}</span>
            {c.best_time ? ` · Best time: ${c.best_time}` : ""}
          </p>
          {c.weekly_forecast.length > 0 && (
            <ol className="grid grid-cols-7 gap-1" aria-label="Weekly crowd forecast">
              {c.weekly_forecast.map((d) => (
                <li key={d.date} className="text-center text-xs text-muted">
                  <span className="block truncate">{new Date(`${d.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short" })}</span>
                  <span className="relative my-1 block h-8 overflow-hidden rounded-sm bg-surface-2">
                    <span
                      className={`absolute bottom-0 w-full ${crowdBar(d.score)}`}
                      style={{ height: `${Math.max(12, d.score)}%` }}
                    />
                  </span>
                  <span className="sr-only">{d.level}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </Section>
  );
}

function SeasonalSection({ ref_ }: { ref_: string }) {
  const api = useSessionApi<SeasonalHeatmap>(`seasonal:${ref_}`, () => fetchSeasonalHeatmap(ref_));
  return (
    <Section<SeasonalHeatmap>
      title="Best months"
      api={api}
      emptyTitle="No seasonal data"
      emptyText="We have no month-by-month data for this trail."
      skeleton="h-20"
    >
      {(h) => (
        <div className="space-y-2">
          <ol className="grid grid-cols-12 gap-1" aria-label="Score by month">
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
              const score = h.monthly_scores[String(m)] ?? 0;
              return (
                <li key={m} className="text-center text-xs text-muted">
                  <span
                    title={`${monthLabel(m)}: ${score}`}
                    className={`block h-8 rounded-sm ${score >= 75 ? "bg-success" : score >= 45 ? "bg-warning" : "bg-danger"}`}
                  />
                  <span aria-hidden="true">{monthLabel(m).slice(0, 1)}</span>
                  <span className="sr-only">{`${monthLabel(m)} ${score >= 75 ? "good" : score >= 45 ? "fair" : "poor"}`}</span>
                </li>
              );
            })}
          </ol>
          <p className="text-sm text-muted">
            Best: <span className="font-semibold text-text">{h.best_months.map(monthLabel).join(", ") || "none"}</span>
            {" · "}Avoid: <span className="font-semibold text-text">{h.worst_months.map(monthLabel).join(", ") || "none"}</span>
          </p>
        </div>
      )}
    </Section>
  );
}

function SunSection({ trail }: { trail: MapTrail }) {
  const positioned = Number.isFinite(trail.lat) && Number.isFinite(trail.lng);
  const api = useSessionApi<SunTimesResponse>(positioned ? `sun:${trailRef(trail)}` : null, async () => {
    const r = await fetchSunTimes(trail.lat as number, trail.lng as number);
    return r.status !== "error" && r.data?.error ? { status: "empty" as const, data: r.data } : r;
  });
  if (!positioned) return null;
  return (
    <Section<SunTimesResponse>
      title="Daylight"
      api={api}
      emptyTitle="No daylight times"
      emptyText="Sunrise and sunset aren't available for this spot."
      skeleton="h-16"
    >
      {(s) => {
        const secs = parseInt(s.day_length || "0", 10);
        return (
          <dl className="grid grid-cols-3 gap-2 text-center text-sm">
            {s.sunrise && (
              <div>
                <dt className="text-xs text-muted">Sunrise</dt>
                <dd className="font-semibold text-text">{clock(s.sunrise)}</dd>
              </div>
            )}
            {s.sunset && (
              <div>
                <dt className="text-xs text-muted">Sunset</dt>
                <dd className="font-semibold text-text">{clock(s.sunset)}</dd>
              </div>
            )}
            {secs > 0 && (
              <div>
                <dt className="text-xs text-muted">Daylight</dt>
                <dd className="font-semibold text-text">{`${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`}</dd>
              </div>
            )}
          </dl>
        );
      }}
    </Section>
  );
}

function NpsSection() {
  // TODO: verify: the park code is fixed to Rocky Mountain NP; the trail record has no park field.
  const api = useSessionApi<NPSAlertsResponse>("nps:romo", () => fetchNPSAlerts("romo"));
  return (
    <Section<NPSAlertsResponse>
      title="Park alerts"
      api={api}
      emptyTitle="No park alerts"
      emptyText="The National Park Service has no active alerts."
      skeleton="h-16"
      aside={<span className="text-xs text-muted">National Park Service</span>}
    >
      {(d) => (
        <ul className="space-y-2">
          {d.alerts.slice(0, 3).map((a, i) => (
            <li
              key={i}
              className={`rounded-sm px-3 py-2 text-sm ${a.category === "Danger" ? "bg-danger-subtle text-danger" : a.category === "Caution" ? "bg-warning-subtle text-warning" : "bg-surface-2 text-text"}`}
            >
              <p className="font-semibold">{a.title}</p>
              <p className="mt-0.5 line-clamp-2">{a.description}</p>
              {a.url && (
                <a href={a.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-11 items-center underline">
                  More info
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function WildlifeSection({ trail }: { trail: MapTrail }) {
  const positioned = Number.isFinite(trail.lat) && Number.isFinite(trail.lng);
  const api = useSessionApi<WildlifeObservation[]>(positioned ? `wildlife:${trailRef(trail)}` : null, () =>
    fetchWildlifeNearTrail(trail.lat as number, trail.lng as number, 2),
  );
  if (!positioned) return null;
  return (
    <Section<WildlifeObservation[]>
      title="Wildlife nearby"
      api={api}
      emptyTitle="No recent sightings"
      emptyText="No research-grade wildlife sightings within 2 miles."
      skeleton="h-24"
      aside={<span className="text-xs text-muted">iNaturalist</span>}
    >
      {(list) => (
        <ul className="grid grid-cols-3 gap-2">
          {list.map((o) => (
            <li key={o.name} className="rounded-lg border border-border bg-surface p-2 text-center">
              {o.photo_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- third-party photo URLs
                <img src={o.photo_url} alt={o.name} className="mb-1 h-14 w-full rounded-sm object-cover" />
              ) : (
                <Leaf className="mx-auto mb-1 size-8 text-muted" aria-hidden="true" />
              )}
              <p className="line-clamp-2 text-xs font-semibold text-text">{o.name}</p>
              <p className="truncate text-xs italic text-muted">{o.scientific}</p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export default function ConditionsTab({ trail }: { trail: MapTrail }) {
  const ref = trailRef(trail);
  return (
    <div className="space-y-6 px-4 pb-2 pt-4">
      <ReportsSection trail={trail} />
      <BestDaySection ref_={ref} />
      <CrowdSection ref_={ref} />
      <SeasonalSection ref_={ref} />
      <SunSection trail={trail} />
      {isNpsTrail(trail) && <NpsSection />}
      <WildlifeSection trail={trail} />
    </div>
  );
}
