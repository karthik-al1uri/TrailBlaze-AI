/**
 * API client for the TrailBlaze backend.
 * Uses Next.js rewrites to proxy /api/* to the backend.
 */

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
  quality_check?: Record<string, unknown>;
}

export interface Trail {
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

/** A failed API call. status is 0 when the request never got a response. */
export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** 404 means "no such data"; anything else means the service failed. */
export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/** The friendly `detail` of a 429 rate-limit response, or null for other statuses. */
async function rateLimitDetail(res: Response): Promise<string | null> {
  if (res.status !== 429) return null;
  try {
    const body = await res.json();
    if (typeof body?.detail === "string" && body.detail) return body.detail;
  } catch {
    // fall through to the generic message
  }
  return "Too many AI requests right now. Please try again in a little while.";
}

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
    const timer = setTimeout(() => controller.abort(), 30000);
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

export async function sendChat(
  query: string,
  sessionId?: string,
  language: string = "en"
): Promise<ChatResponse> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, session_id: sessionId, language }),
  });
  if (!res.ok) {
    const limited = await rateLimitDetail(res);
    if (limited) throw new ApiError(limited, 429);
    throw new ApiError(`Chat failed: ${res.status}`, res.status);
  }
  return res.json();
}

export async function fetchTrails(
  page = 1,
  pageSize = 20,
  filters: Record<string, string> = {}
): Promise<TrailListResponse> {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
    ...filters,
  });
  const res = await fetch(`${BASE}/api/trails?${params}`);
  if (!res.ok) throw new Error(`Trails fetch failed: ${res.status}`);
  return res.json();
}

export async function searchTrails(
  name: string,
  pageSize = 10
): Promise<TrailListResponse> {
  const res = await fetch(
    `${BASE}/api/trails/search/${encodeURIComponent(name)}?page_size=${pageSize}`
  );
  if (!res.ok) throw new Error(`Search failed: ${res.status}`);
  return res.json();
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
): Promise<BestDayPrediction | null> {
  try {
    const res = await fetch(
      `${BASE}/api/trails/best-day/${encodeURIComponent(trailRefStr)}`
    );
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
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
): Promise<CrowdPrediction | null> {
  try {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    const q = params.toString();
    const res = await fetch(
      `${BASE}/api/trails/crowd/${encodeURIComponent(trailRefStr)}${q ? `?${q}` : ""}`
    );
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export interface SeasonalHeatmap {
  trail_name: string;
  best_months: number[];
  worst_months: number[];
  monthly_scores: Record<string, number>;
}

export async function fetchSeasonalHeatmap(
  trailRefStr: string
): Promise<SeasonalHeatmap | null> {
  try {
    const res = await fetch(
      `${BASE}/api/trails/seasonal/${encodeURIComponent(trailRefStr)}`
    );
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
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
): Promise<IsochroneResponse> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    duration_minutes: String(durationMinutes),
  });
  const res = await fetch(`${BASE}/api/isochrone?${params}`);
  if (!res.ok) throw new Error(`Isochrone fetch failed: ${res.status}`);
  return res.json();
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
  location?: string;
  nearby_city?: string;
  lat?: number;
  lng?: number;
  hiking?: boolean;
  dogs?: string;
  surface?: string;
  avg_rating?: number;
  review_count: number;
  hp_rating?: number;
  hp_summary?: string;
  hp_condition?: string;
  trailblaze_score?: number;
  wildlife_alert?: boolean;
  wildlife_alert_species?: string[];
}

export interface MapTrailsResponse {
  trails: MapTrail[];
  total: number;
}

export async function fetchFeaturedTrails(
  limit = 30,
  difficulty?: string
): Promise<MapTrailsResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (difficulty) params.set("difficulty", difficulty);
  const res = await fetch(`${BASE}/api/trails/featured?${params}`);
  if (!res.ok) throw new Error(`Featured trails fetch failed: ${res.status}`);
  return res.json();
}

/**
 * Look up one trail by stable trail_id. Returns null when it does not exist or the call fails.
 */
export async function fetchTrailById(trailId: string): Promise<MapTrail | null> {
  try {
    const res = await fetch(`${BASE}/api/trails/by-id/${encodeURIComponent(trailId)}`);
    if (!res.ok) return null;
    const data = await res.json();
    const t = data?.trail ?? data;
    if (!t || typeof t.name !== "string") return null;
    return { review_count: 0, ...t, trail_id: t.trail_id ?? trailId } as MapTrail;
  } catch {
    return null;
  }
}

export interface ElevationPoint {
  distance_mi: number;
  elev_ft: number;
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
}

/** Accepts trails (preferred) or plain name strings. Uses ids= when every trail has an id. */
export async function fetchGeometry(
  trails: (TrailRefLike | string)[]
): Promise<GeometryResponse> {
  const items: TrailRefLike[] = trails.map((t) =>
    typeof t === "string" ? { name: t } : t
  );
  const allIds = items.length > 0 && items.every((t) => !!t.trail_id);
  const query = allIds
    ? `ids=${encodeURIComponent(items.map((t) => t.trail_id).join(","))}`
    : `names=${encodeURIComponent(items.map((t) => t.name).join(","))}`;
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/geometry?${query}`);
  } catch {
    throw new ApiError("Geometry fetch failed: network error", 0);
  }
  if (!res.ok) throw new ApiError(`Geometry fetch failed: ${res.status}`, res.status);
  return res.json();
}

export interface TrailPhoto {
  title: string;
  url: string;
  thumb_url: string;
  description: string;
}

export interface PhotoResponse {
  trail_name: string;
  photos: TrailPhoto[];
}

export async function fetchPhotos(
  trail: TrailRefLike,
  location?: string
): Promise<PhotoResponse> {
  const params = new URLSearchParams(
    trail.trail_id ? { trail_id: trail.trail_id } : { name: trail.name }
  );
  if (location) params.set("location", location);
  const res = await fetch(`${BASE}/api/photos?${params}`);
  if (!res.ok) throw new Error(`Photos fetch failed: ${res.status}`);
  return res.json();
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
): Promise<WeatherResponse> {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
    location,
  });
  const res = await fetch(`${BASE}/api/weather?${params}`);
  if (!res.ok) throw new Error(`Weather fetch failed: ${res.status}`);
  return res.json();
}

export async function fetchTrailsByRegion(
  region: string,
  difficulty?: string,
  source?: string,
  limit: number = 50
): Promise<Trail[]> {
  const params = new URLSearchParams();
  params.set("limit", String(limit));
  if (difficulty) params.set("difficulty", difficulty);
  if (source) params.set("source", source);
  const res = await fetch(
    `${BASE}/api/trails/by-region/${encodeURIComponent(region)}?${params}`
  );
  if (!res.ok) throw new Error("Failed to fetch trails by region");
  return res.json();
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
): Promise<ConditionReport[]> {
  try {
    const res = await fetch(
      `${BASE}/api/conditions/${encodeURIComponent(trailRefStr)}`
    );
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function submitTrailCondition(
  trail: TrailRefLike,
  condition: string,
  note?: string
): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/api/conditions/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trail_name: trail.name,
        ...(trail.trail_id ? { trail_id: trail.trail_id } : {}),
        condition,
        note: note || "",
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface WildlifeObservation {
  name: string;
  scientific: string;
  observed_on: string;
  photo_url: string | null;
  iconic_taxon: string;
}

export async function fetchWildlifeNearTrail(
  lat: number,
  lng: number,
  radiusMiles: number = 2
): Promise<WildlifeObservation[]> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      radius: String(radiusMiles),
      quality_grade: "research",
      per_page: "12",
      order_by: "observed_on",
      order: "desc",
    });
    const res = await fetch(
      `https://api.inaturalist.org/v1/observations?${params}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return [];
    const data = await res.json();
    const seen = new Set<string>();
    const results: WildlifeObservation[] = [];
    for (const obs of data.results) {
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
  } catch {
    return [];
  }
}

// --- Reviews ---

export interface Review {
  id: string;
  trail_name: string;
  rating: number;
  title: string;
  body: string;
  hike_date: string;
  difficulty_felt: string;
  reported_at: string;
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
}

export async function fetchReviews(
  trailRefStr: string,
  limit: number = 10
): Promise<Review[]> {
  try {
    const params = new URLSearchParams({
      limit: String(limit),
      sort: "newest",
    });
    const res = await fetch(
      `${BASE}/api/reviews/${encodeURIComponent(trailRefStr)}?${params}`
    );
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function fetchReviewSummary(
  trailRefStr: string
): Promise<ReviewSummary | null> {
  try {
    const res = await fetch(
      `${BASE}/api/reviews/${encodeURIComponent(trailRefStr)}/summary`
    );
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export async function submitReview(review: {
  trail_name: string;
  trail_id?: string;
  rating: number;
  title?: string;
  body?: string;
  hike_date?: string;
  difficulty_felt?: string;
}): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/api/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(review),
    });
    return res.ok;
  } catch {
    return false;
  }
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
): Promise<SunTimesResponse> {
  try {
    const res = await fetch(`${BASE}/api/sun?lat=${lat}&lng=${lng}`);
    if (!res.ok) return { error: "Failed to fetch" };
    return res.json();
  } catch {
    return { error: "Network error" };
  }
}

export async function generateItinerary(
  days: number = 3,
  difficulty?: string,
  region?: string,
  interests?: string
): Promise<{ itinerary: string; days: number }> {
  try {
    const res = await fetch(`${BASE}/api/itineraries/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days, difficulty, region, interests }),
    });
    if (!res.ok) {
      const limited = await rateLimitDetail(res);
      return { itinerary: limited ?? "Failed to generate itinerary.", days };
    }
    return res.json();
  } catch {
    return { itinerary: "Network error generating itinerary.", days };
  }
}

export interface SurpriseTrailResponse {
  trail: TrailReference;
  tagline: string;
}

export async function fetchSurpriseTrail(
  difficulty?: string
): Promise<SurpriseTrailResponse | null> {
  try {
    const params = new URLSearchParams();
    if (difficulty) params.set("difficulty", difficulty);
    const q = params.toString();
    const res = await fetch(`${BASE}/api/trails/surprise${q ? `?${q}` : ""}`);
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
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
): Promise<NPSAlertsResponse> {
  try {
    const res = await fetch(`${BASE}/api/nps/alerts?park_code=${encodeURIComponent(parkCode)}`);
    if (!res.ok) return { alerts: [], park_code: parkCode, error: "Failed to fetch" };
    return res.json();
  } catch {
    return { alerts: [], park_code: parkCode, error: "Network error" };
  }
}

export async function fetchNarrative(
  trailName: string,
  weatherSummary: string = "",
  season: string = ""
): Promise<{ narrative: string }> {
  try {
    const res = await fetch(`${BASE}/api/trails/narrate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trail_name: trailName,
        weather_summary: weatherSummary,
        season: season,
      }),
    });
    if (!res.ok) return { narrative: (await rateLimitDetail(res)) ?? "" };
    return res.json();
  } catch {
    return { narrative: "" };
  }
}

export async function fetchNearbyTrails(
  lat: number,
  lng: number,
  radiusMiles: number = 5,
  exclude?: TrailRefLike,
  limit: number = 5
): Promise<Trail[]> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      radius_miles: String(radiusMiles),
      limit: String(limit),
    });
    if (exclude?.trail_id) params.set("exclude_trail_id", exclude.trail_id);
    else if (exclude?.name) params.set("exclude_name", exclude.name);
    const res = await fetch(`${BASE}/api/trails/nearby?${params}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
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
}

export async function fetchSimilarTrails(
  trailRefStr: string,
  limit = 5
): Promise<SimilarTrail[]> {
  try {
    const res = await fetch(
      `${BASE}/api/trails/similar/${encodeURIComponent(trailRefStr)}?limit=${limit}`
    );
    if (!res.ok) return [];
    const data = await res.json();
    return data.similar_trails || [];
  } catch {
    return [];
  }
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
): Promise<RecentCondition[]> {
  try {
    const res = await fetch(`${BASE}/api/conditions/recent?limit=${limit}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

/** Throws ApiError: status 404 when the trail has no mapped route. */
export async function fetchGpxData(trail: TrailRefLike): Promise<GpxDataResponse> {
  const params = new URLSearchParams(
    trail.trail_id ? { id: trail.trail_id } : { names: trail.name }
  );
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/geometry/gpx-data?${params}`);
  } catch {
    throw new ApiError("Route fetch failed: network error", 0);
  }
  if (!res.ok) throw new ApiError(`Route fetch failed: ${res.status}`, res.status);
  return res.json();
}
