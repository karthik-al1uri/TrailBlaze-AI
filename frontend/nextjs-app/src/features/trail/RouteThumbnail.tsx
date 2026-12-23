"use client";

import { Mountain } from "lucide-react";
import { Button, Skeleton } from "@/components/ui";
import type { MapTrail } from "@/lib/api";
import { pathsOf, useGeometry } from "./geometry";

const W = 320;
const H = 160;
const PAD = 14;
/** Points kept per thumbnail; the picture is 320 px wide, more detail is invisible. */
const MAX_POINTS = 600;

type LngLat = [number, number];

export interface Projected {
  /** One SVG path "d" for every segment (M..L.. per segment). */
  d: string;
  start: [number, number];
  end: [number, number];
}

/**
 * Project all segments into the W x H box: equirectangular with longitude scaled by cos(latitude),
 * one scale for both axes so the shape is true, centred, north up. Long routes are thinned.
 */
export function projectRoute(paths: LngLat[][]): Projected | null {
  const all = paths.filter((p) => p.length > 0);
  if (all.length === 0) return null;
  const total = all.reduce((n, p) => n + p.length, 0);
  const step = Math.max(1, Math.ceil(total / MAX_POINTS));

  const thinned = all.map((p) => p.filter((_, i) => i % step === 0 || i === p.length - 1));
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const p of thinned) {
    for (const [lng, lat] of p) {
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }
  const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLng - minLng) * k, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const scale = Math.min((W - 2 * PAD) / spanX, (H - 2 * PAD) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (H - spanY * scale) / 2;
  const pt = ([lng, lat]: LngLat): [number, number] => [
    +(offX + (lng - minLng) * k * scale).toFixed(1),
    +(offY + (maxLat - lat) * scale).toFixed(1),
  ];

  const d = thinned
    .map((p) => p.map((c, i) => `${i === 0 ? "M" : "L"}${pt(c).join(" ")}`).join(""))
    .join("");
  const longest = thinned.reduce((a, b) => (b.length > a.length ? b : a));
  return { d, start: pt(longest[0]), end: pt(longest[longest.length - 1]) };
}

function Placeholder({ trail, title = "No route map yet", action }: { trail: MapTrail; title?: string; action?: React.ReactNode }) {
  const bits = [trail.difficulty, trail.region || trail.nearby_city || trail.location].filter(Boolean);
  return (
    <div
      data-testid="route-placeholder"
      className="flex h-40 w-full flex-col items-center justify-center gap-1 rounded-lg border border-border bg-surface-2 px-4 text-center"
    >
      <Mountain className="size-8 text-muted" aria-hidden="true" />
      <p className="text-sm font-semibold text-text">{title}</p>
      {bits.length > 0 && <p className="line-clamp-2 text-xs capitalize text-muted">{bits.join(" · ")}</p>}
      {action}
    </div>
  );
}

/**
 * The Overview picture: the trail's route drawn from its geometry (accent line on surface-2),
 * or a neutral placeholder when there is no geometry. Photos are a secondary, lazy section.
 */
export default function RouteThumbnail({ trail }: { trail: MapTrail }) {
  const api = useGeometry(trail);
  if (api.state === "idle" || api.state === "loading") {
    return (
      <div aria-busy="true">
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    );
  }
  if (api.state === "error") {
    return (
      <Placeholder
        trail={trail}
        title={api.error?.kind === "not_found" ? undefined : "Route map unavailable"}
        action={
          api.error?.kind === "not_found" ? undefined : (
            <Button variant="secondary" size="sm" onClick={api.retry} data-testid="route-retry">
              Retry
            </Button>
          )
        }
      />
    );
  }
  const shape = projectRoute(pathsOf(api.data));
  if (!shape) return <Placeholder trail={trail} />;
  return (
    <svg
      role="img"
      aria-label={`Route of ${trail.name}`}
      data-testid="route-thumbnail"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-40 w-full rounded-lg border border-border bg-surface-2"
    >
      <path
        d={shape.d}
        fill="none"
        stroke="var(--color-accent)"
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
      <circle cx={shape.start[0]} cy={shape.start[1]} r={4.5} fill="var(--color-surface-2)" stroke="var(--color-accent)" strokeWidth={2.5} />
      <circle cx={shape.end[0]} cy={shape.end[1]} r={4.5} fill="var(--color-accent)" stroke="var(--color-surface-2)" strokeWidth={2} />
    </svg>
  );
}
