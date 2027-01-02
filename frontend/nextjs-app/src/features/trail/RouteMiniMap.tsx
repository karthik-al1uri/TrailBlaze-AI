"use client";

import { useMemo, useState } from "react";
import { BASE_LAYERS, type BaseLayerDef, type MapBase } from "@/features/map/layers";
import { TILE, VIEW_H, VIEW_W, fitView } from "./geometry";

type LngLat = [number, number];

/** Satellite first (the same Esri imagery as the main map), then the topo and street maps when tiles do not load. */
const PROVIDERS: { base: MapBase; credit: string }[] = [
  { base: "satellite", credit: "Imagery © Esri" },
  { base: "topo", credit: "© OpenTopoMap, OpenStreetMap contributors" },
  { base: "map", credit: "© OpenStreetMap contributors" },
];

/** Points kept for the drawn line; the picture is a few hundred pixels wide. */
const MAX_POINTS = 600;
/** The pointer counts as "on the route" within this many view pixels. */
const HOVER_RADIUS = 26;

function tileUrl(def: BaseLayerDef, x: number, y: number, z: number): string {
  return def.url
    .replace("{s}", "abc"[(x + y) % 3])
    .replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y));
}

export interface ProfilePos {
  lat: number;
  lng: number;
}

interface RouteMiniMapProps {
  name: string;
  paths: LngLat[][];
  start?: { lat: number; lng: number } | null;
  end?: { lat: number; lng: number } | null;
  testId?: string;
  /** Profile positions along the route; with `onActiveIndex` the map can be hovered or dragged to scrub. */
  profile?: (ProfilePos | null)[];
  activeIndex?: number | null;
  onActiveIndex?: (i: number | null) => void;
}

/**
 * A small map of the route: satellite tiles behind an SVG overlay with the route in the accent colour
 * and start and end markers. Plain tile images (lazy) and SVG, no map library, so it costs no JS.
 * Tiles that fail move on to the topo map, then the street map, then the bare route on a flat card.
 */
export default function RouteMiniMap({ name, paths, start, end, testId = "route-thumbnail", profile, activeIndex, onActiveIndex }: RouteMiniMapProps) {
  const [providerIdx, setProviderIdx] = useState(0);
  const [tilesFailed, setTilesFailed] = useState(false);

  const shape = useMemo(() => {
    const all = paths.filter((p) => p.length > 0);
    if (all.length === 0) return null;
    const total = all.reduce((n, p) => n + p.length, 0);
    const step = Math.max(1, Math.ceil(total / MAX_POINTS));
    const thinned = all.map((p) => p.filter((_, i) => i % step === 0 || i === p.length - 1));
    const view = fitView([...thinned.flat(), ...(start ? [[start.lng, start.lat] as LngLat] : []), ...(end ? [[end.lng, end.lat] as LngLat] : [])]);
    if (!view) return null;
    const pt = (lng: number, lat: number): LngLat => {
      const [x, y] = view.project(lng, lat);
      return [+x.toFixed(1), +y.toFixed(1)];
    };
    const d = thinned.map((p) => p.map(([lng, lat], i) => `${i === 0 ? "M" : "L"}${pt(lng, lat).join(" ")}`).join("")).join("");
    const first = thinned[0][0];
    const lastPath = thinned[thinned.length - 1];
    const last = lastPath[lastPath.length - 1];
    return {
      view,
      d,
      start: start ? pt(start.lng, start.lat) : pt(first[0], first[1]),
      end: end ? pt(end.lng, end.lat) : pt(last[0], last[1]),
    };
  }, [paths, start, end]);

  const projected = useMemo(
    () => (shape && profile ? profile.map((p) => (p ? shape.view.project(p.lng, p.lat) : null)) : null),
    [shape, profile],
  );

  if (!shape) return null;
  const provider = PROVIDERS[providerIdx];
  const def = BASE_LAYERS[provider.base];
  const scrub = !!onActiveIndex && !!projected && projected.some(Boolean);
  const active = activeIndex != null && projected ? projected[activeIndex] : null;

  function onTileError() {
    if (providerIdx < PROVIDERS.length - 1) setProviderIdx(providerIdx + 1);
    else setTilesFailed(true);
  }

  function pick(e: React.PointerEvent<HTMLDivElement>) {
    if (!projected || !onActiveIndex) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * VIEW_W;
    const y = ((e.clientY - r.top) / r.height) * VIEW_H;
    let best = -1;
    let bestD = HOVER_RADIUS * HOVER_RADIUS;
    projected.forEach((p, i) => {
      if (!p) return;
      const dd = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (dd < bestD) {
        bestD = dd;
        best = i;
      }
    });
    onActiveIndex(best >= 0 ? best : null);
  }

  return (
    <div
      role="img"
      aria-label={`Route of ${name}`}
      data-testid={testId}
      data-provider={tilesFailed ? "none" : provider.base}
      onPointerMove={scrub ? pick : undefined}
      onPointerDown={scrub ? pick : undefined}
      onPointerLeave={scrub ? () => onActiveIndex?.(null) : undefined}
      className={`relative aspect-[2/1] w-full overflow-hidden rounded-lg border border-border bg-surface-2${scrub ? " touch-pan-y" : ""}`}
    >
      {!tilesFailed &&
        shape.view.tiles.map((t) => (
          // eslint-disable-next-line @next/next/no-img-element -- map tiles from public tile servers
          <img
            key={`${provider.base}-${t.z}-${t.x}-${t.y}-${t.left}`}
            src={tileUrl(def, t.x, t.y, t.z)}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={onTileError}
            className="pointer-events-none absolute max-w-none select-none"
            style={{
              left: `${(t.left / VIEW_W) * 100}%`,
              top: `${(t.top / VIEW_H) * 100}%`,
              width: `${(TILE / VIEW_W) * 100}%`,
              height: `${(TILE / VIEW_H) * 100}%`,
            }}
          />
        ))}
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} aria-hidden="true" className="absolute inset-0 h-full w-full">
        <path
          d={shape.d}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          style={{ filter: "drop-shadow(0 0 1.5px #fff) drop-shadow(0 0 1.5px #fff)" }}
        />
        <circle data-testid="route-start" cx={shape.start[0]} cy={shape.start[1]} r={6} fill="#fff" stroke="var(--color-accent)" strokeWidth={3} />
        <circle data-testid="route-end" cx={shape.end[0]} cy={shape.end[1]} r={6} fill="var(--color-accent)" stroke="#fff" strokeWidth={3} />
        {active && (
          <circle data-testid="route-scrub-dot" cx={active[0]} cy={active[1]} r={7} fill="var(--color-accent)" stroke="#fff" strokeWidth={3.5} />
        )}
      </svg>
      {!tilesFailed && (
        <span className="pointer-events-none absolute bottom-0 right-0 rounded-tl bg-surface px-1.5 text-xs text-muted">{provider.credit}</span>
      )}
    </div>
  );
}
