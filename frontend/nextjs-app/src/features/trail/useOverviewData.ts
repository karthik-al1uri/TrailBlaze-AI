"use client";

import {
  fetchNarrative,
  fetchPhotos,
  fetchWeather,
  trailRef,
  type MapTrail,
  type PhotoResponse,
  type WeatherResponse,
} from "@/lib/api";
import { apiError, type ApiResult } from "@/lib/apiFetch";
import { isPlaceholderNarrative } from "./format";
import { sessionFetch, useSessionApi } from "./sessionCache";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** Narrate waits this long for the weather result so the summary can mention it; then it goes without. */
const WEATHER_WAIT_MS = 2000;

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
 * Opening call: the AI summary. One call per trail per session: the session cache shares the
 * in-flight request, so strict-mode double effects, re-renders and tab switches never repeat it.
 * Placeholder text from the server counts as unavailable, never as a summary.
 */
export function useNarrative(trail: MapTrail, enabled: boolean) {
  const ref = trailRef(trail);
  return useSessionApi<{ narrative: string }>(enabled ? `narrate:${ref}` : null, async () => {
    let summary = "";
    if (hasPosition(trail)) {
      const w = await Promise.race([
        loadWeather(trail),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), WEATHER_WAIT_MS)),
      ]);
      const cur = w && w.status !== "error" ? w.data?.current : undefined;
      if (cur) summary = `${Math.round(cur.temp_f)}°F, ${cur.weather_desc}, wind ${Math.round(cur.wind_mph)}mph`;
    }
    const res = await fetchNarrative(trail.name, summary, MONTHS[new Date().getMonth()], trail.trail_id);
    if (res.status === "error") return res;
    const text = (res.data?.narrative ?? "").trim();
    if (!text || isPlaceholderNarrative(text)) return apiError("unavailable", "");
    return res;
  });
}
