"use client";

import { useId } from "react";
import { cn } from "@/components/ui/cn";
import { setSkiStyle, useSkiStyle } from "@/lib/skiStyle";

const SAMPLES = [
  { key: "easy", label: "Easy" },
  { key: "moderate", label: "Moderate" },
  { key: "hard", label: "Hard" },
] as const;

/** "Ski-style difficulty": off by default, kept in this browser. A native checkbox with switch semantics. */
export default function SkiStyleControl() {
  const id = useId();
  const on = useSkiStyle();
  return (
    <div>
      <label htmlFor={id} className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span className="text-base text-text">Ski-style difficulty</span>
        <span className="relative inline-flex h-7 w-12 shrink-0 items-center">
          <input
            id={id}
            type="checkbox"
            role="switch"
            checked={on}
            onChange={(e) => setSkiStyle(e.target.checked)}
            data-testid="ski-style-toggle"
            className="peer absolute inset-0 size-full cursor-pointer appearance-none rounded-full border border-border-strong bg-surface-2 transition-colors duration-200 ease-out checked:border-accent checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          />
          <span
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute left-1 size-5 rounded-full bg-text transition-transform duration-200 ease-out peer-checked:translate-x-5 peer-checked:bg-on-accent",
            )}
          />
        </span>
      </label>
      <p className="text-sm text-muted">
        Show difficulty as a green circle, blue square or black diamond, on pins and labels. Words stay on every label.
      </p>
      <ul className="mt-2 flex flex-wrap gap-3" aria-label="Shapes in this style" data-testid="ski-preview">
        {SAMPLES.map((s) => (
          <li key={s.key} className={cn("flex items-center gap-2 text-sm text-text", `d-${s.key}`)}>
            <span aria-hidden="true" className="dshape" />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
