"use client";

import { Star } from "lucide-react";
import { useState } from "react";
import { Button, Chip, useToast } from "@/components/ui";
import {
  CONDITION_TAGS,
  submitReview,
  updateReview,
  type AccuracyAnswer,
  type AccuracyField,
  type ConditionTag,
  type MapTrail,
  type Review,
  type ReviewAccuracy,
  type ReviewInput,
} from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useOnline } from "@/lib/network";

const FIELD = "min-h-11 w-full rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text";
const BODY_MAX = 1000;

const ACCURACY_FIELDS: { key: AccuracyField; label: string }[] = [
  { key: "length", label: "Length" },
  { key: "difficulty", label: "Difficulty" },
  { key: "conditions", label: "Conditions" },
];
const ACCURACY_ANSWERS: { value: AccuracyAnswer; label: string }[] = [
  { value: "accurate", label: "Accurate" },
  { value: "inaccurate", label: "Inaccurate" },
  { value: "not_sure", label: "Not sure" },
];

/** Today as YYYY-MM-DD in the visitor's local time (the latest date a hike can have). */
function todayLocal(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function AccuracyGroup({
  name,
  label,
  value,
  onChange,
}: {
  name: string;
  label: string;
  value: AccuracyAnswer | undefined;
  onChange: (v: AccuracyAnswer) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm text-text">{label}</legend>
      <div className="flex gap-2">
        {ACCURACY_ANSWERS.map((a) => (
          <label key={a.value} className="relative flex-1">
            <input
              type="radio"
              name={name}
              value={a.value}
              checked={value === a.value}
              onChange={() => onChange(a.value)}
              className="peer absolute inset-0 size-full cursor-pointer opacity-0"
            />
            <span className="flex h-11 items-center justify-center rounded-sm border border-border bg-surface-2 px-2 text-sm text-text peer-checked:border-accent peer-checked:bg-accent-subtle peer-checked:font-semibold peer-checked:text-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent md:h-9">
              {a.label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ReviewForm({
  trail,
  existing,
  onDone,
  onCancel,
}: {
  trail: MapTrail;
  /** The signed-in user's own review: the form edits it (PUT) instead of creating one (POST). */
  existing?: Review;
  /** `alreadyReviewed` is true when the server said this user already has a review (409). */
  onDone: (opts?: { alreadyReviewed?: boolean }) => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const [rating, setRating] = useState(existing?.rating ?? 0);
  const [title, setTitle] = useState(existing?.title ?? "");
  const [body, setBody] = useState(existing?.body ?? "");
  const [date, setDate] = useState(existing?.hike_date ?? "");
  const [felt, setFelt] = useState(existing?.difficulty_felt ?? "");
  const [tags, setTags] = useState<ConditionTag[]>(existing?.condition_tags ?? []);
  const [accuracy, setAccuracy] = useState<ReviewAccuracy>(existing?.accuracy ?? {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const online = useOnline();
  const today = todayLocal();
  const futureDate = date > today;

  async function submit() {
    if (rating === 0 || busy || !online) return;
    if (futureDate) {
      setError("The hike date can't be in the future.");
      return;
    }
    setBusy(true);
    setError(null);
    const input: ReviewInput = {
      rating,
      title: title.trim() || undefined,
      body: body.trim() || undefined,
      hike_date: date || undefined,
      difficulty_felt: felt || undefined,
      condition_tags: tags.length ? tags : undefined,
      accuracy: Object.keys(accuracy).length ? accuracy : undefined,
    };
    const res = existing
      ? await updateReview(existing.id, input)
      : await submitReview({ ...input, trail_name: trail.name, trail_id: trail.trail_id ?? trail.name });
    setBusy(false);
    if (res.status === "error") {
      if (res.reason === "review_exists") {
        toast.show("You already reviewed this trail. You can edit it.");
        onDone({ alreadyReviewed: true });
        return;
      }
      setError(res.message);
      return;
    }
    toast.show(existing ? "Review updated" : "Thanks, review posted");
    onDone();
  }

  const toggleTag = (t: ConditionTag) =>
    setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));

  return (
    <form
      data-testid="review-form"
      aria-label={existing ? "Edit your review" : "Write a review"}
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
              <Star
                className={`size-6 ${s <= rating ? "text-warning" : "text-border-strong"}`}
                fill={s <= rating ? "currentColor" : "none"}
                aria-hidden="true"
              />
            </button>
          ))}
        </div>
        <input
          aria-label="Title (optional)"
          placeholder="Title (optional)"
          maxLength={80}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className={FIELD}
        />
        <div>
          <textarea
            aria-label="Your review (optional)"
            placeholder="Share your experience (optional)"
            maxLength={BODY_MAX}
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className={`${FIELD} resize-none`}
          />
          <p className="mt-1 text-right text-xs text-muted">
            {body.length} of {BODY_MAX}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input
            type="date"
            aria-label="Hike date"
            value={date}
            max={today}
            onChange={(e) => setDate(e.target.value)}
            className={FIELD}
          />
          <select aria-label="How hard it felt" value={felt} onChange={(e) => setFelt(e.target.value)} className={FIELD}>
            <option value="">How hard?</option>
            <option value="Easier than expected">Easier</option>
            <option value="As expected">As expected</option>
            <option value="Harder than expected">Harder</option>
          </select>
        </div>

        <div role="group" aria-labelledby="review-tags-label" className="space-y-1">
          <p id="review-tags-label" className="text-sm font-semibold text-text">
            Conditions you saw (optional)
          </p>
          <div className="flex flex-wrap gap-2">
            {CONDITION_TAGS.map((t) => (
              <Chip key={t.value} selected={tags.includes(t.value)} onClick={() => toggleTag(t.value)}>
                {t.label}
              </Chip>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-semibold text-text">Was the trail info accurate? (optional)</p>
          {ACCURACY_FIELDS.map((f) => (
            <AccuracyGroup
              key={f.key}
              name={`accuracy-${f.key}`}
              label={f.label}
              value={accuracy[f.key]}
              onChange={(v) => setAccuracy((cur) => ({ ...cur, [f.key]: v }))}
            />
          ))}
        </div>
      </fieldset>
      {!online && (
        <p role="status" data-testid="form-offline" className="text-sm text-muted">
          {COPY.formOffline}
        </p>
      )}
      {(error || futureDate) && (
        <p role="alert" className="text-sm text-danger">
          {error ?? "The hike date can't be in the future."}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          loading={busy}
          disabled={rating === 0 || !online}
          className="flex-1"
          data-testid="review-submit"
        >
          {existing ? "Save changes" : "Submit review"}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy} data-testid="review-cancel">
          Cancel
        </Button>
      </div>
    </form>
  );
}
