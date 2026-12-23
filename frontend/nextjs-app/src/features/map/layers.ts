/** Map layer choices: one base map plus three overlays. Pure data, no Leaflet import. */

export type MapBase = "map" | "topo" | "satellite";

export interface MapLayers {
  base: MapBase;
  /** The trail pin and cluster layer. */
  trails: boolean;
  /** Waymarked Trails hiking routes. */
  routes: boolean;
  /** Estimated crowds (circles sized by review count). */
  crowds: boolean;
}

export const MAP_LAYERS_KEY = "trailblaze_map_layers";

export const DEFAULT_MAP_LAYERS: MapLayers = { base: "topo", trails: true, routes: false, crowds: false };

export const BASE_ORDER: MapBase[] = ["map", "topo", "satellite"];

export interface BaseLayerDef {
  label: string;
  url: string;
  maxZoom: number;
  maxNativeZoom: number;
  subdomains?: string;
}

/**
 * OpenTopoMap is "Topo": it draws current OpenStreetMap trails with contours and hill shading, the
 * same data family as our trail list. USGS Topo is not offered: its trail layer is older.
 */
export const BASE_LAYERS: Record<MapBase, BaseLayerDef> = {
  map: {
    label: "Map",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    maxZoom: 19,
    maxNativeZoom: 19,
  },
  topo: {
    label: "Topo",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    maxZoom: 19,
    maxNativeZoom: 17,
  },
  satellite: {
    label: "Satellite",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maxZoom: 19,
    maxNativeZoom: 19,
    subdomains: "",
  },
};

export const ROUTES_TILE_URL = "https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png";

export const OVERLAY_LABEL = { trails: "Trails", routes: "Routes", crowds: "Crowds" } as const;
export type MapOverlay = keyof typeof OVERLAY_LABEL;
export const OVERLAY_ORDER: MapOverlay[] = ["trails", "routes", "crowds"];

/** Stored selection, validated field by field; anything unexpected falls back to the default. */
export function readMapLayers(): MapLayers {
  try {
    const raw = localStorage.getItem(MAP_LAYERS_KEY);
    if (!raw) return DEFAULT_MAP_LAYERS;
    const v = JSON.parse(raw) as Partial<MapLayers> | null;
    if (!v || typeof v !== "object") return DEFAULT_MAP_LAYERS;
    const flag = (x: unknown, d: boolean) => (typeof x === "boolean" ? x : d);
    return {
      base: BASE_ORDER.includes(v.base as MapBase) ? (v.base as MapBase) : DEFAULT_MAP_LAYERS.base,
      trails: flag(v.trails, DEFAULT_MAP_LAYERS.trails),
      routes: flag(v.routes, DEFAULT_MAP_LAYERS.routes),
      crowds: flag(v.crowds, DEFAULT_MAP_LAYERS.crowds),
    };
  } catch {
    return DEFAULT_MAP_LAYERS;
  }
}

export function writeMapLayers(layers: MapLayers) {
  try {
    localStorage.setItem(MAP_LAYERS_KEY, JSON.stringify(layers));
  } catch {
    // Private mode or a full quota: the choice just does not persist.
  }
}
