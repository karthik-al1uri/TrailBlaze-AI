"use client";

import { X } from "lucide-react";
import type { MapTrail } from "@/lib/api";
import { DifficultyBadge, IconButton, formatTrailMeta } from "@/components/ui";

interface ClusterDrawerProps {
  trails: MapTrail[];
  onTrailSelect: (trail: MapTrail) => void;
  onClose: () => void;
}

/** Trails in a small cluster. Renders inside the panel or sheet, over the bottom of the tab. */
export default function ClusterDrawer({ trails, onTrailSelect, onClose }: ClusterDrawerProps) {
  return (
    <section
      aria-label="Trails in this area"
      data-testid="cluster-drawer"
      className="absolute inset-x-0 bottom-0 max-h-72 overflow-y-auto rounded-t-lg border-t border-border bg-surface shadow-2"
    >
      <div className="flex items-center justify-between pl-4">
        <h3 className="text-base font-semibold text-text">{trails.length} trails in this area</h3>
        <IconButton aria-label="Close trails in this area" onClick={onClose}>
          <X className="size-5" aria-hidden="true" />
        </IconButton>
      </div>
      <ul className="space-y-2 px-4 pb-4">
        {trails.map((trail, i) => (
          <li key={`${trail.trail_id ?? trail.name}-${i}`}>
            <button
              type="button"
              onClick={() => onTrailSelect(trail)}
              className="min-h-11 w-full rounded-lg border border-border bg-surface px-3 py-2 text-left hover:bg-surface-2"
            >
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-base font-semibold text-text">{trail.name}</span>
                <DifficultyBadge difficulty={trail.difficulty} />
              </span>
              <span className="block truncate text-sm text-muted">{formatTrailMeta(trail) || "No details yet"}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
