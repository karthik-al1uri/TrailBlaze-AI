"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { Button, Card, Skeleton } from "@/components/ui";
import SignInPrompt from "@/components/SignInPrompt";
import { noteAccessRequested, useAuth, type AiQuota } from "@/lib/auth";
import { requestAiAccess } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useAppStore } from "@/store/app";

export type AiAccess = "loading" | "signed-out" | "disabled" | "enabled" | "error";

/** Chats belong to an account: a different account (or none) starts a fresh conversation. */
export function useResetChatOnAccountChange(): void {
  const { status, user } = useAuth();
  const uid = user?.uid ?? null;
  const prev = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (status === "loading") return;
    if (prev.current !== undefined && prev.current !== uid) useAppStore.getState().resetChat();
    prev.current = uid;
  }, [status, uid]);
}

/** Whether the visitor may use the AI features, and their daily quota when they can. */
export function useAiAccess(): { access: AiAccess; quota: AiQuota | null; retry: () => void } {
  const auth = useAuth();
  let access: AiAccess;
  if (auth.status === "loading") access = "loading";
  else if (auth.status === "signed-out") access = "signed-out";
  else if (auth.me) access = auth.me.ai_enabled ? "enabled" : "disabled";
  // If /api/me can't be read, let the visitor try: the server still enforces access (403 ai_not_enabled).
  else access = auth.meState === "error" ? "enabled" : "loading";
  return { access, quota: access === "enabled" ? (auth.me?.ai_quota ?? null) : null, retry: () => void auth.refreshMe() };
}

/** The invite-only card: shows where the visitor's request stands, or lets them ask for access. */
function AccessRequestCard() {
  const auth = useAuth();
  const status = auth.me?.ai_access ?? "none";
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();

  async function send() {
    setBusy(true);
    setError(null);
    const res = await requestAiAccess(note.trim() || undefined);
    setBusy(false);
    if (res.status === "error") {
      setError(res.message);
      return;
    }
    if (res.data.status === "approved") void auth.refreshMe();
    else noteAccessRequested();
  }

  return (
    <Card data-testid="ai-invite-only" data-access={status} className="space-y-2">
      <div className="flex items-start gap-3">
        <Lock className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden="true" />
        <div>
          <h3 className="text-base font-semibold text-text">{COPY.pilotTitle}</h3>
          <p className="mt-1 text-sm text-muted">{COPY.pilotText}</p>
        </div>
      </div>
      {status === "pending" ? (
        <p role="status" data-testid="access-pending" className="text-sm text-text">
          Request sent. You&apos;ll get access once it&apos;s approved.
        </p>
      ) : (
        <>
          {status === "denied" && (
            <p data-testid="access-denied" className="text-sm text-text">
              Your last request wasn&apos;t approved. You can send another one.
            </p>
          )}
          <label htmlFor={noteId} className="block text-sm text-muted">
            Why would you like access? (optional)
          </label>
          <textarea
            id={noteId}
            value={note}
            maxLength={300}
            rows={2}
            onChange={(e) => setNote(e.target.value)}
            className="min-h-11 w-full resize-none rounded-sm border border-border-strong bg-surface px-3 py-2 text-base text-text"
          />
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <Button variant="secondary" loading={busy} onClick={() => void send()} data-testid="request-access">
            Request AI access
          </Button>
        </>
      )}
    </Card>
  );
}

/** What replaces the AI input when the visitor can't use it yet. Null when access is "enabled". */
export function AiGateCard({ access, retry }: { access: AiAccess; retry: () => void }) {
  if (access === "enabled") return null;
  if (access === "loading") return <Skeleton className="h-24 w-full" />;
  if (access === "signed-out") {
    return (
      <SignInPrompt
        testId="ai-signin"
        title="Sign in to use Ask AI"
        text="Ask AI needs a Google account so we can keep it fair for everyone. Browsing and search stay open to all."
      />
    );
  }
  if (access === "disabled") return <AccessRequestCard />;
  return (
    <Card data-testid="ai-account-error" role="alert">
      <p className="text-sm text-text">{COPY.accountLoadFailed}</p>
      <Button variant="secondary" onClick={retry} className="mt-3">
        Retry
      </Button>
    </Card>
  );
}

/** "12 of 30 questions left today", or null when there is no quota to show. */
export function quotaLine(q: AiQuota | null): string | null {
  if (!q) return null;
  const left = Math.max(0, q.limit - q.used);
  return `${left} of ${q.limit} questions left today`;
}
