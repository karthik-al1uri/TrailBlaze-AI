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

// --- Mini-map view: Web Mercator tiles plus an SVG overlay in the same pixel space ---

export const TILE = 256;
/** Size of the mini-map in view pixels; it scales to the container, the 2:1 shape is fixed. */
export const VIEW_W = 384;
export const VIEW_H = 192;
const VIEW_PAD = 22;
const MIN_ZOOM = 6;
const MAX_ZOOM = 16;

/** World pixel of a point at a zoom level (256 px tiles). */
export function worldPx(lng: number, lat: number, z: number): [number, number] {
  const scale = TILE * 2 ** z;
  const x = ((lng + 180) / 360) * scale;
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale;
  return [x, y];
}

export interface MiniMapView {
  z: number;
  originX: number;
  originY: number;
  /** Lng/lat to view pixels (0..VIEW_W, 0..VIEW_H). */
  project: (lng: number, lat: number) => [number, number];
  tiles: { x: number; y: number; z: number; left: number; top: number }[];
}

/** The largest zoom at which every point fits with padding, centred on the route. Null with no points. */
export function fitView(points: [number, number][]): MiniMapView | null {
  if (points.length === 0) return null;
  let minLng = Infinity, maxLng = -Infinity, minLat = Infinity, maxLat = -Infinity;
  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  let z = MIN_ZOOM;
  for (let c = MAX_ZOOM; c >= MIN_ZOOM; c--) {
    const [x0, y1] = worldPx(minLng, minLat, c);
    const [x1, y0] = worldPx(maxLng, maxLat, c);
    if (x1 - x0 <= VIEW_W - 2 * VIEW_PAD && y1 - y0 <= VIEW_H - 2 * VIEW_PAD) {
      z = c;
      break;
    }
  }
  const [cx, cy] = worldPx((minLng + maxLng) / 2, (minLat + maxLat) / 2, z);
  const originX = cx - VIEW_W / 2;
  const originY = cy - VIEW_H / 2;
  const n = 2 ** z;
  const tiles: MiniMapView["tiles"] = [];
  for (let ty = Math.floor(originY / TILE); ty <= Math.floor((originY + VIEW_H) / TILE); ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(originX / TILE); tx <= Math.floor((originX + VIEW_W) / TILE); tx++) {
      tiles.push({ x: ((tx % n) + n) % n, y: ty, z, left: tx * TILE - originX, top: ty * TILE - originY });
    }
  }
  return {
    z,
    originX,
    originY,
    tiles,
    project: (lng, lat) => {
      const [x, y] = worldPx(lng, lat, z);
      return [x - originX, y - originY];
    },
  };
}
