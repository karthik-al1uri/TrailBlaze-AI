import { fetchGeometry, geometryPaths, trailRef, type GeometryResponse, type TrailRefLike } from "@/lib/api";
import type { ApiResult } from "@/lib/apiFetch";
import { sessionFetch, useSessionApi } from "./sessionCache";

const key = (t: TrailRefLike) => `geometry:${trailRef(t)}`;

/** A 404 means "this trail has no mapped route": an empty result, cached, so it is asked (and logged by the browser) once. */
async function fetchGeometryOnce(trail: TrailRefLike): Promise<ApiResult<GeometryResponse>> {
  const r = await fetchGeometry([trail]);
  return r.status === "error" && r.kind === "not_found" ? { status: "empty", data: { trails: [], trailheads: [] } } : r;
}

/**
 * The selected trail's route geometry, one call per trail per session. The map (to draw the route)
 * and the Overview thumbnail (to draw its picture) both ask for it here, so they share one request.
 */
export function loadGeometry(trail: TrailRefLike): Promise<ApiResult<GeometryResponse>> {
  return sessionFetch(key(trail), () => fetchGeometryOnce(trail));
}

export function useGeometry(trail: TrailRefLike) {
  return useSessionApi<GeometryResponse>(key(trail), () => fetchGeometryOnce(trail));
}

/** Non-empty [lng, lat][] paths of the first geometry in a response (all segments). */
export function pathsOf(res: GeometryResponse | undefined): [number, number][][] {
  const g = res?.trails?.[0];
  return g ? geometryPaths(g) : [];
}
