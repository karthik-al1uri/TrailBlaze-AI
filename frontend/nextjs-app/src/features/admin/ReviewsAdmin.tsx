"use client";

import { useState } from "react";
import { Button, Card, Chip } from "@/components/ui";
import { CONDITION_TAGS, type AccuracyField } from "@/lib/api";
import { setReviewHidden, type AdminReview, type AdminReviews, type ReviewFilter } from "@/lib/adminApi";
import { AdminData, dateOnly } from "./shared";

const FILTERS: { value: ReviewFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "reported", label: "Reported" },
  { value: "hidden", label: "Hidden" },
];
const TAG_LABEL: Record<string, string> = Object.fromEntries(CONDITION_TAGS.map((t) => [t.value, t.label]));
const FIELDS: { key: AccuracyField; label: string }[] = [
  { key: "length", label: "Length" },
  { key: "difficulty", label: "Difficulty" },
  { key: "conditions", label: "Conditions" },
];

function ReviewsBody({ data }: { data: AdminReviews }) {
  const [rows, setRows] = useState<AdminReview[]>(data.reviews);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function hide(r: AdminReview, hidden: boolean) {
    setBusy(r.id);
    setError(null);
    const res = await setReviewHidden(r.id, hidden);
    setBusy(null);
    if (res.status === "error") {
      setError(`Couldn't ${hidden ? "hide" : "unhide"} that review. ${res.message}`);
      return;
    }
    setRows((cur) => cur.map((x) => (x.id === r.id ? { ...x, hidden } : x)));
  }

  const acc = data.accuracy;
  return (
    <div className="space-y-3">
      {acc && (
        <Card data-testid="admin-accuracy">
          <h3 className="text-base font-semibold text-text">Was the trail info accurate?</h3>
          <ul className="mt-1 space-y-0.5">
            {FIELDS.map((f) => (
              <li key={f.key} className="text-sm text-muted">
                {f.label}: {acc[f.key].accurate} accurate, {acc[f.key].inaccurate} inaccurate, {acc[f.key].not_sure} not sure
              </li>
            ))}
          </ul>
        </Card>
      )}
      {error && (
        <p role="alert" data-testid="reviews-error" className="text-sm text-danger">
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No reviews match this filter.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Card className="space-y-1" data-testid="admin-review">
                <p className="text-sm font-semibold text-text">
                  {r.trail_name} <span className="font-normal text-muted">{`· ${r.rating} of 5 · ${dateOnly(r.created_at)}`}</span>
                </p>
                {r.body && <p className="text-sm text-text">{r.body}</p>}
                {r.condition_tags && r.condition_tags.length > 0 && (
                  <p className="text-sm text-muted">{r.condition_tags.map((t) => TAG_LABEL[t] ?? t).join(", ")}</p>
                )}
                <p className="text-sm text-muted">
                  {r.report_count} {r.report_count === 1 ? "report" : "reports"}
                  {r.hidden && <span className="font-semibold text-warning">{" · Hidden"}</span>}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy === r.id}
                  onClick={() => void hide(r, !r.hidden)}
                  data-testid={r.hidden ? "review-unhide" : "review-hide"}
                  aria-label={`${r.hidden ? "Unhide" : "Hide"} review of ${r.trail_name}`}
                >
                  {r.hidden ? "Unhide" : "Hide"}
                </Button>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ReviewsAdmin() {
  const [filter, setFilter] = useState<ReviewFilter>("all");
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Filter reviews" className="flex gap-2">
        {FILTERS.map((f) => (
          <Chip key={f.value} selected={filter === f.value} onClick={() => setFilter(f.value)}>
            {f.label}
          </Chip>
        ))}
      </div>
      <AdminData<AdminReviews>
        key={filter}
        path={`reviews?filter=${filter}&limit=100`}
        title="Reviews"
        emptyTitle="No reviews yet"
        emptyText="Reviews show up here once hikers write them."
      >
        {(d) => <ReviewsBody data={d} />}
      </AdminData>
    </div>
  );
}
