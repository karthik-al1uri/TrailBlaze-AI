/** True when the page runs as an installed app (Home Screen / Android install), not in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  } catch {
    // matchMedia unavailable: fall through to the iOS flag
  }
  return (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/**
 * The installed app signs in by redirect, and Safari (iOS 16.1+) partitions third-party storage, so
 * there the auth handler is served from the app's own origin (next.config.ts proxies /__/auth) and
 * authDomain is that host. A browser tab keeps the configured domain and the popup flow.
 */
export function chooseAuthDomain(standalone: boolean, envDomain: string | undefined, host: string): string | undefined {
  return standalone && host ? host : envDomain;
}
