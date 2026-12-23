"use client";

import { Mountain } from "lucide-react";
import { Skeleton } from "@/components/ui";
import { projectRoute } from "@/features/trail/RouteThumbnail";
import type { PreviewState } from "./previews";

/**
 * A small drawn route (no map tiles): the trail's own outline on a quiet surface.
 * Says plainly when there is no route to draw.
 */
export default function RoutePreview({ preview, name, className = "h-24 w-full" }: { preview: PreviewState; name: string; className?: string }) {
  if (preview.state === "loading") return <Skeleton className={className} />;
  const shape = preview.state === "ok" ? projectRoute(preview.paths) : null;
  if (!shape) {
    return (
      <div
        data-testid="route-preview-empty"
        className={`${className} flex flex-col items-center justify-center gap-1 rounded-sm border border-border bg-surface-2 px-2 text-center`}
      >
        <Mountain className="size-5 text-muted" aria-hidden="true" />
        <p className="text-xs text-muted">{preview.state === "error" ? "Route map unavailable" : "No route map yet"}</p>
      </div>
    );
  }
  return (
    <svg
      role="img"
      aria-label={`Route of ${name}`}
      data-testid="route-preview"
      viewBox="0 0 320 160"
      preserveAspectRatio="xMidYMid meet"
      className={`${className} rounded-sm border border-border bg-surface-2`}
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
      <circle cx={shape.start[0]} cy={shape.start[1]} r={5} fill="var(--color-surface-2)" stroke="var(--color-accent)" strokeWidth={2.5} />
      <circle cx={shape.end[0]} cy={shape.end[1]} r={5} fill="var(--color-accent)" stroke="var(--color-surface-2)" strokeWidth={2} />
    </svg>
  );
}
