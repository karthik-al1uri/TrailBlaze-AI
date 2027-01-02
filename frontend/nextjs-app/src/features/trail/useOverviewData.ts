"use client";

import {
  fetchNarrative,
  fetchPhotos,
  fetchWeather,
  trailRef,
  type MapTrail,
  type NarrativeResponse,
  type PhotoResponse,
  type WeatherResponse,
} from "@/lib/api";
import { apiError, type ApiResult } from "@/lib/apiFetch";
import { isPlaceholderNarrative } from "./format";
import { sessionFetch, useSessionApi } from "./sessionCache";

const hasPosition = (t: MapTrail) => Number.isFinite(t.lat) && Number.isFinite(t.lng);

function loadWeather(t: MapTrail): Promise<ApiResult<WeatherResponse>> {
  return sessionFetch(`weather:${trailRef(t)}`, () =>
    fetchWeather(t.lat as number, t.lng as number, t.nearby_city || t.name),
  );
}

/** Opening call: weather now and the short forecast. Waits for a map position. */
export function useWeather(trail: MapTrail, enabled: boolean) {
  const ready = enabled && hasPosition(trail);
  return useSessionApi<WeatherResponse>(ready ? `weather:${trailRef(trail)}` : null, () => loadWeather(trail));
}

/** Photos are secondary and lazy: fetched only once the Photos section has scrolled into view. */
export function usePhotos(trail: MapTrail, enabled: boolean) {
  return useSessionApi<PhotoResponse>(enabled ? `photos:${trailRef(trail)}` : null, () =>
    fetchPhotos(trail, trail.nearby_city || ""),
  );
}

/**
 * Opening call: the trail summary. One call per trail per session: the session cache shares the
 * in-flight request, so strict-mode double effects, re-renders and tab switches never repeat it.
 * The server builds the summary from its own facts (and live weather) and caches it per trail for all
 * users, so the client sends only the trail id. Placeholder text counts as unavailable, never as a summary.
 */
export function useNarrative(trail: MapTrail, enabled: boolean) {
  const ref = trailRef(trail);
  return useSessionApi<NarrativeResponse>(enabled ? `narrate:${ref}` : null, async () => {
    const res = await fetchNarrative(trail.name, "", "", trail.trail_id);
    if (res.status === "error") return res;
    const text = (res.data?.narrative ?? "").trim();
    if (!text || isPlaceholderNarrative(text)) return apiError("unavailable", "");
    return res;
  });
}
