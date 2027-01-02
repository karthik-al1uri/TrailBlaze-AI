import { estimateHikingTime, formatDuration } from "./format.ts";

/** The Stage 4.5a quality fields of a trail, all optional (an older server sends none of them). */
export interface QualityFields {
  length_miles?: number | null;
  mapped_length_miles?: number | null;
  elevation_gain_ft?: number | null;
  est_time_min?: number | null;
  avg_rating?: number | null;
  review_count?: number | null;
  low_confidence?: boolean;
  hidden_fields?: string[];
}

const isHidden = (t: QualityFields, field: string) => !!t.hidden_fields?.includes(field);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

/**
 * The one length to show as "Length". `length_miles` is already the primary length (mapped when it
 * differs a lot from the listed one, else listed). A missing `mapped_length_miles` means "equal to
 * length_miles". Null when the API hid it as untrustworthy.
 */
export function displayLengthMi(t: QualityFields): number | null {
  if (isHidden(t, "length")) return null;
  if (positive(t.length_miles)) return t.length_miles;
  return positive(t.mapped_length_miles) ? t.mapped_length_miles : null;
}

export function displayGainFt(t: QualityFields): number | null {
  if (isHidden(t, "elevation")) return null;
  return positive(t.elevation_gain_ft) ? t.elevation_gain_ft : null;
}

/** "1 hr 40 min" from the server's estimate; our own Naismith estimate when the server sends none (null or absent) and the trail is not low_confidence. */
export function displayTime(t: QualityFields): string | null {
  if (isHidden(t, "time") || isHidden(t, "length")) return null;
  if (positive(t.est_time_min)) return formatDuration(t.est_time_min / 60);
  // No server estimate (trail without a metrics row: null or absent): old client estimate, unless
  // the data is doubtful. A low_confidence trail shows no invented time.
  if (t.low_confidence) return null;
  return estimateHikingTime(displayLengthMi(t), displayGainFt(t));
}

/** A rating counts only with at least one counted review behind it. */
export function countedRating(t: QualityFields): { rating: number; count: number } | null {
  const count = typeof t.review_count === "number" ? t.review_count : 0;
  return positive(t.avg_rating) && count > 0 ? { rating: t.avg_rating, count } : null;
}
