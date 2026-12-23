"use client";

import { useCallback, useEffect, useRef } from "react";
import { fetchTrailById, looksLikeTrailId, trailRef } from "@/lib/api";
import { dataOr } from "@/lib/apiFetch";
import { FAVORITES_KEY, useAppStore } from "@/store/app";

/** Mount once in the shell: loads favorites, rewrites reassigned ids, migrates legacy names. */
export function useFavoritesSync(): void {
  const loaded = useAppStore((s) => s.favoritesLoaded);
  const trails = useAppStore((s) => s.trails);

  useEffect(() => {
    useAppStore.getState().loadFavorites();
    useAppStore.getState().loadFitness();
  }, []);

  // Once per load: re-point saved favorites whose trail_id was reassigned (Stage 2.6).
  const checkedAliases = useRef(false);
  useEffect(() => {
    if (!loaded || checkedAliases.current) return;
    checkedAliases.current = true;
    useAppStore
      .getState()
      .favorites.filter(looksLikeTrailId)
      .forEach((id) => {
        fetchTrailById(id).then((res) => {
          const t = dataOr(res, null);
          if (t?.resolved_from && t.trail_id && t.trail_id !== id) {
            useAppStore.getState().renameFavorite(id, t.trail_id);
          }
        });
      });
  }, [loaded]);

  // Migrate legacy name-based favorites to trail_ids once trails are loaded.
  // Names with no match stay as names so nothing is lost.
  useEffect(() => {
    if (!loaded || trails.length === 0) return;
    const { favorites, setFavorites } = useAppStore.getState();
    if (!favorites.some((f) => !looksLikeTrailId(f))) return;
    const byName: Record<string, string> = Object.create(null);
    trails.forEach((t) => {
      if (t.trail_id) byName[t.name.toLowerCase()] = t.trail_id;
    });
    let changed = false;
    const next: string[] = [];
    favorites.forEach((f) => {
      const id = looksLikeTrailId(f) ? undefined : byName[f.toLowerCase()];
      const out = id ?? f;
      if (id) changed = true;
      if (!next.includes(out)) next.push(out);
      else changed = true;
    });
    if (changed) {
      try {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      } catch {}
      setFavorites(next);
    }
  }, [loaded, trails]);
}

/** Favorites list plus helpers. Favorites hold trail_ids, plus legacy names not yet migrated. */
export function useFavorites() {
  const favorites = useAppStore((s) => s.favorites);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const isFavorite = useCallback(
    (t: { trail_id?: string; name: string }) => favorites.includes(trailRef(t)) || favorites.includes(t.name),
    [favorites],
  );
  const toggle = useCallback((t: { trail_id?: string; name: string }) => toggleFavorite(trailRef(t), t.name), [toggleFavorite]);
  return { favorites, isFavorite, toggle };
}
