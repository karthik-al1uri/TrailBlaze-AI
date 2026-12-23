"use client";

import { useEffect } from "react";
import { fetchFeaturedTrails } from "@/lib/api";
import { useApi } from "@/lib/apiFetch";
import { useAppStore } from "@/store/app";

/**
 * Mount once in the shell. Loads /featured for the current difficulty filter
 * and mirrors the result into the store so the map and the panel share it.
 */
export function useTrailsLoader(): void {
  const difficulty = useAppStore((s) => s.difficulty);
  const featured = useApi(`featured:${difficulty ?? ""}`, () => fetchFeaturedTrails(10000, difficulty));
  const { state, data, error, retry } = featured;

  useEffect(() => {
    const { setTrails, setTrailsLoad } = useAppStore.getState();
    if (data) setTrails(data.trails);
    if (state === "error") setTrailsLoad({ state: "error", message: error?.message }, retry);
    else if (state === "loading" || state === "idle") setTrailsLoad({ state: "loading" }, retry);
    else setTrailsLoad({ state }, retry);
  }, [state, data, error, retry]);
}
