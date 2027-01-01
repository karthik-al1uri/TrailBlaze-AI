import { Heart } from "lucide-react";
import type { MapTrail } from "@/lib/api";
import { cn } from "./cn";
import { IconButton } from "./IconButton";

const DIFFICULTY_STYLES: Record<string, { label: string; className: string }> = {
  easy: { label: "Easy", className: "bg-success-subtle text-success" },
  moderate: { label: "Moderate", className: "bg-warning-subtle text-warning" },
  hard: { label: "Hard", className: "bg-danger-subtle text-danger" },
};

/**
 * Difficulty as a text label (always) on a colored chip. With "Ski-style difficulty" on (html[data-ski])
 * a small circle, square or diamond sits before the label; the switch is CSS only, so there is no flash.
 */
export function DifficultyBadge({ difficulty }: { difficulty?: string }) {
  const key = (difficulty ?? "").trim().toLowerCase();
  const known = key in DIFFICULTY_STYLES;
  const style = DIFFICULTY_STYLES[key] ?? { label: "Unrated", className: "bg-surface-2 text-muted" };
  return (
    <span
      data-testid="difficulty-badge"
      data-difficulty={known ? key : "unrated"}
      className={cn(
        "diff-badge inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-semibold",
        known ? `d-${key}` : "d-unrated",
        style.className,
      )}
    >
      <span aria-hidden="true" className="dshape" />
      {style.label}
    </span>
  );
}

/** "0.7 mi · 357 ft gain · Boulder". `place` replaces the town the record carries (which is often a whole region). */
export function formatTrailMeta(trail: MapTrail, place?: string): string {
  const parts: string[] = [];
  if (typeof trail.length_miles === "number") parts.push(`${trail.length_miles.toFixed(1)} mi`);
  if (typeof trail.elevation_gain_ft === "number") {
    parts.push(`${Math.round(trail.elevation_gain_ft).toLocaleString("en-US")} ft gain`);
  }
  const where = place || trail.nearby_city || trail.location;
  if (where) parts.push(where);
  return parts.join(" · ");
}

export interface TrailCardProps {
  trail: MapTrail;
  selected?: boolean;
  saved?: boolean;
  onSelect?: (trail: MapTrail) => void;
  onToggleSave?: (trail: MapTrail) => void;
  /** Short label under the meta line (for example "Above your fitness level"). */
  flag?: string;
  /** Replaces the meta line (length, elevation, town). */
  meta?: string;
  /** Quieter surface (surface-2). Text keeps full contrast: no opacity. */
  subdued?: boolean;
  /** The pointer is over this trail's pin on the map. */
  highlighted?: boolean;
  /** The pointer or keyboard focus entered (true) or left (false) the card: the map marks the pin. */
  onHoverChange?: (hover: boolean) => void;
  className?: string;
}

/** Compact trail row. Presentational only: no data fetching. */
export function TrailCard({
  trail,
  selected = false,
  saved = false,
  onSelect,
  onToggleSave,
  flag,
  meta: metaOverride,
  subdued = false,
  highlighted = false,
  onHoverChange,
  className,
}: TrailCardProps) {
  const meta = metaOverride ?? formatTrailMeta(trail);
  return (
    <article
      data-testid="trail-card"
      data-highlighted={highlighted || undefined}
      onPointerEnter={onHoverChange ? () => onHoverChange(true) : undefined}
      onPointerLeave={onHoverChange ? () => onHoverChange(false) : undefined}
      onFocus={onHoverChange ? () => onHoverChange(true) : undefined}
      onBlur={onHoverChange ? () => onHoverChange(false) : undefined}
      className={cn(
        "relative flex min-h-18 items-center gap-2 rounded-lg border border-border py-2 pl-3 pr-1 text-text transition-shadow duration-200 ease-out hover:shadow-1",
        subdued ? "bg-surface-2" : "bg-surface",
        selected && "border-l-4 border-l-accent",
        highlighted && "border-accent shadow-1 ring-2 ring-accent",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-base font-semibold">
          {/* Stretched button: the whole card is one click target. */}
          <button
            type="button"
            title={trail.name}
            onClick={() => onSelect?.(trail)}
            aria-current={selected || undefined}
            // Padding grows the button to a 44px target; the negative margin keeps the card compact.
            className="-my-2.5 block w-full truncate py-2.5 text-left after:absolute after:inset-0 after:rounded-lg after:content-['']"
          >
            {trail.name}
          </button>
        </h3>
        <div className="mt-0.5 flex min-w-0 items-center gap-2">
          <span className="shrink-0"><DifficultyBadge difficulty={trail.difficulty} /></span>
          {meta && <p className="min-w-0 truncate text-sm text-muted">{meta}</p>}
        </div>
        {flag && <p className="mt-0.5 text-xs font-semibold text-warning">{flag}</p>}
      </div>
      <IconButton
        aria-label={saved ? `Remove ${trail.name} from saved` : `Save ${trail.name}`}
        pressed={saved}
        onClick={() => onToggleSave?.(trail)}
        className="relative"
        data-testid="save-trail"
      >
        <Heart className="size-5" fill={saved ? "currentColor" : "none"} aria-hidden="true" />
      </IconButton>
    </article>
  );
}
