"use client";

import { Card } from "@/components/ui";
import type { AdminOverview } from "@/lib/adminApi";
import { AdminData, dayLabel } from "./shared";

function Tile({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Card className="p-3" data-testid={testId}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-text">{value}</dd>
    </Card>
  );
}

const money = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;
const count = (n: number) => n.toLocaleString("en-US");

/** A horizontal bar per row. The numbers are printed, so the bars are decoration for sighted readers. */
function BarChart({ title, rows }: { title: string; rows: { label: string; value: number; text: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <Card>
      <h2 className="text-base font-semibold text-text">{title}</h2>
      <ul className="mt-2 space-y-1" aria-label={title}>
        {rows.map((r) => (
          <li key={r.label} className="grid grid-cols-[3.5rem_1fr_4.5rem] items-center gap-2 text-xs text-text">
            <span className="text-muted">{r.label}</span>
            <span className="h-3 overflow-hidden rounded-sm bg-surface-2" aria-hidden="true">
              <span className="block h-full rounded-sm bg-accent" style={{ width: `${(r.value / max) * 100}%` }} />
            </span>
            <span className="text-right">{r.text}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function OverviewBody({ o }: { o: AdminOverview }) {
  const days = o.ai_by_day;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Tile label="Users" value={count(o.users_total)} testId="kpi-users" />
        <Tile label="AI enabled" value={count(o.users_ai_enabled)} />
        <Tile label="Active, 7 days" value={count(o.active_users_7d)} />
        <Tile label="AI cost, total" value={money(o.ai_cost_total_usd)} />
        <Tile label="Thumbs up rate" value={o.thumbs.up_rate == null ? "No ratings" : `${Math.round(o.thumbs.up_rate * 100)}%`} />
        <Tile label="Reviews" value={count(o.reviews_total)} />
        <Tile label="Reviews reported" value={count(o.reviews_reported)} />
        <Tile label="App errors, 7 days" value={count(o.client_errors_7d)} />
        <Tile label="New feedback" value={count(o.feedback_new)} />
        <Tile label="Access requests waiting" value={count(o.access_requests_pending ?? 0)} testId="kpi-requests" />
      </dl>
      {(o.ai_models_today ?? []).length > 0 && (
        <Card data-testid="models-today">
          <h2 className="text-base font-semibold text-text">Answers today by model</h2>
          <ul className="mt-2 space-y-1 text-sm text-text">
            {(o.ai_models_today ?? []).map((m) => (
              <li key={m.model}>
                {m.model}: {count(m.calls)}
                {m.fallbacks > 0 ? ` (${count(m.fallbacks)} by fallback)` : ""}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {days.length === 0 ? (
        <Card>
          <p className="text-sm text-muted">No AI calls in this period yet.</p>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <BarChart
            title="AI calls per day"
            rows={days.map((d) => ({ label: dayLabel(d.day), value: d.calls, text: count(d.calls) }))}
          />
          <BarChart
            title="AI cost per day"
            rows={days.map((d) => ({ label: dayLabel(d.day), value: d.cost_usd, text: money(d.cost_usd) }))}
          />
        </div>
      )}
    </div>
  );
}

export default function Overview() {
  return (
    <AdminData<AdminOverview>
      path="overview?days=14"
      title="Overview"
      emptyTitle="No data yet"
      emptyText="Numbers show up here once people use the app."
    >
      {(o) => <OverviewBody o={o} />}
    </AdminData>
  );
}
