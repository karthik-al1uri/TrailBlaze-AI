"use client";

import { useEffect } from "react";
import { fetchFeaturedTrails } from "@/lib/api";
import { useApi } from "@/lib/apiFetch";
import { useAppStore } from "@/store/app";

/**
 * Mount once in the shell. Loads every trail once (all difficulties, including
 * Unrated) and mirrors it into the store. Filtering is client-side, so the list
 * and the map share one pipeline.
 */
export function useTrailsLoader(): void {
  const featured = useApi("featured", () => fetchFeaturedTrails(10000));
  const { state, data, error, retry } = featured;

  useEffect(() => {
    const { setTrails, setTrailsLoad } = useAppStore.getState();
    if (data) setTrails(data.trails);
    if (state === "error") setTrailsLoad({ state: "error", message: error?.message, kind: error?.kind }, retry);
    else if (state === "loading" || state === "idle") setTrailsLoad({ state: "loading" }, retry);
    else setTrailsLoad({ state }, retry);
  }, [state, data, error, retry]);
}
