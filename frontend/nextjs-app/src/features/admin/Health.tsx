"use client";

import { useState } from "react";
import { Button, Card } from "@/components/ui";
import { reportTestError } from "@/lib/clientErrors";
import { AdminData, dateTime, TableScroll, TD, TH } from "./shared";

interface HourRow {
  hour: string;
  client_errors: number;
  user_reports: number;
  ai_calls: number;
  thumbs_up: number;
  thumbs_down: number;
  http_5xx: number;
  ai_failures: number;
}

interface HealthData {
  generated_at: string;
  hours: HourRow[];
  totals: { client_errors: number; user_reports: number; ai_calls: number; thumbs_up: number; thumbs_down: number; http_5xx: number; ai_failures: number };
  thumbs_down_rate: number | null;
  assistant_unavailable: string;
  quota_hits: string;
  ai_latency_ms: { p50: string | number; p95: string | number };
  build: { backend_build_id: string; backend_version: string; last_client_error_build: string | null };
}

function Tile({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Card className="p-3" data-testid={testId}>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-text">{value}</dd>
    </Card>
  );
}

const hourLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", hour12: true });

function FireDrill() {
  const [sent, setSent] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="secondary"
        size="sm"
        data-testid="health-test-error"
        onClick={() => {
          reportTestError();
          setSent(true);
        }}
      >
        Send test frontend error
      </Button>
      {sent && (
        <p role="status" className="text-sm text-muted" data-testid="health-test-sent">
          Sent a report marked FIRE DRILL. It shows under Errors.
        </p>
      )}
    </div>
  );
}

function Body({ d }: { d: HealthData }) {
  const rate = d.thumbs_down_rate == null ? "No ratings" : `${Math.round(d.thumbs_down_rate * 100)}%`;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
        <Tile label="App errors, 24 h" value={String(d.totals.client_errors)} testId="health-errors" />
        <Tile label="Server errors (5xx), 24 h" value={String(d.totals.http_5xx)} testId="health-5xx" />
        <Tile label="AI failures, 24 h" value={String(d.totals.ai_failures)} testId="health-ai-failures" />
        <Tile label="User reports, 24 h" value={String(d.totals.user_reports)} />
        <Tile label="AI calls, 24 h" value={String(d.totals.ai_calls)} />
        <Tile label="Thumbs down rate, 24 h" value={rate} />
        <Tile label="Assistant unavailable" value="See AI failures" />
        <Tile label="Quota hits" value="Not recorded" />
        <Tile label="AI latency p50 / p95" value="Not recorded" />
        <Tile label="Backend build" value={d.build.backend_build_id} testId="health-build" />
        <Tile label="Last error's build" value={d.build.last_client_error_build ?? "None"} />
      </dl>
      <p className="text-sm text-muted">
        Quota hits and AI latency are not stored in the database. Server errors and AI failures (chat answered 503) count only failed requests. They are in the Cloud Run
        request log (see docs/monitoring.md).
      </p>
      <TableScroll label="Counts per hour">
        <table className="w-full min-w-160">
          <caption className="sr-only">Counts per hour, last 24 hours, newest first</caption>
          <thead className="border-b border-border">
            <tr>
              <th scope="col" className={TH}>Hour</th>
              <th scope="col" className={TH}>App errors</th>
              <th scope="col" className={TH}>Server errors</th>
              <th scope="col" className={TH}>AI failures</th>
              <th scope="col" className={TH}>User reports</th>
              <th scope="col" className={TH}>AI calls</th>
              <th scope="col" className={TH}>Thumbs up</th>
              <th scope="col" className={TH}>Thumbs down</th>
            </tr>
          </thead>
          <tbody>
            {[...d.hours].reverse().map((h) => (
              <tr key={h.hour} className="border-b border-border last:border-b-0">
                <td className={`${TD} whitespace-nowrap`}>{hourLabel(h.hour)}</td>
                <td className={TD}>{h.client_errors}</td>
                <td className={TD}>{h.http_5xx}</td>
                <td className={TD}>{h.ai_failures}</td>
                <td className={TD}>{h.user_reports}</td>
                <td className={TD}>{h.ai_calls}</td>
                <td className={TD}>{h.thumbs_up}</td>
                <td className={TD}>{h.thumbs_down}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="text-sm text-muted">Updated {dateTime(d.generated_at)}.</p>
      <FireDrill />
    </div>
  );
}

export default function Health() {
  return (
    <AdminData<HealthData>
      path="health"
      title="Health"
      emptyTitle="No data"
      emptyText="Nothing to show yet."
    >
      {(d) => <Body d={d} />}
    </AdminData>
  );
}
