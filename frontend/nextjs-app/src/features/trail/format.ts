/**
 * Estimated hiking time by Naismith's rule: 5 km/h plus 1 hr per 600 m of ascent.
 * Never negative. Null (row hidden) when the distance is missing or zero.
 */
export function estimateHours(miles?: number | null, gainFt?: number | null): number | null {
  if (typeof miles !== "number" || !Number.isFinite(miles) || miles <= 0) return null;
  const km = miles * 1.60934;
  const gainM = Math.max(0, Number.isFinite(gainFt ?? NaN) ? (gainFt as number) : 0) * 0.3048;
  const hours = Math.max(0, km / 5 + gainM / 600);
  return hours > 0 ? hours : null;
}

export function formatDuration(hours: number): string {
  const totalMin = Math.max(1, Math.round(hours * 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

/** "1 hr 40 min", or null when it cannot be estimated. */
export function estimateHikingTime(miles?: number | null, gainFt?: number | null): string | null {
  const h = estimateHours(miles, gainFt);
  return h === null ? null : formatDuration(h);
}

export function formatDay(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  if (Number.isNaN(d.getTime())) return dateStr;
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const diff = Math.round((d.getTime() - today.getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function monthLabel(month: number): string {
  return MONTHS[Math.max(1, Math.min(12, month)) - 1];
}

/** File-safe name for a download: letters, digits, dash and underscore only. */
export function safeFileName(name: string, ext: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${base || "trail"}.${ext}`;
}

/**
 * Text the narrate endpoint returns with a 200 when it has no real summary. The local backend now
 * answers 503 (reason assistant_unavailable) instead, but the production backend (revision 00004,
 * used by Vercel previews) still returns this text until a later approved deploy, so keep the
 * check: placeholder text must never be shown as a summary.
 */
const NARRATE_PLACEHOLDERS = ["AI narrative unavailable", "Unable to generate AI preview"];
export function isPlaceholderNarrative(text: string): boolean {
  return NARRATE_PLACEHOLDERS.some((p) => text.trim().startsWith(p));
}
