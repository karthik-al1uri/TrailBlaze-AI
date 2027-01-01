// Firebase Auth, loaded only through a dynamic import from auth.ts so it stays out of the first-load
// bundle. Google sign-in only (popup in a browser tab, redirect in the installed app); there is no anonymous or email sign-in.
import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  GoogleAuthProvider,
  deleteUser,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signInWithRedirect,
  signOut as fbSignOut,
  type Auth,
  type User,
} from "firebase/auth";
import { chooseAuthDomain, isStandalone } from "./standalone";

export interface FbUser {
  uid: string;
  name: string;
  email: string;
  photoUrl: string | null;
}

function app(): FirebaseApp {
  if (getApps().length) return getApp();
  return initializeApp({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: chooseAuthDomain(
      isStandalone(),
      process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
      window.location.host,
    ),
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  });
}

function auth(): Auth {
  return getAuth(app());
}

function toUser(u: User): FbUser {
  return {
    uid: u.uid,
    name: u.displayName || "",
    email: u.email || "",
    photoUrl: u.photoURL || null,
  };
}

/** Calls `cb` with the signed-in user (or null) now and on every change. */
export function watchUser(cb: (u: FbUser | null) => void): () => void {
  return onAuthStateChanged(auth(), (u) => cb(u ? toUser(u) : null));
}

export async function signInWithGoogle(): Promise<FbUser> {
  const cred = await signInWithPopup(auth(), new GoogleAuthProvider());
  return toUser(cred.user);
}

/**
 * Installed-app sign-in: leaves the page for Google and comes back to this URL; the result is read
 * by completeRedirect() on the next load. Popups are unreliable in a standalone iOS web app.
 */
export async function signInWithGoogleRedirect(): Promise<void> {
  await signInWithRedirect(auth(), new GoogleAuthProvider());
}

/** Finish a redirect sign-in after the page reloads. Null when there was none; throws when it failed. */
export async function completeRedirect(): Promise<FbUser | null> {
  const cred = await getRedirectResult(auth());
  return cred ? toUser(cred.user) : null;
}

export async function signOutFirebase(): Promise<void> {
  await fbSignOut(auth());
}

export async function idToken(forceRefresh = false): Promise<string | null> {
  const u = auth().currentUser;
  return u ? u.getIdToken(forceRefresh) : null;
}

/** Delete the Firebase user; asks for a fresh Google sign-in once when Firebase requires it. */
export async function deleteFirebaseUser(): Promise<void> {
  const u = auth().currentUser;
  if (!u) return;
  try {
    await deleteUser(u);
  } catch (e) {
    if ((e as { code?: string }).code !== "auth/requires-recent-login") throw e;
    await reauthenticateWithPopup(u, new GoogleAuthProvider());
    await deleteUser(u);
  }
}
