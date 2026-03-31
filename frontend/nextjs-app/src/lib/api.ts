/**
 * API client for the TrailBlaze backend.
 * Uses Next.js rewrites to proxy /api/* to localhost:8000.
 */

export interface TrailReference {
  name: string;
  difficulty?: string;
  length_miles?: number;
  location?: string;
  nearby_city?: string;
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
}

export interface TrailListResponse {
  trails: Trail[];
  total: number;
  page: number;
  page_size: number;
}

const BASE = "";

export async function sendChat(
  query: string,
  sessionId?: string
): Promise<ChatResponse> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, session_id: sessionId }),
  });
  if (!res.ok) throw new Error(`Chat failed: ${res.status}`);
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

export interface MapTrail {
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

export interface ElevationPoint {
  distance_mi: number;
  elev_ft: number;
}

export interface TrailGeometry {
  name: string;
  feature_id?: number;
  coordinates: [number, number][]; // [lng, lat][]
  elevation_profile?: ElevationPoint[];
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

export async function fetchGeometry(
  trailNames: string[]
): Promise<GeometryResponse> {
  const names = trailNames.join(",");
  const res = await fetch(
    `${BASE}/api/geometry?names=${encodeURIComponent(names)}`
  );
  if (!res.ok) throw new Error(`Geometry fetch failed: ${res.status}`);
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
  name: string,
  location?: string
): Promise<PhotoResponse> {
  const params = new URLSearchParams({ name });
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
  id: string;
  trail_name: string;
  condition: string;
  note: string;
  reported_at: string;
}

export async function fetchTrailConditions(
  trailName: string
): Promise<ConditionReport[]> {
  try {
    const res = await fetch(
      `${BASE}/api/conditions/${encodeURIComponent(trailName)}`
    );
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}

export async function submitTrailCondition(
  trailName: string,
  condition: string,
  note?: string
): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/api/conditions/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trail_name: trailName,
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

export async function fetchNearbyTrails(
  lat: number,
  lng: number,
  radiusMiles: number = 5,
  excludeName?: string,
  limit: number = 5
): Promise<Trail[]> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lng: String(lng),
      radius_miles: String(radiusMiles),
      limit: String(limit),
    });
    if (excludeName) params.set("exclude_name", excludeName);
    const res = await fetch(`${BASE}/api/trails/nearby?${params}`);
    if (!res.ok) return [];
    return res.json();
  } catch {
    return [];
  }
}
