"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Modal, useToast } from "@/components/ui";
import { fetchRecentConditions } from "@/lib/api";
import { apiFetch } from "@/lib/apiFetch";
import { APP_VERSION, pageInfo } from "@/lib/clientErrors";
import { COPY } from "@/lib/copy";
import { useOnline } from "@/lib/network";

export const REPORT_MAX = 1000;
/** While offline the form checks the connection this often, so Send comes back by itself. */
const RECHECK_MS = 5000;

export interface ReportProblemProps {
  open: boolean;
  onClose: () => void;
  /** The trail the report is about, when it was opened from a trail. */
  trailId?: string;
}

/**
 * "Report a problem": one message plus the page, trail, screen size and app version. Nothing else
 * is sent (no user agent, no account, no search or chat text). The backend stores the same fields.
 */
export default function ReportProblem({ open, onClose, trailId }: ReportProblemProps) {
  return (
    <Modal open={open} onClose={onClose} title="Report a problem">
      <ReportForm onClose={onClose} trailId={trailId} />
    </Modal>
  );
}

// Mounted only while the modal is open, so the text and error reset every time it opens.
function ReportForm({ onClose, trailId }: { onClose: () => void; trailId?: string }) {
  const toast = useToast();
  const online = useOnline();
  const fieldId = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A late reply after the modal closed must not toast or call back.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const message = text.trim();

  // Send is disabled while offline and nothing else on screen makes a request, so ask the API
  // something cheap now and then: a success clears the offline state (lib/network.ts).
  useEffect(() => {
    if (online) return;
    const id = setInterval(() => void fetchRecentConditions(1), RECHECK_MS);
    return () => clearInterval(id);
  }, [online]);

  async function send() {
    if (!message || busy) return;
    setBusy(true);
    setError(null);
    const info = pageInfo();
    const trail = trailId ?? info.trail_id;
    const res = await apiFetch<{ ok: boolean }>("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        page: info.page,
        ...(trail ? { trail_id: trail } : {}),
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        app_version: APP_VERSION,
      }),
    });
    if (!alive.current) return;
    setBusy(false);
    if (res.status === "error") {
      setError(res.message); // the server's own text for a rate limit, fixed copy otherwise; the text stays
      return;
    }
    toast.show("Thanks, report sent");
    onClose();
  }

  return (
    <form
      data-testid="report-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="space-y-3"
    >
      <div className="space-y-1">
        <label htmlFor={fieldId} className="text-sm font-semibold text-text">
          What went wrong?
        </label>
        <textarea
          id={fieldId}
          data-testid="report-message"
          required
          rows={5}
          maxLength={REPORT_MAX}
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          className="min-h-11 w-full resize-none rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text"
        />
        <p data-testid="report-count" className="text-right text-xs text-muted">
          {text.length} / {REPORT_MAX}
        </p>
      </div>
      <p className="text-sm text-muted">
        Please don&apos;t include personal information. We store the page, trail, screen size and app version with
        your message — nothing else.
      </p>
      {!online && (
        <p role="status" data-testid="form-offline" className="text-sm text-muted">
          {COPY.formOffline}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="report-error" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={busy} data-testid="report-cancel">
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={!message || !online} data-testid="report-send">
          Send
        </Button>
      </div>
    </form>
  );
}
