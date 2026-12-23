import { useSyncExternalStore } from "react";

// Stage 3: status is always "signed-out"; signIn() opens SignInSheet.
// Stage 4 swaps the body for Firebase (Google + guest) without changing callers.
// State lives in a tiny module store, so useAuth() works anywhere without a provider.
// Mount <SignInSheet /> once near the app root to display the placeholder.

type AuthState = { status: "signed-out"; user: null };

const SIGNED_OUT: AuthState = { status: "signed-out", user: null };

let signInOpen = false;
const listeners = new Set<() => void>();

function setSignInOpen(next: boolean) {
  if (signInOpen === next) return;
  signInOpen = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const signIn = () => setSignInOpen(true);
const signOut = () => {};

export function closeSignIn(): void {
  setSignInOpen(false);
}

/** Whether the sign-in placeholder is open. Used by SignInSheet. */
export function useSignInOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => signInOpen,
    () => false,
  );
}

export function useAuth(): AuthState & { signIn(): void; signOut(): void } {
  return { ...SIGNED_OUT, signIn, signOut };
}
