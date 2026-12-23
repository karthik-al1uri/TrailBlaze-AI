import { Heart } from "lucide-react";
import type { MapTrail } from "@/lib/api";
import { cn } from "./cn";
import { IconButton } from "./IconButton";

const DIFFICULTY_STYLES: Record<string, { label: string; className: string }> = {
  easy: { label: "Easy", className: "bg-success-subtle text-success" },
  moderate: { label: "Moderate", className: "bg-warning-subtle text-warning" },
  hard: { label: "Hard", className: "bg-danger-subtle text-danger" },
};

export function DifficultyBadge({ difficulty }: { difficulty?: string }) {
  const style = DIFFICULTY_STYLES[(difficulty ?? "").trim().toLowerCase()] ?? {
    label: "Unrated",
    className: "bg-surface-2 text-muted",
  };
  return (
    <span
      data-testid="difficulty-badge"
      className={cn(
        "inline-flex items-center rounded-sm px-2 py-0.5 text-xs font-semibold",
        style.className,
      )}
    >
      {style.label}
    </span>
  );
}

export function formatTrailMeta(trail: MapTrail): string {
  const parts: string[] = [];
  if (typeof trail.length_miles === "number") parts.push(`${trail.length_miles.toFixed(1)} mi`);
  if (typeof trail.elevation_gain_ft === "number") {
    parts.push(`${Math.round(trail.elevation_gain_ft).toLocaleString("en-US")} ft gain`);
  }
  const place = trail.nearby_city || trail.location;
  if (place) parts.push(place);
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
  /** Quieter surface (surface-2). Text keeps full contrast: no opacity. */
  subdued?: boolean;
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
  subdued = false,
  className,
}: TrailCardProps) {
  const meta = formatTrailMeta(trail);
  return (
    <article
      data-testid="trail-card"
      className={cn(
        "relative flex min-h-18 items-center gap-2 rounded-lg border border-border py-2 pl-3 pr-1 text-text transition-shadow duration-200 ease-out hover:shadow-1",
        subdued ? "bg-surface-2" : "bg-surface",
        selected && "border-l-4 border-l-accent",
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
