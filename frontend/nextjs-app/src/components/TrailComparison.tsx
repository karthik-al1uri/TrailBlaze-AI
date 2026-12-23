"use client";

import { X, TrendingUp, Ruler, Star } from "lucide-react";
import { trailRef, type MapTrail } from "@/lib/api";
import { DifficultyBadge, IconButton } from "@/components/ui";

interface TrailComparisonProps {
  trails: MapTrail[];
  onRemove: (ref: string) => void;
}

function Bar({ value, max, color }: { value: number; max: number; color: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-sm bg-surface-2">
      <div className={`h-full rounded-sm ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Side-by-side comparison. Inline (lives in the Saved tab), not an overlay. */
export default function TrailComparison({ trails, onRemove }: TrailComparisonProps) {
  if (!trails.length) return null;

  const maxDist = Math.max(...trails.map((t) => t.length_miles ?? 0), 1);
  const maxElev = Math.max(...trails.map((t) => t.elevation_gain_ft ?? 0), 1);
  const maxScore = Math.max(...trails.map((t) => t.trailblaze_score ?? 0), 100);
  const rowLabel = "whitespace-nowrap px-3 py-2 text-left text-sm font-normal text-muted";

  return (
    <section aria-label="Compare trails" data-testid="trail-comparison" className="rounded-lg border border-border bg-surface">
      <h3 className="border-b border-border px-3 py-2 text-base font-semibold text-text">
        Compare trails ({trails.length})
      </h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="w-24 px-3 py-2 text-left text-xs font-semibold text-muted">Metric</th>
              {trails.map((t) => (
                <th key={trailRef(t)} scope="col" className="min-w-36 px-3 py-2 text-left align-top">
                  <div className="flex items-start justify-between gap-1">
                    <span className="line-clamp-2 font-semibold leading-tight text-text">{t.name}</span>
                    <IconButton aria-label={`Remove ${t.name} from comparison`} onClick={() => onRemove(trailRef(t))} className="-mr-2 -mt-2 size-9">
                      <X className="size-4" aria-hidden="true" />
                    </IconButton>
                  </div>
                  <div className="mt-0.5">
                    <DifficultyBadge difficulty={t.difficulty} />
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            <tr>
              <th scope="row" className={rowLabel}>
                <span className="flex items-center gap-1"><Ruler className="size-4" aria-hidden="true" /> Distance</span>
              </th>
              {trails.map((t) => (
                <td key={trailRef(t)} className="px-3 py-2">
                  <div className="mb-1 font-semibold text-text">{t.length_miles ? `${t.length_miles} mi` : "—"}</div>
                  <Bar value={t.length_miles ?? 0} max={maxDist} color="bg-accent" />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className={rowLabel}>
                <span className="flex items-center gap-1"><TrendingUp className="size-4" aria-hidden="true" /> Elev. gain</span>
              </th>
              {trails.map((t) => (
                <td key={trailRef(t)} className="px-3 py-2">
                  <div className="mb-1 font-semibold text-text">
                    {t.elevation_gain_ft ? `${Math.round(t.elevation_gain_ft).toLocaleString()} ft` : "—"}
                  </div>
                  <Bar value={t.elevation_gain_ft ?? 0} max={maxElev} color="bg-warning" />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className={rowLabel}>
                <span className="flex items-center gap-1"><Star className="size-4" aria-hidden="true" /> TB score</span>
              </th>
              {trails.map((t) => (
                <td key={trailRef(t)} className="px-3 py-2">
                  <div className="mb-1 font-semibold text-text">{t.trailblaze_score ? t.trailblaze_score.toFixed(1) : "—"}</div>
                  <Bar value={t.trailblaze_score ?? 0} max={maxScore} color="bg-success" />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className={rowLabel}>Location</th>
              {trails.map((t) => (
                <td key={trailRef(t)} className="px-3 py-2 text-text">{t.nearby_city || t.location || "—"}</td>
              ))}
            </tr>
            <tr>
              <th scope="row" className={rowLabel}>Dogs</th>
              {trails.map((t) => (
                <td key={trailRef(t)} className="px-3 py-2 capitalize text-text">{t.dogs || "—"}</td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
