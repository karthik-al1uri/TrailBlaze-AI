"use client";

import { useSyncExternalStore } from "react";

/**
 * "Offline" for the UI: the browser says so, or the last request we made was classified `offline`
 * (backend or proxy unreachable) and no request has succeeded since. apiFetch reports every
 * outcome here, so the flag clears itself as soon as anything works again.
 */
let apiOffline = false;
let lastOfflineAt = 0;
const listeners = new Set<() => void>();

/**
 * Called by apiFetch for every finished request. `startedAt` is when the request began: a success
 * that began before the latest offline failure (a slow reply from before the outage) does not
 * count as proof the connection is back.
 */
export function noteRequestOutcome(offline: boolean, startedAt: number): void {
  if (offline) lastOfflineAt = Date.now();
  else if (startedAt < lastOfflineAt) return;
  if (offline === apiOffline) return;
  apiOffline = offline;
  listeners.forEach((l) => l());
}

export function isOffline(): boolean {
  return apiOffline || (typeof navigator !== "undefined" && navigator.onLine === false);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

/** False while the app is offline (see above). Server render and first paint assume online. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, () => !isOffline(), () => true);
}
