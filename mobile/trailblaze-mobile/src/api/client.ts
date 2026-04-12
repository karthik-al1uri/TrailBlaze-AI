/**
 * API client for the TrailBlaze FastAPI backend.
 * Uses EXPO_PUBLIC_API_URL from .env
 */

const BASE = process.env.EXPO_PUBLIC_API_URL || "http://localhost:8000";

// --- Types ---

export interface MapTrail {
  name: string;
  difficulty?: string;
  length_miles?: number;
  elevation_gain_ft?: number;
  nearby_city?: string;
  lat?: number;
  lng?: number;
  surface?: string;
  trailblaze_score?: number;
}

export interface FeaturedTrailsResponse {
  trails: MapTrail[];
  total: number;
}

export interface TrailReference {
  name: string;
  difficulty?: string;
  length_miles?: number;
  elevation_gain_ft?: number;
}

export interface ChatResponse {
  response: string;
  trails: TrailReference[];
  weather_context?: string;
  intent?: string;
  session_id?: string;
}

// --- API Functions ---

export async function fetchFeaturedTrails(
  limit: number = 100,
  difficulty?: string
): Promise<FeaturedTrailsResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (difficulty) params.set("difficulty", difficulty);
  const res = await fetch(`${BASE}/api/trails/featured?${params}`);
  if (!res.ok) throw new Error(`Featured trails failed: ${res.status}`);
  return res.json();
}

export async function sendChat(
  query: string,
  sessionId?: string
): Promise<ChatResponse> {
  const body: Record<string, string> = { query };
  if (sessionId) body.session_id = sessionId;
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Chat failed: ${res.status}`);
  return res.json();
}

export async function fetchTrailDetail(trailName: string) {
  const params = new URLSearchParams({ name: trailName });
  const res = await fetch(`${BASE}/api/trails/search?${params}`);
  if (!res.ok) throw new Error(`Trail detail failed: ${res.status}`);
  return res.json();
}

export async function fetchWeather(lat: number, lng: number) {
  const params = new URLSearchParams({
    lat: String(lat),
    lng: String(lng),
  });
  const res = await fetch(`${BASE}/api/weather?${params}`);
  if (!res.ok) return null;
  return res.json();
}
