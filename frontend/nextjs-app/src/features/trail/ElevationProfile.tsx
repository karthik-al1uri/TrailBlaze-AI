"use client";

import { useMemo, useRef } from "react";
import type { ProfilePoint, ProfileSection } from "./routeData";

const W = 360;
const H = 150;
const PAD = { l: 48, r: 12, t: 10, b: 26 };

interface ElevationProfileProps {
  sections: ProfileSection[];
  /** Length of the x-axis in miles. */
  totalMi: number;
  /** Elevation range in feet. */
  minFt: number;
  maxFt: number;
  /** Index into the flattened points of every section; the scrub position. Null = none. */
  activeIndex?: number | null;
  /** Called while the pointer drags or hovers along the chart and on arrow keys. Makes the chart scrubbable. */
  onActiveIndex?: (i: number | null) => void;
}

/** Every point of every section, in order: the index space of the scrub position. */
export function flattenSections(sections: ProfileSection[]): ProfilePoint[] {
  return sections.flatMap((s) => s.points);
}

/**
 * Elevation along the whole route. Each mapped section is its own line, in order along the x-axis;
 * the gap between two sections is marked with a dashed vertical rule instead of a joining line.
 */
export default function ElevationProfile({ sections, totalMi, minFt, maxFt, activeIndex = null, onActiveIndex }: ElevationProfileProps) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useMemo(() => {
    const plotW = W - PAD.l - PAD.r;
    const plotH = H - PAD.t - PAD.b;
    const span = Math.max(totalMi, 0.01);
    const range = Math.max(maxFt - minFt, 1);
    const x = (d: number) => PAD.l + (d / span) * plotW;
    const y = (e: number) => PAD.t + plotH - ((e - minFt) / range) * plotH;
    const base = PAD.t + plotH;

    const lines = sections.map((s) => {
      const pts = s.points.map((p) => `${x(p.d).toFixed(1)},${y(p.e).toFixed(1)}`);
      const first = s.points[0];
      const last = s.points[s.points.length - 1];
      return {
        line: `M${pts.join("L")}`,
        area: `M${pts.join("L")}L${x(last.d).toFixed(1)},${base}L${x(first.d).toFixed(1)},${base}Z`,
      };
    });
    const breaks = sections.slice(1).map((s) => x(s.points[0].d));
    const xTicks = [0, span / 2, span].map((d) => ({ x: x(d), label: `${d.toFixed(1)} mi` }));
    const mid = (minFt + maxFt) / 2;
    const yTicks = [minFt, mid, maxFt].map((e) => ({ y: y(e), label: Math.round(e).toLocaleString("en-US") }));
    const flat = flattenSections(sections);
    const xs = flat.map((p) => x(p.d));
    const ys = flat.map((p) => y(p.e));
    return { lines, breaks, xTicks, yTicks, base, flat, xs, ys };
  }, [sections, totalMi, minFt, maxFt]);

  const label = `Elevation profile over ${totalMi.toFixed(1)} miles, from ${Math.round(minFt).toLocaleString("en-US")} to ${Math.round(maxFt).toLocaleString("en-US")} feet${sections.length > 1 ? `, in ${sections.length} sections` : ""}`;

  const n = chart.flat.length;
  const scrub = !!onActiveIndex && n > 1;
  const at = activeIndex != null && activeIndex >= 0 && activeIndex < n ? activeIndex : null;
  const cur = at !== null ? chart.flat[at] : null;

  function nearest(clientX: number): number {
    const r = box.current!.getBoundingClientRect();
    const xv = ((clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(chart.xs[i] - xv) < Math.abs(chart.xs[best] - xv)) best = i;
    return best;
  }

  function onKey(e: React.KeyboardEvent) {
    if (!onActiveIndex) return;
    const big = Math.max(1, Math.round(n / 10));
    const from = at ?? 0;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowUp" ? from + 1
      : e.key === "ArrowLeft" || e.key === "ArrowDown" ? from - 1
      : e.key === "PageUp" ? from + big
      : e.key === "PageDown" ? from - big
      : e.key === "Home" ? 0
      : e.key === "End" ? n - 1
      : null;
    if (e.key === "Escape") {
      onActiveIndex(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    onActiveIndex(Math.max(0, Math.min(n - 1, next)));
  }

  const chartLabel = `${label}`;
  const valueText = cur ? `${cur.d.toFixed(1)} miles, ${Math.round(cur.e).toLocaleString("en-US")} feet` : undefined;

  const svg = (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      role={scrub ? undefined : "img"}
      aria-label={scrub ? undefined : chartLabel}
      aria-hidden={scrub ? true : undefined}
      data-testid="elevation-profile"
      className="h-auto w-full"
    >
      {chart.lines.map((l, i) => (
        <g key={i}>
          <path d={l.area} className="fill-accent/20" />
          <path d={l.line} fill="none" className="stroke-accent" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </g>
      ))}
      {chart.breaks.map((bx, i) => (
        <line
          key={i}
          data-testid="elevation-break"
          x1={bx}
          x2={bx}
          y1={PAD.t}
          y2={chart.base}
          className="stroke-border-strong"
          strokeWidth="1"
          strokeDasharray="3 3"
        />
      ))}
      <line x1={PAD.l} x2={W - PAD.r} y1={chart.base} y2={chart.base} className="stroke-border-strong" strokeWidth="1" />
      {chart.xTicks.map((t, i) => (
        <text
          key={i}
          data-testid="elevation-x-label"
          x={t.x}
          y={H - 8}
          textAnchor={i === 0 ? "start" : i === chart.xTicks.length - 1 ? "end" : "middle"}
          className="fill-muted text-xs"
        >
          {t.label}
        </text>
      ))}
      {chart.yTicks.map((t, i) => (
        <text key={i} x={PAD.l - 6} y={t.y + 4} textAnchor="end" className="fill-muted text-xs">
          {t.label}
        </text>
      ))}
      {at !== null && (
        <g data-testid="elevation-cursor">
          <line x1={chart.xs[at]} x2={chart.xs[at]} y1={PAD.t} y2={chart.base} className="stroke-text" strokeWidth="1" />
          <circle cx={chart.xs[at]} cy={chart.ys[at]} r={5} className="fill-accent stroke-surface" strokeWidth="2" />
        </g>
      )}
    </svg>
  );

  if (!scrub) return svg;
  return (
    <div className="space-y-1">
      <div
        ref={box}
        role="slider"
        tabIndex={0}
        aria-label={`${chartLabel}. Use the arrow keys to move along the route.`}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={n - 1}
        aria-valuenow={at ?? 0}
        aria-valuetext={valueText ?? "No point selected"}
        data-testid="elevation-scrub"
        onKeyDown={onKey}
        onFocus={(e) => at === null && e.currentTarget.matches(":focus-visible") && onActiveIndex?.(0)}
        onBlur={() => onActiveIndex?.(null)}
        onPointerDown={(e) => onActiveIndex?.(nearest(e.clientX))}
        onPointerMove={(e) => onActiveIndex?.(nearest(e.clientX))}
        onPointerLeave={(e) => e.pointerType === "mouse" && document.activeElement !== e.currentTarget && onActiveIndex?.(null)}
        className="cursor-crosshair touch-pan-y rounded-sm"
      >
        {svg}
      </div>
      <p data-testid="elevation-readout" className="min-h-5 text-sm text-muted" aria-hidden="true">
        {cur ? `${cur.d.toFixed(1)} mi, ${Math.round(cur.e).toLocaleString("en-US")} ft` : "Drag along the chart to see the same spot on the map."}
      </p>
    </div>
  );
}
