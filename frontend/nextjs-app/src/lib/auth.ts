import { useSyncExternalStore } from "react";
import { COPY } from "./copy";
import { isStandalone } from "./standalone";

// Auth state lives in a tiny module store, so useAuth() works anywhere without a provider. Firebase is
// loaded with a dynamic import (see firebaseClient.ts) and only when it is needed: after a sign-in
// click, or on a visit where this browser signed in before. Mount <SignInSheet /> once near the app
// root to show the sign-in dialog.
//
// Builds with NEXT_PUBLIC_E2E_AUTH=1 (tests only) read window.__TB_E2E_AUTH__ instead of loading
// Firebase. The flag is replaced at build time, so the e2e branches are removed from other builds.

const HINT_KEY = "trailblaze_signed_in";
// Set just before leaving for Google in the installed app, so the reload that follows loads Firebase
// and reads the redirect result even though no signed-in hint exists yet.
const REDIRECT_KEY = "trailblaze_auth_redirect";

function redirectPending(): boolean {
  try {
    return localStorage.getItem(REDIRECT_KEY) === "1";
  } catch {
    return false;
  }
}

function setRedirectPending(on: boolean) {
  try {
    if (on) localStorage.setItem(REDIRECT_KEY, "1");
    else localStorage.removeItem(REDIRECT_KEY);
  } catch {
    // private mode: the redirect still works; Firebase restores the user from its own storage
  }
}

export interface AuthUser {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
}

export interface AiQuota {
  limit: number;
  used: number;
  resets_at: string;
}

/** The server's view of the signed-in user (GET /api/me). */
export interface Me {
  ai_enabled: boolean;
  is_admin: boolean;
  /** Where this account's request for AI access stands ("approved" whenever ai_enabled). */
  ai_access?: "none" | "pending" | "approved" | "denied";
  ai_quota: AiQuota;
}

export type AuthStatus = "loading" | "signed-out" | "signed-in";
export type MeState = "idle" | "loading" | "ok" | "error";

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  me: Me | null;
  meState: MeState;
}

interface E2EUser {
  uid: string;
  name: string;
  email: string;
  token: string;
}

declare global {
  interface Window {
    /** Tests only: the signed-in user, or null for signed out. */
    __TB_E2E_AUTH__?: E2EUser | null;
    /** Tests only: who the next click on "Continue with Google" signs in as. */
    __TB_E2E_AUTH_NEXT__?: E2EUser | null;
  }
}

const INITIAL: AuthState = { status: "loading", user: null, me: null, meState: "idle" };
let state: AuthState = INITIAL;
let signInOpen = false;
// Set when a redirect sign-in came back without a user; the sign-in sheet shows it.
let redirectError: string | null = null;
let started = false;
let fb: Promise<typeof import("./firebaseClient")> | null = null;
let ready: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function setState(patch: Partial<AuthState>) {
  state = { ...state, ...patch };
  emit();
}

function setSignInOpen(next: boolean) {
  if (signInOpen === next) return;
  signInOpen = next;
  emit();
}

function setRedirectError(next: string | null) {
  if (redirectError === next) return;
  redirectError = next;
  if (next) signInOpen = true;
  emit();
}

function loadFirebase() {
  fb ??= import("./firebaseClient");
  return fb;
}

function readHint(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHint(on: boolean) {
  try {
    if (on) localStorage.setItem(HINT_KEY, "1");
    else localStorage.removeItem(HINT_KEY);
  } catch {
    // private mode: the session still works, it just is not remembered as a hint
  }
}

let meSeq = 0;

/** Load GET /api/me for the current user. Keeps the previous value while it reloads. */
export async function refreshMe(): Promise<void> {
  const seq = ++meSeq;
  const uid = state.user?.uid;
  if (!uid) return;
  setState({ meState: state.me ? "ok" : "loading" });
  let me: Me | null = null;
  try {
    const token = await getIdToken();
    const res = await fetch("/api/me", { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (res.ok) me = (await res.json()) as Me;
  } catch {
    me = null;
  }
  if (seq !== meSeq || state.user?.uid !== uid) return;
  if (me) setState({ me, meState: "ok" });
  else setState({ meState: state.me ? "ok" : "error" });
}

function applyUser(user: AuthUser | null) {
  if (!user) {
    meSeq++;
    writeHint(false);
    setState({ status: "signed-out", user: null, me: null, meState: "idle" });
    return;
  }
  const same = state.user?.uid === user.uid;
  writeHint(true);
  setState({ status: "signed-in", user, me: same ? state.me : null, meState: same ? state.meState : "loading" });
  if (!same) {
    setSignInOpen(false);
    void refreshMe();
  }
}

function e2eUser(): AuthUser | null {
  const u = window.__TB_E2E_AUTH__;
  return u ? { uid: u.uid, name: u.name, email: u.email, photoUrl: null } : null;
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  if (process.env.NEXT_PUBLIC_E2E_AUTH === "1") {
    applyUser(e2eUser());
    return;
  }
  if (!readHint() && !redirectPending()) {
    setState({ status: "signed-out" });
    return;
  }
  // This browser signed in before: load Firebase so the session is restored.
  void attachWatcher();
}

let watching: Promise<void> | null = null;
let redirectUnfinished = false;

/** Load Firebase and follow its user. Resolves once the first user state is known. */
function attachWatcher(): Promise<void> {
  watching ??= loadFirebase().then(
    (m) =>
      (async () => {
        if (redirectPending()) {
          // Back from Google in the installed app. A failure leaves the user signed out to try again.
          setRedirectPending(false);
          try {
            if ((await m.completeRedirect()) === null) redirectUnfinished = true;
          } catch (e) {
            setRedirectError(authFailure(e));
          }
        }
      })().then(() => new Promise<void>((resolve) => {
        let first = true;
        m.watchUser((u) => {
          applyUser(u);
          if (first) {
            first = false;
            // Redirect returned nothing and nobody is signed in (the result was lost): say so.
            if (redirectUnfinished && !u) setRedirectError(COPY.signInDidntFinish);
            redirectUnfinished = false;
            resolve();
          }
        });
      })),
    () => {
      setState({ status: "signed-out" });
      watching = null;
    },
  );
  ready = watching;
  return watching;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

/** A message for a failed sign-in or account action. */
function authFailure(e: unknown): string {
  const code = (e as { code?: string } | null)?.code ?? "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return COPY.popupClosed;
  if (code === "auth/popup-blocked") return COPY.popupBlocked;
  if (code === "auth/network-request-failed") return COPY.signInNetwork;
  if (code === "auth/unauthorized-domain" || code === "auth/invalid-api-key" || code === "auth/operation-not-allowed")
    return COPY.signInUnavailable;
  return COPY.signInFailed;
}

export type AuthResult = { ok: true } | { ok: false; message: string };

/** Google sign-in: a popup in the browser, a redirect in the installed app. Never throws. */
export async function signInWithGoogle(): Promise<AuthResult> {
  try {
    if (process.env.NEXT_PUBLIC_E2E_AUTH === "1") {
      const next = window.__TB_E2E_AUTH_NEXT__;
      if (!next) return { ok: false, message: COPY.popupClosed };
      window.__TB_E2E_AUTH__ = next;
      applyUser(e2eUser());
      return { ok: true };
    }
    await attachWatcher();
    const m = await loadFirebase();
    if (isStandalone()) {
      setRedirectPending(true);
      try {
        await m.signInWithGoogleRedirect();
      } catch (e) {
        setRedirectPending(false);
        throw e;
      }
      return { ok: true };
    }
    applyUser(await m.signInWithGoogle());
    return { ok: true };
  } catch (e) {
    return { ok: false, message: authFailure(e) };
  }
}

/** The current ID token (refreshed by Firebase when needed), or null when signed out. */
export async function getIdToken(forceRefresh = false): Promise<string | null> {
  if (process.env.NEXT_PUBLIC_E2E_AUTH === "1") return window.__TB_E2E_AUTH__?.token ?? null;
  if (typeof window === "undefined") return null;
  start();
  await ready;
  if (state.status !== "signed-in" || !fb) return null;
  try {
    return await (await fb).idToken(forceRefresh);
  } catch {
    return null;
  }
}

/** Delete the Firebase sign-in (after the server deleted the data), then end the session. */
export async function deleteSignIn(): Promise<AuthResult> {
  try {
    if (!(process.env.NEXT_PUBLIC_E2E_AUTH === "1")) await (await loadFirebase()).deleteFirebaseUser();
  } catch (e) {
    const code = (e as { code?: string } | null)?.code ?? "";
    if (code === "auth/popup-closed-by-user" || code === "auth/popup-blocked" || code === "auth/cancelled-popup-request") {
      return { ok: false, message: authFailure(e) };
    }
    return { ok: false, message: COPY.deleteSignInLeft };
  }
  applyUser(null);
  if (process.env.NEXT_PUBLIC_E2E_AUTH === "1") window.__TB_E2E_AUTH__ = null;
  return { ok: true };
}

const signIn = () => setSignInOpen(true);

const signOut = () => {
  if (process.env.NEXT_PUBLIC_E2E_AUTH === "1") window.__TB_E2E_AUTH__ = null;
  else if (fb) void fb.then((m) => m.signOutFirebase()).catch(() => undefined);
  applyUser(null);
};

export function closeSignIn(): void {
  setRedirectError(null);
  setSignInOpen(false);
}

/** The message for a redirect sign-in that did not finish, or null. Used by SignInSheet. */
export function useRedirectError(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => redirectError,
    () => null,
  );
}

/** Whether the sign-in dialog is open. Used by SignInSheet. */
export function useSignInOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => signInOpen,
    () => false,
  );
}

/** Count one AI call locally so the "questions left" line stays current without another request. */
export function noteAiCall(): void {
  const me = state.me;
  if (!me) return;
  setState({ me: { ...me, ai_quota: { ...me.ai_quota, used: Math.min(me.ai_quota.limit, me.ai_quota.used + 1) } } });
}

/** The server said this account is not on the pilot list (or the daily limit is used up). */
export function noteAiBlocked(reason: "ai_not_enabled" | "user_quota"): void {
  const me = state.me;
  if (!me) return;
  if (reason === "ai_not_enabled") setState({ me: { ...me, ai_enabled: false } });
  else setState({ me: { ...me, ai_quota: { ...me.ai_quota, used: me.ai_quota.limit } } });
}

const SERVER_STATE: AuthState = INITIAL;

export function useAuthState(): AuthState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER_STATE,
  );
}

export function useAuth(): AuthState & { signIn(): void; signOut(): void; refreshMe(): Promise<void> } {
  const s = useAuthState();
  return { ...s, signIn, signOut, refreshMe };
}

/** Remember locally that this account's AI access request was sent. */
export function noteAccessRequested(): void {
  const me = state.me;
  if (me) setState({ me: { ...me, ai_access: "pending" } });
}
