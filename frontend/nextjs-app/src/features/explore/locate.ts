export type Located = { ok: true; lat: number; lng: number } | { ok: false; reason: "denied" | "unavailable" };

/** Asks the browser where the user is. Never guesses: a refusal or a failure is returned as it is. */
export function locate(timeoutMs = 10000): Promise<Located> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ ok: false, reason: "unavailable" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ ok: true, lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => resolve({ ok: false, reason: err.code === err.PERMISSION_DENIED ? "denied" : "unavailable" }),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}
