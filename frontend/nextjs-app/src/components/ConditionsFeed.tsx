"use client";

import { useEffect, useState } from "react";
import { ErrorState } from "@/components/ui";
import { fetchRecentConditions, type RecentCondition } from "@/lib/api";

const CONDITION_STYLES: Record<string, string> = {
  Clear: "bg-success-subtle text-success",
  Muddy: "bg-warning-subtle text-warning",
  Snow: "bg-surface-2 text-text",
  Icy: "bg-surface-2 text-text",
  "Downed Tree": "bg-warning-subtle text-warning",
  "Washed Out": "bg-danger-subtle text-danger",
};

function timeAgo(isoString: string): string {
  const diff = Date.now() - new Date(isoString).getTime();
  if (Number.isNaN(diff)) return "";
  const mins = Math.max(0, Math.floor(diff / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

interface ConditionsFeedProps {
  /** Receives the trail_id when the report has one, else the trail name. */
  onTrailClick?: (ref: string) => void;
}

/** Recent trail condition reports. The list scrolls inside its own capped box (H6). */
export default function ConditionsFeed({ onTrailClick }: ConditionsFeedProps) {
  const [conditions, setConditions] = useState<RecentCondition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    fetchRecentConditions(12).then((res) => {
      if (!current) return;
      setError(res.status === "error" ? res.message : null);
      setConditions(res.status === "error" ? [] : res.data);
      setLoading(false);
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  if (error) {
    return (
      <ErrorState
        title="Couldn't load conditions"
        message={error}
        onRetry={() => {
          setLoading(true);
          setAttempt((n) => n + 1);
        }}
      />
    );
  }
  if (loading) return <p role="status" className="px-1 py-2 text-sm text-muted">Loading conditions…</p>;
  if (!conditions.length) return <p className="px-1 py-2 text-sm text-muted">No trail conditions reported yet.</p>;

  return (
    <ul className="max-h-60 space-y-2 overflow-y-auto" data-testid="conditions-feed">
      {conditions.map((c, i) => (
        <li
          key={`${c.trail_id ?? c.trail_name}-${c.reported_at}-${i}`}
          className="flex items-start gap-2 rounded-sm border border-border bg-surface px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => onTrailClick?.(c.trail_id ?? c.trail_name)}
              className="block min-h-11 w-full truncate text-left text-sm font-semibold text-text hover:text-accent"
            >
              {c.trail_name}
            </button>
            <div className="mt-0.5 flex items-center gap-2">
              <span className={`rounded-sm px-2 text-xs font-semibold ${CONDITION_STYLES[c.condition] ?? "bg-surface-2 text-muted"}`}>
                {c.condition}
              </span>
              {c.note && <span className="truncate text-xs text-muted">{c.note}</span>}
            </div>
          </div>
          <span className="shrink-0 text-xs text-muted">{timeAgo(c.reported_at)}</span>
        </li>
      ))}
    </ul>
  );
}
