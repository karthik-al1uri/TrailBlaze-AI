// Firebase Auth, loaded only through a dynamic import from auth.ts so it stays out of the first-load
// bundle. Google popup sign-in only; there is no anonymous or email sign-in.
import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import {
  GoogleAuthProvider,
  deleteUser,
  getAuth,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut as fbSignOut,
  type Auth,
  type User,
} from "firebase/auth";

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
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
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
