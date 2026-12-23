"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchTrailById, looksLikeTrailId, type MapTrail } from "@/lib/api";
import { useAppStore } from "@/store/app";

/** Full records fetched for saved ids that are not in the loaded list. Survives tab switches. */
const fetched = new Map<string, MapTrail>();

/** Turn the saved refs (trail_ids or legacy names) into trails, fetching any the list doesn't have. */
export function useSavedTrails(): MapTrail[] {
  const favorites = useAppStore((s) => s.favorites);
  const trails = useAppStore((s) => s.trails);
  const loadState = useAppStore((s) => s.trailsLoad.state);
  const [, bump] = useState(0);

  const byId = useMemo(() => {
    const m = new Map<string, MapTrail>();
    trails.forEach((t) => {
      if (t.trail_id) m.set(t.trail_id, t);
      m.set(`name:${t.name.toLowerCase()}`, t);
    });
    return m;
  }, [trails]);

  const missing = favorites.filter((f) => looksLikeTrailId(f) && !byId.has(f) && !fetched.has(f));
  useEffect(() => {
    if (loadState === "loading" || missing.length === 0) return;
    let current = true;
    missing.forEach((id) => {
      // Placeholder stops repeat fetches while one is in flight or has failed.
      fetched.set(id, { trail_id: id, name: id, review_count: 0 });
      fetchTrailById(id).then((res) => {
        if (res.status !== "error") fetched.set(id, res.data);
        if (current) bump((n) => n + 1);
      });
    });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing.join("|"), loadState]);

  return useMemo(
    () =>
      favorites.map(
        (f) =>
          byId.get(f) ?? byId.get(`name:${f.toLowerCase()}`) ?? fetched.get(f) ?? { trail_id: looksLikeTrailId(f) ? f : undefined, name: f, review_count: 0 },
      ),
    // fetched is a module cache; bump() re-renders after it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [favorites, byId, missing.length],
  );
}
