"use client";

import { Star } from "lucide-react";
import { useState } from "react";
import { Button, Card, useToast } from "@/components/ui";
import {
  fetchReviewSummary,
  fetchReviews,
  submitReview,
  trailRef,
  type MapTrail,
  type Review,
  type ReviewSummary,
} from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useOnline } from "@/lib/network";
import { timeAgo } from "@/lib/time";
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
      {themes.length > 0 && (
        <p className="text-sm text-muted">
          {s.sentiment_summary?.positive_pct}% positive. Often mentioned: {themes.map(([t, n]) => `${t} (${n})`).join(", ")}
        </p>
      )}
    </Card>
  );
}

function ReviewForm({ trail, onDone }: { trail: MapTrail; onDone: () => void }) {
  const toast = useToast();
  const [rating, setRating] = useState(0);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [date, setDate] = useState("");
  const [felt, setFelt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useOnline();

  async function submit() {
    if (rating === 0 || busy || !online) return;
    setBusy(true);
    setError(null);
    const res = await submitReview({
      trail_name: trail.name,
      ...(trail.trail_id ? { trail_id: trail.trail_id } : {}),
      rating,
      title: title || undefined,
      body: body || undefined,
      hike_date: date || undefined,
      difficulty_felt: felt || undefined,
    });
    setBusy(false);
    if (res.status === "error") {
      setError(res.message);
      return;
    }
    toast.show("Thanks, review posted");
    onDone();
  }

  const field = "min-h-11 w-full rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text";
  return (
    <form
      data-testid="review-form"
      aria-label="Write a review"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="space-y-3 rounded-lg border border-border bg-surface p-3"
    >
      <fieldset disabled={busy} className="space-y-3">
        <legend className="text-sm font-semibold text-text">Rating (required)</legend>
        <div className="flex">
          {[1, 2, 3, 4, 5].map((s) => (
            <button
              key={s}
              type="button"
              aria-label={`${s} star${s === 1 ? "" : "s"}`}
              aria-pressed={s <= rating}
              onClick={() => setRating(s)}
              className="inline-flex size-11 items-center justify-center rounded-sm hover:bg-surface-2"
            >
              <Star className={`size-6 ${s <= rating ? "text-warning" : "text-border-strong"}`} fill={s <= rating ? "currentColor" : "none"} aria-hidden="true" />
            </button>
          ))}
        </div>
        <input aria-label="Title (optional)" placeholder="Title (optional)" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} className={field} />
        <textarea aria-label="Your review (optional)" placeholder="Share your experience (optional)" maxLength={500} rows={3} value={body} onChange={(e) => setBody(e.target.value)} className={`${field} resize-none`} />
        <div className="grid grid-cols-2 gap-2">
          <input type="date" aria-label="Hike date" value={date} onChange={(e) => setDate(e.target.value)} className={field} />
          <select aria-label="How hard it felt" value={felt} onChange={(e) => setFelt(e.target.value)} className={field}>
            <option value="">How hard?</option>
            <option value="Easier than expected">Easier</option>
            <option value="As expected">As expected</option>
            <option value="Harder than expected">Harder</option>
          </select>
        </div>
      </fieldset>
      {!online && (
        <p role="status" data-testid="form-offline" className="text-sm text-muted">
          {COPY.formOffline}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" loading={busy} disabled={rating === 0 || !online} className="w-full" data-testid="review-submit">
        Submit review
      </Button>
    </form>
  );
}

export default function ReviewsTab({ trail }: { trail: MapTrail }) {
  const ref = trailRef(trail);
  const reviews = useSessionApi<Review[]>(`reviews:${ref}`, () => fetchReviews(ref, FETCH_LIMIT));
  const summary = useSessionApi<ReviewSummary | null>(`review-summary:${ref}`, () => fetchReviewSummary(ref));
  const [shown, setShown] = useState(PAGE);
  const [writing, setWriting] = useState(false);

  const write = (
    <Button variant="secondary" size="sm" onClick={() => setWriting(true)} data-testid="write-review">
      Write a review
    </Button>
  );
  const hasSummary = summary.state === "ok" && !!summary.data && summary.data.total_reviews > 0;

  return (
    <div className="space-y-4 p-4">
      {writing && (
        <ReviewForm
          trail={trail}
          onDone={() => {
            setWriting(false);
            reviews.reload();
            summary.reload();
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
          writing ? (
            <Button variant="ghost" size="sm" onClick={() => setWriting(false)}>
              Cancel
            </Button>
          ) : reviews.state === "empty" || reviews.state === "idle" ? undefined : (
            write
          )
        }
        api={reviews}
        emptyTitle="No reviews yet"
        emptyText="Nobody has reviewed this trail yet. Be the first."
        emptyAction={writing ? undefined : (<Button variant="secondary" size="sm" onClick={() => setWriting(true)} data-testid="write-review">Write a review</Button>)}
        skeleton="h-32"
        testId="review-list"
      >
        {(list) => (
          <div className="space-y-2">
            <ul className="space-y-2">
              {list.slice(0, shown).map((r) => (
                <li key={r.id} className="rounded-lg border border-border bg-surface px-3 py-2">
                  <div className="flex items-center justify-between">
                    <Stars value={r.rating} size="size-4" />
                    <span className="text-xs text-muted">{timeAgo(r.reported_at)}</span>
                  </div>
                  {r.title && <p className="mt-1 text-sm font-semibold text-text">{r.title}</p>}
                  {r.body && <p className="mt-0.5 text-sm text-text">{r.body}</p>}
                  {(r.hike_date || r.difficulty_felt) && (
                    <p className="mt-1 text-xs text-muted">
                      {r.hike_date && `Hiked ${r.hike_date}`}
                      {r.hike_date && r.difficulty_felt && " · "}
                      {r.difficulty_felt}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {shown < list.length && (
              <Button variant="ghost" className="w-full" onClick={() => setShown((n) => n + PAGE)}>
                Show more reviews
              </Button>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}
