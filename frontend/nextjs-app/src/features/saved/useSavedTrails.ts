"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchTrailById, looksLikeTrailId, type MapTrail } from "@/lib/api";
import { useAppStore } from "@/store/app";

/** Full records fetched for saved ids that are not in the loaded list. Survives tab switches. */
const fetched = new Map<string, MapTrail>();
/** Ids being fetched right now. */
const inflight = new Set<string>();
/** Ids whose fetch failed (backend down or trail gone). Cleared by retry(). */
const failed = new Set<string>();
/** Ids the backend answered "not found" for: the trail no longer exists. */
const gone = new Set<string>();

export interface SavedTrails {
  /** Saved trails that resolved to a record (or legacy name entries). */
  trails: MapTrail[];
  /** Saved ids with no record (backend unreachable, or the trail is gone). Never shown as trail rows. */
  unresolved: string[];
  /** Saved ids the backend says no longer exist. */
  removed: string[];
  /** True while some saved id is still being fetched. */
  pending: boolean;
  retry: () => void;
}

/** Turn the saved refs (trail_ids or legacy names) into trails, fetching any the list doesn't have. */
export function useSavedTrails(): SavedTrails {
  const favorites = useAppStore((s) => s.favorites);
  const trails = useAppStore((s) => s.trails);
  const loadState = useAppStore((s) => s.trailsLoad.state);
  const [tick, bump] = useState(0);

  const byId = useMemo(() => {
    const m = new Map<string, MapTrail>();
    trails.forEach((t) => {
      if (t.trail_id) m.set(t.trail_id, t);
      m.set(`name:${t.name.toLowerCase()}`, t);
    });
    return m;
  }, [trails]);

  const missing = favorites.filter(
    (f) => looksLikeTrailId(f) && !byId.has(f) && !fetched.has(f) && !inflight.has(f) && !failed.has(f) && !gone.has(f),
  );
  useEffect(() => {
    if (loadState === "loading" || missing.length === 0) return;
    missing.forEach((id) => {
      inflight.add(id);
      fetchTrailById(id).then((res) => {
        inflight.delete(id);
        if (res.status !== "error") fetched.set(id, res.data);
        else if (res.kind === "not_found") gone.add(id);
        else failed.add(id);
        bump((n) => n + 1);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missing.join("|"), loadState]);

  const resolved = useMemo(() => {
    const out: MapTrail[] = [];
    const unresolved: string[] = [];
    const removed: string[] = [];
    let pending = false;
    for (const f of favorites) {
      const hit = byId.get(f) ?? byId.get(`name:${f.toLowerCase()}`) ?? fetched.get(f);
      if (hit) out.push(hit);
      else if (!looksLikeTrailId(f)) out.push({ name: f, review_count: 0 }); // legacy name entry: the name is real
      else if (gone.has(f)) removed.push(f);
      else if (failed.has(f)) unresolved.push(f);
      else pending = true;
    }
    return { trails: out, unresolved, removed, pending };
    // fetched, inflight and failed are module caches; tick re-runs this after they change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favorites, byId, tick]);

  const retry = () => {
    favorites.forEach((f) => failed.delete(f));
    bump((n) => n + 1);
  };

  return { ...resolved, retry };
}
