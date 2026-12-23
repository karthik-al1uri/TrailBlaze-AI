"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Card, Modal, Skeleton, useToast } from "@/components/ui";
import { apiFetch } from "@/lib/apiFetch";
import { deleteSignIn, useAuth, type AuthUser } from "@/lib/auth";
import { useAppStore } from "@/store/app";

/** The account photo, or the first letter of the name when there is none (or it fails to load). */
export function Avatar({ user }: { user: AuthUser }) {
  const [failed, setFailed] = useState(false);
  const initial = (user.name || user.email || "?").trim().charAt(0).toUpperCase();
  if (user.photoUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a small remote account photo; next/image would need a host allow-list
      <img
        src={user.photoUrl}
        alt=""
        width={48}
        height={48}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-12 shrink-0 rounded-full bg-surface-2 object-cover"
        data-testid="account-photo"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-testid="account-initial"
      className="flex size-12 shrink-0 items-center justify-center rounded-full bg-accent-subtle text-lg font-semibold text-accent"
    >
      {initial}
    </span>
  );
}

function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const res = await apiFetch<null>("/api/me", { method: "DELETE", auth: "required" });
    if (res.status === "error") {
      setBusy(false);
      setError(res.message);
      return;
    }
    const gone = await deleteSignIn();
    setBusy(false);
    if (!gone.ok) {
      setError(gone.message);
      return;
    }
    useAppStore.getState().resetChat();
    onClose();
    toast.show("Your account and data were deleted.");
  }

  return (
    <Modal open onClose={busy ? () => undefined : onClose} title="Delete my account?">
      <p className="text-base text-text">This permanently deletes:</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-base text-text">
        <li>your name, email and photo,</li>
        <li>the reviews you wrote,</li>
        <li>your Ask AI questions, answers and thumbs,</li>
        <li>your Google sign-in for TrailBlaze.</li>
      </ul>
      <p className="mt-3 text-sm text-muted">Saved trails on this device are not affected. This can&apos;t be undone.</p>
      {error && (
        <p role="alert" data-testid="delete-error" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void remove()} loading={busy} data-testid="delete-account-confirm">
          Delete my account
        </Button>
      </div>
    </Modal>
  );
}

/** Account card for the Me tab: the sign-in prompt, or the signed-in account with its actions. */
export default function AccountCard() {
  const auth = useAuth();
  const [deleting, setDeleting] = useState(false);

  if (auth.status === "loading") {
    return (
      <Card>
        <Skeleton className="h-20 w-full" />
      </Card>
    );
  }
  if (auth.status === "signed-out" || !auth.user) {
    return (
      <Card data-testid="account-signed-out">
        <h3 className="text-base font-semibold text-text">Sign in</h3>
        <p className="mt-1 text-sm text-muted">
          Sign in with Google to write reviews, rate answers and use Ask AI. Everything else works without an
          account, and saved trails stay on this device.
        </p>
        <Button variant="secondary" onClick={auth.signIn} data-testid="me-signin" className="mt-3">
          Sign in
        </Button>
      </Card>
    );
  }
  const { user } = auth;
  return (
    <>
      <Card data-testid="account-card" className="space-y-3">
        <div className="flex items-center gap-3">
          <Avatar user={user} />
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold text-text" data-testid="account-name">
              {user.name || "Signed in"}
            </h3>
            <p className="truncate text-sm text-muted" data-testid="account-email">
              {user.email}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={auth.signOut} data-testid="signout">
            Sign out
          </Button>
          <Button variant="ghost" onClick={() => setDeleting(true)} data-testid="delete-account">
            Delete my account
          </Button>
        </div>
        {auth.me?.is_admin && (
          <p className="text-sm">
            <Link href="/admin" className="font-semibold text-accent underline" data-testid="admin-link">
              Admin
            </Link>
          </p>
        )}
      </Card>
      {deleting && <DeleteAccountDialog onClose={() => setDeleting(false)} />}
    </>
  );
}
