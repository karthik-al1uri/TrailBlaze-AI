"use client";

import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Card, Modal, useToast } from "@/components/ui";
import {
  CONDITION_TAGS,
  deleteReview,
  fetchReviewSummary,
  fetchReviews,
  reportReview,
  trailRef,
  type AccuracyField,
  type MapTrail,
  type Review,
  type ReviewSummary,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { ReviewForm } from "./ReviewForm";
import { Section } from "./Section";
import { useSessionApi } from "./sessionCache";

const PAGE = 5;
const FETCH_LIMIT = 50; // the API's maximum; "Show more" pages through it without more calls

function Stars({ value, size = "size-4" }: { value: number; size?: string }) {
  return (
    <span className="inline-flex" role="img" aria-label={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((s) => (
        <Star
          key={s}
          aria-hidden="true"
          className={`${size} ${s <= Math.round(value) ? "text-warning" : "text-border-strong"}`}
          fill={s <= Math.round(value) ? "currentColor" : "none"}
        />
      ))}
    </span>
  );
}

const TAG_LABEL: Record<string, string> = Object.fromEntries(CONDITION_TAGS.map((t) => [t.value, t.label]));
const ANSWER_LABEL = { accurate: "Accurate", inaccurate: "Inaccurate", not_sure: "Not sure" } as const;
const FIELD_LABEL: Record<AccuracyField, string> = { length: "Length", difficulty: "Difficulty", conditions: "Conditions" };

const dateLabel = (iso: string | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "";
};

/** How hikers rated the listed length, difficulty and conditions. Nothing when no one answered. */
function AccuracySummary({ s }: { s: ReviewSummary }) {
  const acc = s.accuracy;
  const rows = (Object.keys(FIELD_LABEL) as AccuracyField[]).filter((f) => {
    const c = acc?.[f];
    return !!c && c.accurate + c.inaccurate + c.not_sure > 0;
  });
  if (!acc || rows.length === 0) return null;
  return (
    <div data-testid="accuracy-summary">
      <p className="text-sm font-semibold text-text">Was the trail info accurate?</p>
      <ul className="mt-1 space-y-0.5">
        {rows.map((f) => (
          <li key={f} className="text-sm text-muted">
            {FIELD_LABEL[f]}: {acc[f].accurate} accurate, {acc[f].inaccurate} inaccurate, {acc[f].not_sure} not sure
          </li>
        ))}
      </ul>
    </div>
  );
}

function SummaryBlock({ s }: { s: ReviewSummary }) {
  const themes = Object.entries(s.sentiment_summary?.themes ?? {}).slice(0, 3);
  return (
    <Card className="space-y-2">
      <div className="flex items-center gap-2">
        <Stars value={s.average_rating} />
        <span className="text-base font-semibold text-text">{s.average_rating.toFixed(1)}</span>
        <span className="text-sm text-muted">
          ({s.total_reviews} review{s.total_reviews === 1 ? "" : "s"})
        </span>
      </div>
      <ul className="space-y-1" aria-label="Rating breakdown">
        {[5, 4, 3, 2, 1].map((n) => {
          const count = s.rating_breakdown[n] || 0;
          const pct = s.total_reviews > 0 ? (count / s.total_reviews) * 100 : 0;
          return (
            <li key={n} className="flex items-center gap-2 text-xs text-muted">
              <span className="w-3 text-right">{n}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-sm bg-surface-2">
                <span className="block h-full bg-warning" style={{ width: `${pct}%` }} />
              </span>
              <span className="w-6 text-right">{count}</span>
            </li>
          );
        })}
      </ul>
      {(s.difficulty_breakdown.easier > 0 || s.difficulty_breakdown.harder > 0) && (
        <p className="text-sm text-muted">
          {s.difficulty_breakdown.easier} said easier, {s.difficulty_breakdown.as_expected} as expected, {s.difficulty_breakdown.harder} said harder
        </p>
      )}
      <AccuracySummary s={s} />
      {themes.length > 0 && (
        <p className="text-sm text-muted">
          {s.sentiment_summary?.positive_pct}% positive. Often mentioned: {themes.map(([t, n]) => `${t} (${n})`).join(", ")}
        </p>
      )}
    </Card>
  );
}

function ReportDialog({ review, onClose }: { review: Review; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    const res = await reportReview(review.id, reason.trim() || undefined);
    setBusy(false);
    if (res.status === "error") {
      setError(res.message);
      return;
    }
    toast.show("Thanks, we'll take a look.");
    onClose();
  }

  return (
    <Modal open onClose={onClose} title="Report this review">
      <p className="text-base text-text">Tell us what is wrong with it. This is optional and goes to the TrailBlaze admin only.</p>
      <label htmlFor="report-reason" className="mt-3 block text-sm font-semibold text-muted">
        Reason (optional)
      </label>
      <textarea
        id="report-reason"
        value={reason}
        maxLength={200}
        rows={3}
        onChange={(e) => setReason(e.target.value)}
        className="mt-1 min-h-11 w-full resize-none rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text"
      />
      <p className="mt-1 text-right text-xs text-muted">{reason.length} of 200</p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void send()} loading={busy} data-testid="report-send">
          Send report
        </Button>
      </div>
    </Modal>
  );
}

function DeleteDialog({ review, onClose, onDeleted }: { review: Review; onClose: () => void; onDeleted: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await deleteReview(review.id);
    setBusy(false);
    if (res.status === "error") {
      setError(res.message);
      return;
    }
    toast.show("Review deleted");
    onDeleted();
  }

  return (
    <Modal open onClose={onClose} title="Delete your review?">
      <p className="text-base text-text">This removes your review from the trail. It can&apos;t be undone.</p>
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void remove()} loading={busy} data-testid="review-delete-confirm">
          Delete review
        </Button>
      </div>
    </Modal>
  );
}

function ReviewItem({
  r,
  onEdit,
  onDelete,
  onReport,
}: {
  r: Review;
  onEdit: () => void;
  onDelete: () => void;
  onReport: () => void;
}) {
  const accuracy = (Object.keys(FIELD_LABEL) as AccuracyField[]).filter((f) => r.accuracy?.[f]);
  return (
    <li className="rounded-lg border border-border bg-surface px-3 py-2" data-testid="review-item">
      <div className="flex items-center justify-between gap-2">
        <Stars value={r.rating} size="size-4" />
        <span className="text-sm text-muted">{dateLabel(r.created_at)}</span>
      </div>
      <p className="mt-1 text-sm text-muted">
        Verified hiker{r.mine ? " (you)" : ""}
      </p>
      {r.title && <p className="mt-1 text-sm font-semibold text-text">{r.title}</p>}
      {r.body && <p className="mt-0.5 text-sm text-text">{r.body}</p>}
      {(r.hike_date || r.difficulty_felt) && (
        <p className="mt-1 text-sm text-muted">
          {r.hike_date && `Hiked ${dateLabel(r.hike_date) || r.hike_date}`}
          {r.hike_date && r.difficulty_felt && " · "}
          {r.difficulty_felt}
        </p>
      )}
      {r.condition_tags && r.condition_tags.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-1" aria-label="Conditions">
          {r.condition_tags.map((t) => (
            <li key={t} className="rounded-sm border border-border bg-surface-2 px-2 py-0.5 text-xs text-text">
              {TAG_LABEL[t] ?? t}
            </li>
          ))}
        </ul>
      )}
      {accuracy.length > 0 && (
        <p className="mt-1 text-sm text-muted">
          {accuracy.map((f) => `${FIELD_LABEL[f]}: ${ANSWER_LABEL[r.accuracy![f]!].toLowerCase()}`).join(" · ")}
        </p>
      )}
      <div className="mt-1 flex gap-2">
        {r.mine ? (
          <>
            <Button variant="secondary" size="sm" onClick={onEdit} data-testid="review-edit">
              Edit
            </Button>
            <Button variant="ghost" size="sm" onClick={onDelete} data-testid="review-delete">
              Delete
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" onClick={onReport} data-testid="review-report">
            Report
          </Button>
        )}
      </div>
    </li>
  );
}

export default function ReviewsTab({ trail }: { trail: MapTrail }) {
  const ref = trailRef(trail);
  const auth = useAuth();
  const uid = auth.user?.uid ?? "anon";
  // Wait for the sign-in state so "mine" is right on the first load.
  const reviews = useSessionApi<Review[]>(auth.status === "loading" ? null : `reviews:${ref}:${uid}`, () =>
    fetchReviews(ref, FETCH_LIMIT),
  );
  const summary = useSessionApi<ReviewSummary | null>(`review-summary:${ref}`, () => fetchReviewSummary(ref));
  const [shown, setShown] = useState(PAGE);
  const [mode, setMode] = useState<"none" | "write" | "edit">("none");
  const [switchToEdit, setSwitchToEdit] = useState(false);
  const [reporting, setReporting] = useState<Review | null>(null);
  const [deleting, setDeleting] = useState<Review | null>(null);

  const list = reviews.state === "ok" ? reviews.data : undefined;
  const mine = list?.find((r) => r.mine);

  // After a 409 the list reloads; once it holds the user's review, open it for editing.
  useEffect(() => {
    if (switchToEdit && mine) {
      setSwitchToEdit(false);
      setMode("edit");
    }
  }, [switchToEdit, mine]);

  const startWrite = () => {
    if (auth.status !== "signed-in") {
      auth.signIn();
      return;
    }
    setMode(mine ? "edit" : "write");
  };
  const reload = () => {
    reviews.reload();
    summary.reload();
  };
  const closeForm = () => setMode("none");

  const write = (
    <Button variant="secondary" size="sm" onClick={startWrite} data-testid="write-review">
      Write a review
    </Button>
  );
  const hasSummary = summary.state === "ok" && !!summary.data && summary.data.total_reviews > 0;
  const editing = mode === "edit" && mine ? mine : undefined;

  return (
    <div className="space-y-4 px-4 pb-2 pt-4">
      {(mode === "write" || editing) && (
        <ReviewForm
          key={editing?.id ?? "new"}
          trail={trail}
          existing={editing}
          onCancel={closeForm}
          onDone={(opts) => {
            closeForm();
            if (opts?.alreadyReviewed) setSwitchToEdit(true);
            reload();
          }}
        />
      )}

      {(hasSummary || summary.state === "loading" || summary.state === "error") && (
        <Section<ReviewSummary | null>
          title="Rating summary"
          api={summary}
          emptyTitle="No ratings yet"
          emptyText="This trail has no reviews, so there is no rating."
          skeleton="h-32"
          testId="review-summary"
        >
          {(s) => (s && s.total_reviews > 0 ? <SummaryBlock s={s} /> : null)}
        </Section>
      )}

      <Section<Review[]>
        title="Latest reviews"
        aside={
          mode !== "none" || mine || reviews.state === "empty" || reviews.state === "idle" || reviews.state === "loading"
            ? undefined
            : write
        }
        api={reviews}
        emptyTitle="No reviews yet"
        emptyText="Be the first to share how it went."
        emptyAction={mode !== "none" ? undefined : (
          <Button variant="secondary" size="sm" onClick={startWrite} data-testid="write-review">
            Write a review
          </Button>
        )}
        skeleton="h-32"
        testId="review-list"
      >
        {(items) => (
          <div className="space-y-2">
            <ul className="space-y-2">
              {items.slice(0, shown).map((r) => (
                <ReviewItem
                  key={r.id}
                  r={r}
                  onEdit={() => setMode("edit")}
                  onDelete={() => setDeleting(r)}
                  onReport={() => (auth.status === "signed-in" ? setReporting(r) : auth.signIn())}
                />
              ))}
            </ul>
            {shown < items.length && (
              <Button variant="ghost" className="w-full" onClick={() => setShown((n) => n + PAGE)}>
                Show more reviews
              </Button>
            )}
          </div>
        )}
      </Section>

      {reporting && <ReportDialog review={reporting} onClose={() => setReporting(null)} />}
      {deleting && (
        <DeleteDialog
          review={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            setMode("none");
            reload();
          }}
        />
      )}
    </div>
  );
}
