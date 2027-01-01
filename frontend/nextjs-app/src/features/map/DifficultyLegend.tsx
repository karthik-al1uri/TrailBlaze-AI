"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronUp } from "lucide-react";
import { cn } from "@/components/ui/cn";

const ENTRIES = [
  { key: "easy", label: "Easy" },
  { key: "moderate", label: "Moderate" },
  { key: "hard", label: "Hard" },
  { key: "unrated", label: "Unrated" },
] as const;

/**
 * A small "Difficulty" chip over the map. Tap it to see what the pin colors (or, with ski style on,
 * the circle, square and diamond) mean. The shapes come from the same CSS the pins use, so the
 * legend always follows the active style.
 */
export default function DifficultyLegend() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <div ref={root} data-testid="map-legend" className="flex flex-col items-end gap-1">
      {open && (
        <ul
          id={id}
          aria-label="Difficulty"
          data-testid="legend-list"
          className="legend-in flex flex-col gap-1 rounded-sm bg-surface px-3 py-2 text-xs text-text shadow-1"
        >
          {ENTRIES.map((e) => (
            <li key={e.key} className={cn("flex items-center gap-2 py-0.5", `d-${e.key}`)}>
              <span aria-hidden="true" className="dshape" />
              {e.label}
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-testid="legend-chip"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 items-center gap-1 rounded-full bg-surface px-3 text-xs font-semibold text-text shadow-1 md:min-h-9"
      >
        Difficulty
        <ChevronUp className={cn("size-3.5 transition-transform duration-200 ease-out", !open && "rotate-180")} aria-hidden="true" />
      </button>
    </div>
  );
}
