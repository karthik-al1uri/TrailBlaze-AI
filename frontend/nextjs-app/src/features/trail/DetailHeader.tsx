"use client";

import { ArrowLeft, Flag, GitCompare, Heart, Share2 } from "lucide-react";
import { DifficultyBadge, IconButton } from "@/components/ui";
import type { MapTrail } from "@/lib/api";

const SOURCE_LABEL: Record<string, string> = {
  cotrex: "COTREX",
  usfs: "USFS",
  osm: "OpenStreetMap",
  nps: "NPS",
};

export interface DetailHeaderProps {
  trail: MapTrail;
  isFavorite: boolean;
  isComparing: boolean;
  onBack: () => void;
  onToggleFavorite: () => void;
  onShare: () => void;
  onCompare: () => void;
  onReport: () => void;
}

/** Back, name (h2), difficulty, source, and the Save / Share / Compare / Report actions. */
export default function DetailHeader({ trail, isFavorite, isComparing, onBack, onToggleFavorite, onShare, onCompare, onReport }: DetailHeaderProps) {
  const source = trail.source ? SOURCE_LABEL[trail.source.toLowerCase()] ?? trail.source : null;
  const place = trail.nearby_city || trail.location?.split(",")[0];
  return (
    <header className="shrink-0 border-b border-border px-1 pb-2">
      <div className="flex items-start gap-1">
        <IconButton aria-label="Back" onClick={onBack} data-testid="detail-back">
          <ArrowLeft className="size-5" aria-hidden="true" />
        </IconButton>
        <h2 data-testid="detail-title" className="line-clamp-2 min-w-0 flex-1 pt-2.5 text-lg font-semibold text-text">
          {trail.name}
        </h2>
        <div className="flex shrink-0">
          <IconButton
            aria-label={isFavorite ? "Remove from saved" : "Save trail"}
            pressed={isFavorite}
            onClick={onToggleFavorite}
            data-testid="save-trail"
          >
            <Heart className="size-5" fill={isFavorite ? "currentColor" : "none"} aria-hidden="true" />
          </IconButton>
          <IconButton aria-label="Share trail link" onClick={onShare} data-testid="share-trail">
            <Share2 className="size-5" aria-hidden="true" />
          </IconButton>
          <IconButton
            aria-label={isComparing ? "Added to compare" : "Add to compare"}
            pressed={isComparing}
            onClick={onCompare}
            data-testid="compare-trail"
          >
            <GitCompare className="size-5" aria-hidden="true" />
          </IconButton>
          <IconButton aria-label="Report a problem with this trail" onClick={onReport} data-testid="detail-report-problem">
            <Flag className="size-5" aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 text-sm text-muted">
        <DifficultyBadge difficulty={trail.difficulty} />
        {source && <span>{source}</span>}
        {place && (
          <>
            {source && <span aria-hidden="true">·</span>}
            <span>{place}</span>
          </>
        )}
      </div>
    </header>
  );
}
