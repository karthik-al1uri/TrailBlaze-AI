"use client";

import { useId, useState } from "react";

const SIZE = 64;
const STROKE = 6;
const R = (SIZE - STROKE) / 2;
const C = 2 * Math.PI * R;

/** The whole number shown for a score: 94.6 is "95". */
export function scoreLabel(score: number): string {
  return String(Math.round(Math.max(0, Math.min(100, score))));
}

/**
 * The TrailBlaze score as a ring with a whole number, and a "What's this?" disclosure that says, in
 * plain words, what the score weighs (the real inputs of backend/app/services/scoring.py). Opens with
 * Enter or Space, closes the same way or with Escape.
 */
export default function ScoreRing({ score }: { score: number }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = scoreLabel(score);
  const filled = (Number(label) / 100) * C;
  return (
    <div data-testid="score" className="space-y-2" onKeyDown={(e) => e.key === "Escape" && open && setOpen(false)}>
      <div className="flex items-center gap-3">
        <div className="relative shrink-0" style={{ width: SIZE, height: SIZE }} role="img" aria-label={`TrailBlaze score ${label} out of 100`}>
          <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true" className="-rotate-90">
            <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" strokeWidth={STROKE} className="stroke-surface-2" />
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={R}
              fill="none"
              strokeWidth={STROKE}
              strokeLinecap="round"
              strokeDasharray={`${filled} ${C}`}
              className="stroke-accent"
            />
          </svg>
          <span data-testid="score-value" className="absolute inset-0 flex items-center justify-center text-lg font-semibold text-text">
            {label}
          </span>
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-text">TrailBlaze score</p>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={id}
            data-testid="score-explain"
            className="-ml-2 inline-flex min-h-11 items-center rounded-md px-2 text-sm font-semibold text-accent underline underline-offset-2 hover:text-accent-hover"
          >
            What&apos;s this?
          </button>
        </div>
      </div>
      <div id={id} hidden={!open} data-testid="score-explainer" className="rounded-sm bg-surface-2 px-3 py-2 text-sm text-text">
        <p>
          A score out of 100 to help compare trails. It weighs the trail&apos;s length and climb, its surface and whether dogs are
          allowed, today&apos;s weather (temperature, wind and rain), ratings from real reviews, and how reliable the trail&apos;s
          data is.
        </p>
        <p className="mt-1 text-muted">It is a rough guide, not a safety rating. Check conditions before you go.</p>
      </div>
    </div>
  );
}
