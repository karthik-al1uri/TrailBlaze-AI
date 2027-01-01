"use client";

import Link from "next/link";
import { useState } from "react";
import { closeSignIn, signInWithGoogle, useRedirectError, useSignInOpen } from "@/lib/auth";
import { Button } from "./Button";
import { Modal } from "./Modal";

export interface SignInSheetProps {
  /** Controlled mode. Omit both to follow useAuth().signIn(). */
  open?: boolean;
  onClose?: () => void;
}

export function SignInSheet({ open, onClose }: SignInSheetProps) {
  const storeOpen = useSignInOpen();
  const isOpen = open ?? storeOpen;
  const close = onClose ?? closeSignIn;
  const [busy, setBusy] = useState(false);
  const [localError, setError] = useState<string | null>(null);
  const redirectError = useRedirectError();
  const error = localError ?? redirectError;

  async function go() {
    setBusy(true);
    setError(null);
    const res = await signInWithGoogle();
    setBusy(false);
    if (!res.ok) setError(res.message);
    else close();
  }

  return (
    <Modal
      open={isOpen}
      onClose={() => {
        setError(null);
        close();
      }}
      title="Sign in"
    >
      <p className="text-base text-text">
        Sign in to write reviews, rate answers and use Ask AI. Browsing, search and saved trails never need an
        account.
      </p>
      <p className="mt-4 text-sm text-text" data-testid="pilot-consent">
        By continuing, you agree to take part in the TrailBlaze pilot and to how we handle your data in our{" "}
        <Link href="/privacy" className="font-semibold text-accent underline">
          Privacy notice
        </Link>
        .
      </p>
      <Button onClick={go} loading={busy} className="mt-4 w-full" data-testid="google-signin">
        Continue with Google
      </Button>
      {error && (
        <p role="alert" data-testid="signin-error" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
    </Modal>
  );
}
