"use client";

import { useMemo } from "react";
import type { ProfileSection } from "./routeData";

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
}

/**
 * Elevation along the whole route. Each mapped section is its own line, in order along the x-axis;
 * the gap between two sections is marked with a dashed vertical rule instead of a joining line.
 */
export default function ElevationProfile({ sections, totalMi, minFt, maxFt }: ElevationProfileProps) {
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
    return { lines, breaks, xTicks, yTicks, base };
  }, [sections, totalMi, minFt, maxFt]);

  const label = `Elevation profile over ${totalMi.toFixed(1)} miles, from ${Math.round(minFt).toLocaleString("en-US")} to ${Math.round(maxFt).toLocaleString("en-US")} feet${sections.length > 1 ? `, in ${sections.length} sections` : ""}`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={label}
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
    </svg>
  );
}
