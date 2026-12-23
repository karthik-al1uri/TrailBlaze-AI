"use client";

import { closeSignIn, useSignInOpen } from "@/lib/auth";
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
  return (
    <Modal open={isOpen} onClose={close} title="Sign in">
      <p className="text-base text-text">
        Sign in is coming soon. Everything works without an account, and saved trails stay on this
        device.
      </p>
      <div className="mt-4 flex justify-end">
        <Button onClick={close}>OK</Button>
      </div>
    </Modal>
  );
}
