"use client";

import { useEffect } from "react";

/** Registers /sw.js in production builds only (no service worker in `next dev`). Renders nothing. */
export default function ServiceWorkerRegister() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  return null;
}
