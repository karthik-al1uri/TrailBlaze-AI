/**
 * API client for TrailBlaze. Uses Next.js rewrites to proxy /api/* to the service.
 * Every fetcher resolves to an ApiResult (see apiFetch.ts) and never throws.
 */
import { apiFetch, apiError, mapResult, type ApiResult } from "./apiFetch";
import { COPY } from "./copy";

/** A trail identifier source: anything with an optional stable trail_id and a name. */
export interface TrailRefLike {
  trail_id?: string | null;
  name: string;
}

/** Stable trail_id when the trail has one, else the legacy name. */
export function trailRef(t: TrailRefLike): string {
  return t.trail_id || t.name;
}

/** True when a string looks like a stable trail_id (cotrex:12, usfs:n-slug, osm:5, nps:n-slug). */
export function looksLikeTrailId(s: string): boolean {
  return /^(cotrex|usfs|osm|nps):\S+$/i.test(s.trim());
}

export interface TrailReference {
  trail_id?: string;
  source?: string;
  name: string;
  difficulty?: string;
  length_miles?: number;
  elevation_gain_ft?: number;
  /** Low-confidence trail: these numbers ("length", "elevation", "time") are not shown. */
  hidden_fields?: string[];
  surface?: string;
  location?: string;
  nearby_city?: string;
  trailblaze_score?: number;
  wildlife_alert?: boolean;
  wildlife_alert_species?: string[];
}

export interface ChatResponse {
  answer: string;
  route?: string;
  trails_referenced: TrailReference[];
  weather_context?: string;
  session_id?: string;
  /** Id of the saved assistant message; used to rate the answer. */
  message_id?: string;
  quality_check?: Record<string, unknown>;
}

export interface Trail {
  est_time_min?: number | null;
  low_confidence?: boolean;
  hidden_fields?: string[];
  region?: string;
  trail_id?: string;
  source?: string;
  cotrex_fid?: number;
  name: string;
  trail_type?: string;
  surface?: string;
  difficulty?: string;
  length_miles?: number;
  min_elevation_ft?: number;
  max_elevation_ft?: number;
  elevation_gain_ft?: number;
  hiking?: boolean;
  bike?: boolean;
  horse?: boolean;
  dogs?: string;
  manager?: string;
  reviews?: { text: string; rating: number; source: string }[];
  trailblaze_score?: number;
  wildlife_alert?: boolean;
  wildlife_alert_species?: string[];
}

export interface TrailListResponse {
  trails: Trail[];
  total: number;
  page: number;
  page_size: number;
}

const BASE = "";

export interface WarmupResult {
  ready: boolean;
  state?: string;
}

let warmupPromise: Promise<WarmupResult> | null = null;
let warmupSettled = false;
let warmupReady = false;

/**
 * Wake the backend AI stack once (cached). Never rejects: resolves to
 * {ready:false} on error or timeout. Safe to call from anywhere, repeatedly.
 */
export function warmupAssistant(): Promise<WarmupResult> {
  if (!warmupPromise) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 55000);
    warmupPromise = fetch(`${BASE}/api/warmup`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return { ready: false } as WarmupResult;
        const body = await res.json();
        return { ready: body?.ready === true, state: body?.state } as WarmupResult;
      })
      .catch(() => ({ ready: false }) as WarmupResult)
      .then((result) => {
        clearTimeout(timer);
        warmupSettled = true;
        warmupReady = result.ready;
        return result;
      });
  }
  return warmupPromise;
}

/** True once the warm-up call has resolved with ready:true. */
export function isAssistantWarm(): boolean {
  return warmupReady;
}

/** True while the warm-up call has been started but has not resolved yet. */
export function isWarmupPending(): boolean {
  return warmupPromise !== null && !warmupSettled;
}

/** POST /api/chat. 429 keeps the server's friendly text; 503 means the assistant is unavailable. */
export async function sendChat(
  query: string,
  sessionId?: string,
  language: string = "en"
): Promise<ApiResult<ChatResponse>> {
  return apiFetch<ChatResponse>(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, session_id: sessionId, language }),
    timeoutMs: 90000,
    auth: "required",
  });
}

export type FeedbackReason = "wrong_trail" | "wrong_facts" | "not_helpful" | "unsafe" | "other";

/** POST /api/chat/feedback: a thumb on one assistant answer (one rating per user per message). */
export async function sendChatFeedback(fb: {
  message_id: string;
  session_id: string;
  rating: "up" | "down";
  reason?: FeedbackReason;
  comment?: string;
}): Promise<ApiResult<{ rating: "up" | "down"; reason: FeedbackReason | null }>> {
  return apiFetch(`${BASE}/api/chat/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fb),
    auth: "required",
  });
}

export async function fetchTrails(
  page = 1,
  pageSize = 20,
  filters: Record<string, string> = {}
): Promise<ApiResult<TrailListResponse>> {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    ...filters,
  });
  return apiFetch<TrailListResponse>(`${BASE}/api/trails?${params}`, {
    isEmpty: (d) => !d?.trails?.length,
  });
}

export async function searchTrails(
  name: string,
  pageSize = 10
): Promise<ApiResult<TrailListResponse>> {
  return apiFetch<TrailListResponse>(
    `${BASE}/api/trails/search/${encodeURIComponent(name)}?page_size=${pageSize}`,
    {
      isEmpty: (d) => !d?.trails?.length,
      emptyOn404: { trails: [], total: 0, page: 1, page_size: pageSize },
    }
  );
}

export interface BestDayPrediction {
  trail_name: string;
  best_date: string;
  score: number;
  reason: string;
  daily_scores: { date: string; score: number }[];
}

export async function fetchBestDayPrediction(
  trailRefStr: string
): Promise<ApiResult<BestDayPrediction>> {
  return apiFetch<BestDayPrediction>(
    `${BASE}/api/trails/best-day/${encodeURIComponent(trailRefStr)}`
  );
}

export interface CrowdForecastDay {
  date: string;
  score: number;
  level: string;
}

export interface CrowdPrediction {
  trail_name: string;
  target_date: string;
  score: number;
  level: string;
  best_time: string;
  weekly_forecast: CrowdForecastDay[];
}

export async function fetchCrowdPrediction(
  trailRefStr: string,
  date?: string
): Promise<ApiResult<CrowdPrediction>> {
  const params = new URLSearchParams();
  if (date) params.set("date", date);
  const q = params.toString();
  return apiFetch<CrowdPrediction>(
    `${BASE}/api/trails/crowd/${encodeURIComponent(trailRefStr)}${q ? `?${q}` : ""}`
  );
}

export interface SeasonalHeatmap {
  trail_name: string;
  best_months: number[];
  worst_months: number[];
  monthly_scores: Record<string, number>;
}

export async function fetchSeasonalHeatmap(
  trailRefStr: string
): Promise<ApiResult<SeasonalHeatmap>> {
  return apiFetch<SeasonalHeatmap>(
    `${BASE}/api/trails/seasonal/${encodeURIComponent(trailRefStr)}`
  );
}

export interface IsochroneResponse {
  polygon: {
    type: string;
    coordinates: number[][][];
  } | null;
  duration_minutes: number;
  center: { lat: number; lng: number };
  error?: string;
  approximate?: boolean;
  message?: string;
}

export async function fetchIsochrone(
  lat: number,
  lng: number,
  durationMinutes: number = 60
): Promise<ApiResult<IsochroneResponse>> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    duration_minutes: String(durationMinutes),
  });
  return apiFetch<IsochroneResponse>(`${BASE}/api/isochrone?${params}`, { timeoutMs: 30000 });
}

export interface GeocodeHit {
  lat: number;
  lng: number;
}

/**
 * Look up a town or address (OpenStreetMap Nominatim). `empty` means no match;
 * a failure is an `error` result with user-facing copy, never a silent null.
 */
export async function geocodeAddress(address: string): Promise<ApiResult<GeocodeHit | null>> {
  const params = new URLSearchParams({ q: address, format: "json", limit: "1" });
  const r = await apiFetch<Array<{ lat: string; lon: string }>>(
    `https://nominatim.openstreetmap.org/search?${params}`,
    { timeoutMs: 15000 },
  );
  if (r.status === "error") return apiError(r.kind, COPY.geocodeFailed);
  const hit = Array.isArray(r.data) ? r.data[0] : undefined;
  const lat = hit ? parseFloat(hit.lat) : NaN;
  const lng = hit ? parseFloat(hit.lon) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { status: "empty", data: null };
  return { status: "ok", data: { lat, lng } };
}

export interface MapTrail {
  trail_id?: string;
  resolved_from?: string; // set by /by-id when the requested id was a legacy alias
  source?: string;
  name: string;
  difficulty?: string;
  length_miles?: number;
  elevation_gain_ft?: number;
  manager?: string;
  region?: string;
  location?: string;
  nearby_city?: string;
  lat?: number;
  lng?: number;
  hiking?: boolean;
  dogs?: string;
  surface?: string;
  avg_rating?: number;
  review_count: number;
  hp_summary?: string;
  trailblaze_score?: number;
  wildlife_alert?: boolean;
  wildlife_alert_species?: string[];
  /** Stage 4.5a quality fields. Every one is optional: /featured leaves out values equal to length_miles or the default source. */
  length_source?: "mapped" | "listed" | null;
  listed_length_miles?: number | null;
  mapped_length_miles?: number | null;
  elevation_gain_source?: "computed" | "listed" | null;
  /** Naismith estimate in minutes. null = unknown or hidden; undefined = the server does not send it. */
  est_time_min?: number | null;
  low_confidence?: boolean;
  low_confidence_reasons?: string[];
  /** Fields the API nulled because they cannot be trusted: "length", "elevation", "time", "manager". */
  hidden_fields?: string[];
  exclude_from_map?: boolean;
}

export interface MapTrailsResponse {
  trails: MapTrail[];
  total: number;
}

/** Empty when the service returns no trails. */
export async function fetchFeaturedTrails(
  limit = 30,
  difficulty?: string
): Promise<ApiResult<MapTrailsResponse>> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (difficulty) params.set("difficulty", difficulty);
  return apiFetch<MapTrailsResponse>(`${BASE}/api/trails/featured?${params}`, {
    isEmpty: (d) => !d?.trails?.length,
    timeoutMs: 30000,
  });
}

/**
 * The few trails of the home's Featured row (a few KB), so the row can draw before the full list
 * (`fetchFeaturedTrails`, ~1.9 MB) has arrived. Old servers answer 404: the row then waits for the list.
 */
export async function fetchFeaturedCards(n = 12): Promise<ApiResult<MapTrailsResponse>> {
  return apiFetch<MapTrailsResponse>(`${BASE}/api/trails/featured/cards?n=${n}`, {
    isEmpty: (d) => !d?.trails?.length,
    timeoutMs: 8000,
  });
}

/** Look up one trail by stable trail_id. A 404 is `error/not_found`. */
export async function fetchTrailById(trailId: string): Promise<ApiResult<MapTrail>> {
  const r = await apiFetch<{ trail?: MapTrail } & Partial<MapTrail>>(
    `${BASE}/api/trails/by-id/${encodeURIComponent(trailId)}`
  );
  if (r.status === "error") return r;
  const t = (r.data?.trail ?? r.data) as Partial<MapTrail> | null;
  if (!t || typeof t.name !== "string") return apiError("not_found");
  return {
    status: "ok",
    data: { review_count: 0, ...t, trail_id: t.trail_id ?? trailId } as MapTrail,
  };
}

export interface ElevationPoint {
  distance_mi: number;
  elev_ft: number;
  /** Sampled position; missing on the old on-demand profile. */
  lat?: number;
  lng?: number;
}

export interface TrailGeometry {
  trail_id?: string;
  source?: string;
  name: string;
  feature_id?: number;
  /** One path per segment, each [lng, lat][]. */
  paths?: [number, number][][];
  /** Flattened coordinates [lng, lat][] (legacy; prefer paths). */
  coordinates: [number, number][];
  elevation_profile?: ElevationPoint[];
  /** The real ends of the stitched route. */
  start?: { lat: number; lng: number } | null;
  end?: { lat: number; lng: number } | null;
  length_mi?: number | null;
  low_confidence?: boolean;
  hidden_fields?: string[];
}

/** Non-empty [lng, lat][] paths for a geometry: `paths` when present, else flattened `coordinates`. */
export function geometryPaths(g: TrailGeometry): [number, number][][] {
  const paths = (g.paths ?? []).filter((p) => p.length > 0);
  if (paths.length) return paths;
  return g.coordinates?.length ? [g.coordinates] : [];
}

export interface TrailheadPoint {
  name: string;
  latitude: number;
  longitude: number;
}

export interface GeometryResponse {
  trails: TrailGeometry[];
  trailheads: TrailheadPoint[];
  /** Refs (as sent) the server answered: in `trails`, or with no route on file / no such trail. */
  processed?: string[];
  /** Refs past the server's per-request limit (GEOMETRY_MAX_IDS) that it did not look at. */
  skipped?: string[];
}

/** The server looks at this many trails per /api/geometry request (backend MAX_NAMES). */
export const GEOMETRY_MAX_IDS = 5;

/** Accepts trails (preferred) or plain name strings. Uses ids= when every trail has an id. */
export async function fetchGeometry(
  trails: (TrailRefLike | string)[]
): Promise<ApiResult<GeometryResponse>> {
  const items: TrailRefLike[] = trails.map((t) =>
    typeof t === "string" ? { name: t } : t
  );
  const allIds = items.length > 0 && items.every((t) => !!t.trail_id);
  const query = allIds
    ? `ids=${encodeURIComponent(items.map((t) => t.trail_id).join(","))}`
    : `names=${encodeURIComponent(items.map((t) => t.name).join(","))}`;
  return apiFetch<GeometryResponse>(`${BASE}/api/geometry?${query}`, { timeoutMs: 30000 });
}

export interface TrailPreview {
  trail_id: string;
  /** Simplified [lng, lat] segments, at most 80 points in all. */
  paths: [number, number][][];
}

/** Small route outlines for up to 12 trails in one request. Trails with no stored route are left out. */
export async function fetchPreviews(ids: string[]): Promise<ApiResult<{ previews: TrailPreview[] }>> {
  return apiFetch<{ previews: TrailPreview[] }>(
    `${BASE}/api/geometry/previews?ids=${encodeURIComponent(ids.slice(0, 12).join(","))}`,
    { timeoutMs: 15000 },
  );
}

export interface TrailPhoto {
  title: string;
  url: string;
  thumb_url: string;
  description: string;
  credit?: string;
  license?: string;
  license_url?: string | null;
  source?: "wikimedia" | "mapillary" | "nps" | string;
  source_page_url?: string | null;
  width?: number;
  height?: number;
  distance_m?: number;
}

export interface PhotoResponse {
  trail_name: string;
  /** "Photo near this trail" */
  label?: string;
  photos: TrailPhoto[];
}

export async function fetchPhotos(
  trail: TrailRefLike,
  location?: string
): Promise<ApiResult<PhotoResponse>> {
  const params = new URLSearchParams(
    trail.trail_id ? { trail_id: trail.trail_id } : { name: trail.name }
  );
  if (location) params.set("location", location);
  return apiFetch<PhotoResponse>(`${BASE}/api/photos?${params}`, {
    isEmpty: (d) => !d?.photos?.length,
  });
}

// --- Weather ---

export interface DayForecast {
  date: string;
  weather_code: number;
  weather_desc: string;
  weather_icon: string;
  temp_high_f: number;
  temp_low_f: number;
  precipitation_sum_in: number;
  snowfall_sum_in: number;
  wind_max_mph: number;
  precipitation_prob: number;
}

export interface CurrentWeather {
  temp_f: number;
  feels_like_f: number;
  humidity_pct: number;
  weather_code: number;
  weather_desc: string;
  weather_icon: string;
  wind_mph: number;
  wind_gusts_mph: number;
  uv_index: number;
}

export interface WeatherResponse {
  location: string;
  lat: number;
  lng: number;
  current?: CurrentWeather;
  forecast: DayForecast[];
  safety_notes: string[];
  hiking_advisory: string;
  error?: string;
}

export async function fetchWeather(
  lat: number,
  lng: number,
  location: string = "Trail area"
): Promise<ApiResult<WeatherResponse>> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    location,
  });
  return apiFetch<WeatherResponse>(`${BASE}/api/weather?${params}`);
}

export async function fetchTrailsByRegion(
  region: string,
  difficulty?: string,
  source?: string,
  limit: number = 50
): Promise<ApiResult<Trail[]>> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (difficulty) params.set("difficulty", difficulty);
  if (source) params.set("source", source);
  return apiFetch<Trail[]>(
    `${BASE}/api/trails/by-region/${encodeURIComponent(region)}?${params}`,
    { isEmpty: (d) => !d?.length, emptyOn404: [] }
  );
}

export interface ConditionReport {
  trail_id?: string;
  id: string;
  trail_name: string;
  condition: string;
  note: string;
  reported_at: string;
}

export async function fetchTrailConditions(
  trailRefStr: string
): Promise<ApiResult<ConditionReport[]>> {
  return apiFetch<ConditionReport[]>(
    `${BASE}/api/conditions/${encodeURIComponent(trailRefStr)}`,
    { isEmpty: (d) => !d?.length, emptyOn404: [] }
  );
}

export async function submitTrailCondition(
  trail: TrailRefLike,
  condition: string,
  note?: string
): Promise<ApiResult<unknown>> {
  return apiFetch<unknown>(`${BASE}/api/conditions/report`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      trail_name: trail.name,
      ...(trail.trail_id ? { trail_id: trail.trail_id } : {}),
      condition,
      note: note || "",
    }),
    auth: "required",
  });
}

interface INatObservation {
  observed_on?: string;
  taxon?: {
    name?: string;
    preferred_common_name?: string;
    iconic_taxon_name?: string;
    default_photo?: { square_url?: string };
  };
}

export interface WildlifeObservation {
  name: string;
  scientific: string;
  observed_on: string;
  photo_url: string | null;
  iconic_taxon: string;
}

/** iNaturalist research-grade sightings near a point (third-party service, 8 s timeout). */
export async function fetchWildlifeNearTrail(
  lat: number,
  lng: number,
  radiusMiles: number = 2
): Promise<ApiResult<WildlifeObservation[]>> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    radius: String(radiusMiles),
    quality_grade: "research",
    per_page: "12",
    order_by: "observed_on",
    order: "desc",
  });
  const r = await apiFetch<{ results?: INatObservation[] }>(
    `https://api.inaturalist.org/v1/observations?${params}`,
    { timeoutMs: 8000 }
  );
  return mapResult(
    r,
    (data) => {
      const seen = new Set<string>();
      const results: WildlifeObservation[] = [];
      for (const obs of data?.results ?? []) {
        if (!obs.taxon) continue;
        const name = obs.taxon.preferred_common_name || obs.taxon.name;
        if (!name || seen.has(name)) continue;
        seen.add(name);
        results.push({
          name,
          scientific: obs.taxon.name || "",
          observed_on: obs.observed_on || "",
          photo_url: obs.taxon.default_photo?.square_url || null,
          iconic_taxon: obs.taxon.iconic_taxon_name || "Unknown",
        });
        if (results.length >= 6) break;
      }
      return results;
    },
    (list) => list.length === 0
  );
}

// --- Reviews ---

export type ConditionTag =
  | "dry"
  | "muddy"
  | "snow"
  | "icy"
  | "wet_crossings"
  | "downed_trees"
  | "overgrown"
  | "crowded"
  | "bugs";

export const CONDITION_TAGS: { value: ConditionTag; label: string }[] = [
  { value: "dry", label: "Dry" },
  { value: "muddy", label: "Muddy" },
  { value: "snow", label: "Snow" },
  { value: "icy", label: "Icy" },
  { value: "wet_crossings", label: "Wet crossings" },
  { value: "downed_trees", label: "Downed trees" },
  { value: "overgrown", label: "Overgrown" },
  { value: "crowded", label: "Crowded" },
  { value: "bugs", label: "Bugs" },
];

export type AccuracyAnswer = "accurate" | "inaccurate" | "not_sure";
export type AccuracyField = "length" | "difficulty" | "conditions";
export type ReviewAccuracy = Partial<Record<AccuracyField, AccuracyAnswer>>;
export type AccuracyCounts = Record<AccuracyField, Record<AccuracyAnswer, number>>;

export interface Review {
  id: string;
  rating: number;
  title?: string;
  body?: string;
  hike_date?: string;
  difficulty_felt?: string;
  condition_tags?: ConditionTag[];
  accuracy?: ReviewAccuracy;
  created_at: string;
  updated_at?: string;
  /** True only for the signed-in caller's own review. */
  mine?: boolean;
}

export interface ReviewSummary {
  average_rating: number;
  total_reviews: number;
  rating_breakdown: Record<number, number>;
  difficulty_breakdown: {
    easier: number;
    as_expected: number;
    harder: number;
  };
  sentiment_summary?: {
    positive_pct: number;
    themes: Record<string, number>;
    last_analyzed: string;
    review_count_analyzed: number;
  } | null;
  accuracy?: AccuracyCounts;
}

export async function fetchReviews(
  trailRefStr: string,
  limit: number = 10
): Promise<ApiResult<Review[]>> {
  const params = new URLSearchParams({
    limit: String(limit),
    sort: "newest",
  });
  return apiFetch<Review[]>(
    `${BASE}/api/reviews/${encodeURIComponent(trailRefStr)}?${params}`,
    { isEmpty: (d) => !d?.length, emptyOn404: [], auth: "optional" }
  );
}

/** A 404 means "no reviews yet": `empty` with null data. */
export async function fetchReviewSummary(
  trailRefStr: string
): Promise<ApiResult<ReviewSummary | null>> {
  return apiFetch<ReviewSummary | null>(
    `${BASE}/api/reviews/${encodeURIComponent(trailRefStr)}/summary`,
    { emptyOn404: null }
  );
}

/** The editable fields of a review (POST and PUT bodies). */
export interface ReviewInput {
  rating: number;
  title?: string;
  body?: string;
  hike_date?: string;
  difficulty_felt?: string;
  condition_tags?: ConditionTag[];
  accuracy?: ReviewAccuracy;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

export async function submitReview(
  review: ReviewInput & { trail_name: string; trail_id: string },
): Promise<ApiResult<Review>> {
  return apiFetch<Review>(`${BASE}/api/reviews`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(review),
    auth: "required",
  });
}

export async function updateReview(id: string, review: ReviewInput): Promise<ApiResult<Review>> {
  return apiFetch<Review>(`${BASE}/api/reviews/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(review),
    auth: "required",
  });
}

export async function deleteReview(id: string): Promise<ApiResult<null>> {
  return apiFetch<null>(`${BASE}/api/reviews/${encodeURIComponent(id)}`, { method: "DELETE", auth: "required" });
}

export async function reportReview(id: string, reason?: string): Promise<ApiResult<{ reported: boolean }>> {
  return apiFetch<{ reported: boolean }>(`${BASE}/api/reviews/${encodeURIComponent(id)}/report`, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(reason ? { reason } : {}),
    auth: "required",
  });
}

export interface SunTimesResponse {
  sunrise?: string | null;
  sunset?: string | null;
  solar_noon?: string | null;
  day_length?: string | null;
  golden_hour_start?: string | null;
  error?: string | null;
}

export async function fetchSunTimes(
  lat: number,
  lng: number
): Promise<ApiResult<SunTimesResponse>> {
  return apiFetch<SunTimesResponse>(`${BASE}/api/sun?lat=${lat}&lng=${lng}`);
}

export async function generateItinerary(
  days: number = 3,
  difficulty?: string,
  region?: string,
  interests?: string
): Promise<ApiResult<{ itinerary: string; days: number }>> {
  return apiFetch<{ itinerary: string; days: number }>(`${BASE}/api/itineraries/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ days, difficulty, region, interests }),
    timeoutMs: 90000,
    auth: "required",
  });
}

export interface SurpriseTrailResponse {
  trail: TrailReference;
  tagline: string;
}

export async function fetchSurpriseTrail(
  difficulty?: string
): Promise<ApiResult<SurpriseTrailResponse>> {
  const params = new URLSearchParams();
  if (difficulty) params.set("difficulty", difficulty);
  const q = params.toString();
  return apiFetch<SurpriseTrailResponse>(`${BASE}/api/trails/surprise${q ? `?${q}` : ""}`);
}

export interface NPSAlert {
  title: string;
  description: string;
  category: string;
  url?: string | null;
}

export interface NPSAlertsResponse {
  alerts: NPSAlert[];
  park_code: string;
  error?: string | null;
}

export async function fetchNPSAlerts(
  parkCode: string = "romo"
): Promise<ApiResult<NPSAlertsResponse>> {
  return apiFetch<NPSAlertsResponse>(
    `${BASE}/api/nps/alerts?park_code=${encodeURIComponent(parkCode)}`,
    { isEmpty: (d) => !d?.alerts?.length }
  );
}

export interface NarrativeResponse {
  narrative: string;
  /** ISO UTC time the text was generated (shared 3 hour cache). */
  cached_at?: string;
  cached?: boolean;
}

/** A 429 keeps the server's friendly text in `message`. */
export async function fetchNarrative(
  trailName: string,
  weatherSummary: string = "",
  season: string = "",
  trailId?: string
): Promise<ApiResult<NarrativeResponse>> {
  return apiFetch<NarrativeResponse>(`${BASE}/api/trails/narrate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      trail_name: trailName,
      weather_summary: weatherSummary,
      season: season,
      ...(trailId ? { trail_id: trailId } : {}),
    }),
    isEmpty: (d) => !d?.narrative,
    timeoutMs: 60000,
  });
}

export async function fetchNearbyTrails(
  lat: number,
  lng: number,
  radiusMiles: number = 5,
  exclude?: TrailRefLike,
  limit: number = 5
): Promise<ApiResult<Trail[]>> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    radius_miles: String(radiusMiles),
    limit: String(limit),
  });
  if (exclude?.trail_id) params.set("exclude_trail_id", exclude.trail_id);
  else if (exclude?.name) params.set("exclude_name", exclude.name);
  return apiFetch<Trail[]>(`${BASE}/api/trails/nearby?${params}`, {
    isEmpty: (d) => !d?.length,
    emptyOn404: [],
  });
}

// --- GPX Data (inline viewer) ---

export interface GpxStats {
  distance_mi: number;
  elevation_gain_ft: number;
  elevation_loss_ft: number;
  min_elevation_ft: number | null;
  max_elevation_ft: number | null;
  waypoint_count: number;
}

export interface GpxElevationPoint {
  distance_mi: number;
  elev_ft: number;
  lat?: number;
  lng?: number;
}

export interface GpxDataResponse {
  gpx: string;
  stats: GpxStats;
  elevation_profile: GpxElevationPoint[];
}

export interface SimilarTrail {
  trail_id?: string;
  source?: string;
  name: string;
  difficulty?: string;
  length_miles?: number;
  elevation_gain_ft?: number;
  nearby_city?: string;
  location?: string;
  trailblaze_score?: number;
  surface?: string;
  region?: string;
  est_time_min?: number | null;
  low_confidence?: boolean;
  hidden_fields?: string[];
}

export async function fetchSimilarTrails(
  trailRefStr: string,
  limit = 5
): Promise<ApiResult<SimilarTrail[]>> {
  const r = await apiFetch<{ similar_trails?: SimilarTrail[] }>(
    `${BASE}/api/trails/similar/${encodeURIComponent(trailRefStr)}?limit=${limit}`,
    { emptyOn404: { similar_trails: [] } }
  );
  return mapResult(r, (d) => d?.similar_trails || [], (list) => list.length === 0);
}

export interface RecentCondition {
  trail_id?: string;
  trail_name: string;
  condition: string;
  note: string;
  reported_at: string;
}

export async function fetchRecentConditions(
  limit = 15
): Promise<ApiResult<RecentCondition[]>> {
  return apiFetch<RecentCondition[]>(`${BASE}/api/conditions/recent?limit=${limit}`, {
    isEmpty: (d) => !d?.length,
    emptyOn404: [],
  });
}

/** A 404 (`error/not_found`) means the trail has no mapped route. */
export async function fetchGpxData(trail: TrailRefLike): Promise<ApiResult<GpxDataResponse>> {
  const params = new URLSearchParams(
    trail.trail_id ? { id: trail.trail_id } : { names: trail.name }
  );
  return apiFetch<GpxDataResponse>(`${BASE}/api/geometry/gpx-data?${params}`, { timeoutMs: 30000 });
}

/** POST /api/me/ai-access-request: ask the admin to turn on Ask AI for this account. */
export async function requestAiAccess(note?: string): Promise<ApiResult<{ status: "pending" | "approved" }>> {
  return apiFetch(`${BASE}/api/me/ai-access-request`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(note ? { note } : {}),
    auth: "required",
  });
}
