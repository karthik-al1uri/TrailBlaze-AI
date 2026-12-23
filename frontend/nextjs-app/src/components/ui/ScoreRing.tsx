import { cn } from "./cn";

export interface ScoreRingProps {
  /** TrailBlaze score, 0 to 100. */
  score: number;
  /** Pixel size of the ring (default 44). */
  size?: number;
  className?: string;
}

/** A ring filled to the score with the number inside. The number is 12px or larger. */
export function ScoreRing({ score, size = 44, className }: ScoreRingProps) {
  const value = Math.max(0, Math.min(100, Math.round(score)));
  const stroke = 4;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <span
      role="img"
      aria-label={`TrailBlaze score ${value} out of 100`}
      data-testid="score-ring"
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" focusable="false" className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} style={{ stroke: "var(--color-surface-2)" }} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${(c * value) / 100} ${c}`}
          style={{ stroke: "var(--color-accent)" }}
        />
      </svg>
      <span aria-hidden="true" className="absolute text-xs font-semibold text-text">
        {value}
      </span>
    </span>
  );
}
