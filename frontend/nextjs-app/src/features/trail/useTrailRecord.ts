"use client";

import { useEffect, useMemo } from "react";
import { fetchTrailById, trailRef, type MapTrail } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { useSessionApi } from "./sessionCache";

/**
 * A "full" record is one the detail needs no /by-id call for: it has a stable trail_id, a source
 * and a map position. Records from the Explore list, the map and /by-id qualify. Stubs built from
 * a chat answer, or from a Similar / Nearby card, do not (no position), so /by-id fills them in.
 */
export function isFullTrail(t: MapTrail): boolean {
  return !!t.trail_id && !!t.source && Number.isFinite(t.lat) && Number.isFinite(t.lng);
}

function mergeRecord(stub: MapTrail, full: MapTrail): MapTrail {
  const out: MapTrail = { ...stub };
  for (const [k, v] of Object.entries(full)) {
    if (v !== null && v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  }
  out.name = stub.name || full.name;
  return out;
}

/**
 * The trail to show. Full records are used as they are (no call); a stub is completed with one
 * /by-id call, cached for the session. When the position arrives the store is updated so the map
 * can place the pin.
 */
export function useTrailRecord(trail: MapTrail): { trail: MapTrail; loading: boolean } {
  const ref = trailRef(trail);
  const full = isFullTrail(trail);
  const byId = useSessionApi<MapTrail>(full || !trail.trail_id ? null : `byid:${ref}`, () => fetchTrailById(ref));

  const merged = useMemo(
    () => (byId.data && byId.state !== "error" ? mergeRecord(trail, byId.data) : trail),
    [trail, byId.data, byId.state],
  );

  const publish = merged !== trail && isFullTrail(merged);
  useEffect(() => {
    if (!publish) return;
    const s = useAppStore.getState();
    if (s.selectedTrail && trailRef(s.selectedTrail) === ref && !isFullTrail(s.selectedTrail)) {
      useAppStore.setState({ selectedTrail: merged });
    }
  }, [publish, merged, ref]);

  return { trail: merged, loading: byId.state === "loading" };
}
