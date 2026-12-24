"use client";

import { useId, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button, Chip, IconButton } from "@/components/ui";
import { sendChatFeedback, type FeedbackReason } from "@/lib/api";
import { useAppStore } from "@/store/app";

const REASONS: { value: FeedbackReason; label: string }[] = [
  { value: "wrong_trail", label: "Wrong trail" },
  { value: "wrong_facts", label: "Wrong facts" },
  { value: "not_helpful", label: "Not helpful" },
  { value: "unsafe", label: "Unsafe advice" },
  { value: "other", label: "Something else" },
];

const COMMENT_MAX = 300;

/** Thumbs up and down under one assistant answer. A thumbs down asks for a reason first. */
export default function AnswerFeedback({ messageId, rating }: { messageId: string; rating?: "up" | "down" }) {
  const rate = useAppStore((s) => s.rateChatMessage);
  const [picking, setPicking] = useState(false);
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [thanks, setThanks] = useState(false);
  const commentId = useId();

  async function send(next: "up" | "down") {
    const sessionId = useAppStore.getState().chatSessionId;
    if (!sessionId || busy) return;
    setBusy(true);
    setError(null);
    const res = await sendChatFeedback({
      message_id: messageId,
      session_id: sessionId,
      rating: next,
      ...(next === "down" && reason ? { reason } : {}),
      ...(next === "down" && comment.trim() ? { comment: comment.trim() } : {}),
    });
    setBusy(false);
    if (res.status === "error") {
      setError(res.kind === "auth_required" ? "Please sign in again to rate this answer." : "Couldn't save your rating. Please try again.");
      return;
    }
    rate(messageId, next);
    setPicking(false);
    setThanks(true);
  }

  function onUp() {
    setPicking(false);
    void send("up");
  }

  function onDown() {
    setThanks(false);
    setError(null);
    setPicking(true);
  }

  return (
    <div className="mt-1" data-testid="answer-feedback">
      <div className="flex items-center gap-1">
        <IconButton aria-label="Good answer" pressed={rating === "up"} disabled={busy} onClick={onUp} data-testid="thumb-up">
          <ThumbsUp className="size-5" aria-hidden="true" />
        </IconButton>
        <IconButton
          aria-label="Bad answer"
          pressed={rating === "down"}
          disabled={busy}
          onClick={onDown}
          data-testid="thumb-down"
        >
          <ThumbsDown className="size-5" aria-hidden="true" />
        </IconButton>
        {thanks && !picking && (
          <span role="status" className="text-sm text-muted" data-testid="feedback-thanks">
            Thanks for the feedback.
          </span>
        )}
      </div>

      {picking && (
        <div className="mt-1 space-y-2 rounded-lg border border-border bg-surface p-3" data-testid="feedback-reasons">
          <p className="text-sm font-semibold text-text" id={`${commentId}-q`}>
            What went wrong?
          </p>
          <div role="group" aria-labelledby={`${commentId}-q`} className="flex flex-wrap gap-2">
            {REASONS.map((r) => (
              <Chip key={r.value} selected={reason === r.value} onClick={() => setReason(r.value)}>
                {r.label}
              </Chip>
            ))}
          </div>
          <label htmlFor={commentId} className="block text-sm text-muted">
            Anything to add? (optional)
          </label>
          <textarea
            id={commentId}
            value={comment}
            maxLength={COMMENT_MAX}
            rows={2}
            onChange={(e) => setComment(e.target.value)}
            className="min-h-11 w-full resize-none rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text"
          />
          <p className="text-xs text-muted">
            {comment.length} of {COMMENT_MAX}
          </p>
          <div className="flex gap-2">
            <Button size="sm" loading={busy} disabled={!reason} onClick={() => void send("down")} data-testid="feedback-send">
              Send
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setPicking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-1 text-sm text-danger" data-testid="feedback-error">
          {error}
        </p>
      )}
    </div>
  );
}
