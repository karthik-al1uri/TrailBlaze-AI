"use client";

import { useEffect, useState } from "react";
import { fetchFeaturedCards, fetchFeaturedTrails } from "@/lib/api";
import { useApi } from "@/lib/apiFetch";
import { useAppStore } from "@/store/app";

/** The full list starts at the latest this long after mount, even if the small cards answer is slow. */
const LIST_AFTER_MS = 1500;

/**
 * Mount once in the shell. First loads the few trails of the home's Featured row (a few KB), then
 * loads every trail once (all difficulties, including Unrated) and mirrors it into the store.
 * Filtering is client-side, so the list and the map share one pipeline.
 */
export function useTrailsLoader(): void {
  const cards = useApi("featured-cards", () => fetchFeaturedCards(12));
  const [listGo, setListGo] = useState(false);
  const cardsDone = cards.state !== "idle" && cards.state !== "loading";

  useEffect(() => {
    if (cards.data?.trails?.length) useAppStore.getState().setFeaturedCards(cards.data.trails);
  }, [cards.data]);

  useEffect(() => {
    if (cardsDone) {
      setListGo(true);
      return;
    }
    const t = setTimeout(() => setListGo(true), LIST_AFTER_MS);
    return () => clearTimeout(t);
  }, [cardsDone]);

  const featured = useApi(listGo ? "featured" : null, () => fetchFeaturedTrails(10000));
  const { state, data, error, retry } = featured;

  useEffect(() => {
    const { setTrails, setTrailsLoad } = useAppStore.getState();
    if (data) setTrails(data.trails);
    if (state === "error") setTrailsLoad({ state: "error", message: error?.message, kind: error?.kind }, retry);
    else if (state === "loading" || state === "idle") setTrailsLoad({ state: "loading" }, retry);
    else setTrailsLoad({ state }, retry);
  }, [state, data, error, retry]);
}
