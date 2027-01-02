"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import { List, Loader2 } from "lucide-react";
import {
  fetchGeometry,
  geometryPaths,
  trailRef,
  type TrailReference,
  type MapTrail,
} from "@/lib/api";
import { COPY } from "@/lib/copy";
import { difficultyKey } from "@/features/explore/filters";
import type { Bounds } from "@/lib/search/geo";
import { loadGeometry } from "@/features/trail/geometry";
import { BASE_LAYERS, BASE_ORDER, ROUTES_TILE_URL, type MapBase, type MapLayers } from "@/features/map/layers";
import DifficultyLegend from "@/features/map/DifficultyLegend";
import MapAttribution from "@/features/map/MapAttribution";
import { PinLayer } from "@/features/map/pinLayer";
import MapControls from "@/features/map/MapControls";
import { useIsDesktop } from "@/features/shell/useMediaQuery";

const CO_CENTER: [number, number] = [39.55, -105.78];
const CO_ZOOM = 7;

/** CSS variable for a difficulty (design tokens: Easy = success, Moderate = warning, Hard = danger, Unrated = muted). */
function difficultyVar(d?: string): string {
  switch (difficultyKey(d)) {
    case "easy": return "--color-success";
    case "moderate": return "--color-warning";
    case "hard": return "--color-danger";
    default: return "--color-muted";
  }
}

/** Current value of a token, for Leaflet options that cannot take var(). Falls back to the light value. */
function token(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Class for a route stroke/dot: CSS colors it from the difficulty token, so it follows a theme change. */
function routeClass(part: string, d?: string): string {
  return `route-${part} route-${difficultyKey(d)}`;
}

function getDiffColor(d?: string) {
  return token(difficultyVar(d), "#4f5852"); // light value of the token, used only before styles load
}

function esc(value: string | undefined | null): string {
  return (value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function makeSelectedIcon(diff: string) {
  // The selected trail: a larger accent pin that grows into place. The others step back (CSS: .pins-dim).
  return L.divIcon({
    className: `pin pin-selected d-${diff}`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    html: `<span class="pin-body"><span class="pin-pointer"><span class="dshape"></span></span></span>`,
  });
}

/** Where the bottom-right column sits on a phone: just above the sheet, whatever height the sheet has. */
const ABOVE_SHEET: Record<string, string> = {
  peek: "calc(var(--sheet-bottom, 0px) + 136px)",
  half: "calc(var(--sheet-bottom, 0px) + 50dvh)",
};

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Fly (about 700 ms, eased) so that `bounds` fills the part of the map the panel leaves free; no animation under reduced motion. */
function flyToFit(m: L.Map, bounds: L.LatLngBounds, tl: [number, number], br: [number, number], maxZoom: number, duration = 0.7, snap = 1) {
  // Leaflet rounds a zoom to options.zoomSnap, in getBoundsZoom and again in flyTo/setView: a finer
  // snap for this one move lets a route fill a small free area instead of stopping up to a zoom level short.
  const keep = m.options.zoomSnap;
  m.options.zoomSnap = snap;
  try {
    flyToFitSnapped(m, bounds, tl, br, maxZoom, duration);
  } finally {
    m.options.zoomSnap = keep;
  }
}

function flyToFitSnapped(m: L.Map, bounds: L.LatLngBounds, tl: [number, number], br: [number, number], maxZoom: number, duration: number) {
  const zoom = fitZoom(m, bounds, tl, br, maxZoom);
  const sw = m.project(bounds.getSouthWest(), zoom);
  const ne = m.project(bounds.getNorthEast(), zoom);
  const offset = L.point((br[0] - tl[0]) / 2, (br[1] - tl[1]) / 2);
  const center = m.unproject(sw.add(ne).divideBy(2).add(offset), zoom);
  if (reducedMotion()) m.setView(center, zoom, { animate: false });
  else m.flyTo(center, zoom, { duration, easeLinearity: 0.25 });
}

/** The zoom at which `bounds` fills the free part of the map (padding tl and br), at most `maxZoom`. */
function fitZoom(m: L.Map, bounds: L.LatLngBounds, tl: [number, number], br: [number, number], maxZoom: number) {
  return Math.min(maxZoom, Math.max(m.getMinZoom(), m.getBoundsZoom(bounds, false, L.point(tl[0] + br[0], tl[1] + br[1]))));
}

/** A route that is smaller than this (px, longer side) on screen is not readable. */
const MIN_ROUTE_PX = 120;

/**
 * Group the pieces of a route whose bounds are within about 400 m of each other: a trail drawn as
 * many short segments is one cluster, while two stretches kilometres apart are two.
 */
function clusterPaths(paths: [number, number][][]): L.LatLngBounds[] {
  const gap = 0.004; // degrees, about 400 m
  const grow = (b: L.LatLngBounds) =>
    L.latLngBounds([b.getSouth() - gap, b.getWest() - gap], [b.getNorth() + gap, b.getEast() + gap]);
  const out = paths.map((p) => L.latLngBounds(p));
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < out.length && !merged; i++) {
      for (let j = i + 1; j < out.length && !merged; j++) {
        if (grow(out[i]).intersects(out[j])) {
          out[i] = L.latLngBounds(out[i].getSouthWest(), out[i].getNorthEast()).extend(out[j]);
          out.splice(j, 1);
          merged = true;
        }
      }
    }
  }
  return out;
}

/** Bigger of the two sides of `bounds` on screen at `zoom`. */
function screenExtent(m: L.Map, bounds: L.LatLngBounds, zoom: number) {
  const d = m.project(bounds.getNorthEast(), zoom).subtract(m.project(bounds.getSouthWest(), zoom));
  return Math.max(Math.abs(d.x), Math.abs(d.y));
}

/**
 * Fit bounds so the route is not hidden by the app panel: on desktop the 400px panel covers the
 * left edge, on mobile the bottom sheet covers the bottom. Measured from the panel itself.
 */
/** Pixels of the map covered by the app panel (left, desktop) or the bottom sheet (bottom, mobile). */
function panelInsets(m: L.Map): { left: number; bottom: number } {
  const panel = document.querySelector('[data-testid="app-panel"]');
  const mapEl = m.getContainer().getBoundingClientRect();
  let left = 0;
  let bottom = 0;
  if (panel) {
    const r = panel.getBoundingClientRect();
    if (window.innerWidth >= 768) left = Math.max(0, r.right - mapEl.left);
    else {
      // Use the sheet's TARGET height for its current snap, not its measured one: right after a trail
      // opens the sheet is still animating toward "half", and a fit against the in-between height
      // would draw the route under the finished sheet.
      const snap = panel.getAttribute("data-snap");
      const gap = Math.max(0, window.innerHeight - r.bottom); // the bottom nav under the sheet
      const target =
        snap === "peek" ? 136 : snap === "half" ? window.innerHeight / 2 : snap === "full" ? window.innerHeight - 48 - gap : r.height;
      bottom = Math.max(0, mapEl.bottom - (window.innerHeight - gap - target));
    }
  }
  // The pin card sits over the bottom of the map (on a phone just above the sheet): keep clear of it too.
  // Layout offsets, not the bounding box: the card scales and slides in, which would skew a measured top.
  const card = document.querySelector<HTMLElement>('[data-testid="pin-card"]');
  if (card) {
    const parent = card.offsetParent?.getBoundingClientRect();
    if (parent) bottom = Math.max(bottom, mapEl.bottom - (parent.top + card.offsetTop) + 16);
  }
  return { left, bottom };
}

/**
 * Leaflet pans a focused marker into the whole map, which can be under the panel, the sheet or the
 * controls, and the browser also scrolls the clipped container to reveal it. Both are undone here:
 * the container never scrolls, and the focused marker is panned (no animation, so the path is
 * predictable) into the part of the map that is actually visible.
 */
function keepFocusVisible(m: L.Map, icon: HTMLElement) {
  const c = m.getContainer();
  c.scrollLeft = 0;
  c.scrollTop = 0;
  const { left, bottom } = panelInsets(m);
  const mapEl = c.getBoundingClientRect();
  const r = icon.getBoundingClientRect();
  const pad = 8;
  const minX = mapEl.left + left + pad;
  const maxX = mapEl.right - 64; // zoom and layer controls on the right
  const minY = mapEl.top + (window.innerWidth < 768 ? 80 : 64); // credit strip, layer bar / Layers button on top
  const maxY = mapEl.bottom - bottom - 64; // count pill and attribution
  let dx = 0;
  let dy = 0;
  if (r.left < minX) dx = r.left - minX;
  else if (r.right > maxX) dx = r.right - maxX;
  if (r.top < minY) dy = r.top - minY;
  else if (r.bottom > maxY) dy = r.bottom - maxY;
  if (dx || dy) m.panBy([dx, dy], { animate: false });
}

// Leaflet's own focus pan ignores the panel and the controls; keepFocusVisible replaces it.
(L.Marker.prototype as unknown as { _panOnFocus: () => void })._panOnFocus = () => {};

function fitClearOfPanel(m: L.Map, bounds: L.LatLngBounds, pieces: L.LatLngBounds[] = []) {
  const { left, bottom } = panelInsets(m);
  // On a phone the credit strip and the layers button sit across the top of the map: leave room for them.
  const phone = window.innerWidth < 768;
  const top = phone ? 80 : 48; // the credit strip and the Layers button (moved down under it) fill the top 80px; the route is centred in what is left, so it still clears the button
  const tl: [number, number] = [left + 32, top];
  // The card clearance in panelInsets already has a 16 px margin; on a phone every pixel counts (the credit strip took 32 px at the top).
  const br: [number, number] = [32, bottom + (phone ? 4 : 32)];
  // A trail made of pieces far apart (the Mesa Trail has two) fits only at a low zoom, where every
  // piece is a speck. When even the biggest piece would be under half of MIN_ROUTE_PX on screen, frame
  // that piece instead of the whole trail.
  let target = bounds;
  if (pieces.length > 1) {
    const zoom = Math.floor(fitZoom(m, bounds, tl, br, 15));
    const main = pieces.reduce((a, c) => (screenExtent(m, c, zoom) > screenExtent(m, a, zoom) ? c : a));
    if (screenExtent(m, main, zoom) < MIN_ROUTE_PX / 2) target = main;
  }
  flyToFit(m, target, tl, br, 15, 0.7, phone ? 0.25 : 1);
}

interface TrailMapProps {
  /** The filtered list: exactly the trails drawn as points. */
  trails?: MapTrail[];
  loadingTrails?: boolean;
  /** The trail list failed to load: say so instead of "0 trails on map". */
  trailsError?: "offline" | "failed" | null;
  selectedTrail?: MapTrail | null;
  highlightedTrails?: TrailReference[];
  onTrailClick?: (trail: MapTrail) => void;
  /** A cluster was clicked at the map's max zoom (it cannot split further). */
  onAreaSelect?: (trails: MapTrail[]) => void;
  /** Fit the map to these bounds (a new nonce means "again", even for the same box). */
  fly?: { bounds: Bounds; nonce: number } | null;
  /** The trail whose pin card is open: its route is drawn and its pin is marked. */
  pinTrail?: MapTrail | null;
  /** trailRef of the row or pin under the pointer. */
  hoveredRef?: string | null;
  onHover?: (ref: string | null) => void;
  /** The map stopped moving. `byUser` is true for a drag, wheel, pinch, key or zoom button. */
  onViewChange?: (bounds: Bounds, byUser: boolean) => void;
  /** Show the "Search this area" button. */
  showSearchArea?: boolean;
  onSearchArea?: () => void;
  /** Phone, map view: a "List" button over the map that brings the results list back. */
  onShowList?: () => void;
  /** The mobile sheet height (a change refits the last fly, since the free map area changed). */
  sheetSnap?: string;
  /** A short note over the map (for example "Search to see trails on the map"). Never a count. */
  countText?: string;
  /** Changes when the user asks to see the whole route ("Show on map"). */
  routeFitNonce?: number;
  isochronePolygon?: { type: string; coordinates: number[][][] } | null;
  /** The polygon is a distance circle, not a real drive-time area. */
  approximateArea?: boolean;
  /** Which base map and overlays are on (the switches live in the layer bar, in the store). */
  layers: MapLayers;
}

export default function TrailMap({
  trails = [],
  loadingTrails = false,
  trailsError = null,
  selectedTrail = null,
  highlightedTrails = [],
  onTrailClick,
  onAreaSelect,
  fly = null,
  pinTrail = null,
  hoveredRef = null,
  onHover,
  onViewChange,
  showSearchArea = false,
  onSearchArea,
  onShowList,
  sheetSnap,
  countText,
  routeFitNonce = 0,
  isochronePolygon = null,
  approximateArea = false,
  layers,
}: TrailMapProps) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pinsRef = useRef<PinLayer | null>(null);
  const routeLayersRef = useRef<L.Layer[]>([]);
  const selectedPinRef = useRef<L.Marker | null>(null);
  const heatRef = useRef<L.LayerGroup | null>(null);
  const handlersRef = useRef({ onTrailClick, onAreaSelect, onHover, onViewChange });
  const lastFlyRef = useRef<Bounds | null>(null);
  /** Time of the last move the user started (drag, wheel, pinch, key, zoom button). */
  const userMoveAtRef = useRef(0);
  const tileRefs = useRef<Partial<Record<MapBase, L.TileLayer>>>({});
  const routesRef = useRef<L.TileLayer | null>(null);
  const layersRef = useRef(layers);
  useEffect(() => {
    layersRef.current = layers;
  });
  const isDesktop = useIsDesktop();
  /** True when any trail in view has real reviews, so the Crowds layer has something to draw. */
  const hasCrowdData = trails.some((t) => t.lat && t.lng && (t.review_count ?? 0) > 0);
  /** The element inside Leaflet's top-right corner that the layer bar renders into. */
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  const isoLayerRef = useRef<L.GeoJSON | null>(null);
  useEffect(() => {
    handlersRef.current = { onTrailClick, onAreaSelect, onHover, onViewChange };
  });
  /** Bounds of the route currently drawn (all segments), for refits. */
  const routeBoundsRef = useRef<L.LatLngBounds | null>(null);
  /** Bounds of each separate piece of the route (to frame the main piece when the pieces are far apart). */
  const routePiecesRef = useRef<L.LatLngBounds[]>([]);
  /** The user dragged, zoomed or tapped the map since the route was drawn: no automatic refit then. */
  const userMovedRef = useRef(false);
  const refitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinKeyRef = useRef<string | null>(null);
  /** The trail whose route is drawn: the open detail, else the one with a pin card. */
  const activeTrail = selectedTrail ?? pinTrail;
  const selectedRef = useRef<MapTrail | null>(activeTrail);
  useEffect(() => {
    selectedRef.current = activeTrail;
  });
  const selectedKey = activeTrail ? trailRef(activeTrail) : null;
  const selectedLat = activeTrail?.lat;
  const selectedLng = activeTrail?.lng;
  const [loading, setLoading] = useState(false);
  const [routeNotice, setRouteNotice] = useState<string | null>(null);

  // Initialize map
  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return;
    const m = L.map(mapContainer.current, {
      center: CO_CENTER,
      zoom: CO_ZOOM,
      zoomControl: false, // added below, after the layer bar
      attributionControl: false, // credits are our own readable strip (MapAttribution)
      scrollWheelZoom: true,
      zoomAnimation: !reducedMotion(),
      markerZoomAnimation: !reducedMotion(),
      fadeAnimation: !reducedMotion(),
    });

    // Top-right corner: our layer bar first, then Leaflet's zoom buttons (restyled to 44px in globals.css).
    const bar = new L.Control({ position: "topright" });
    const host = L.DomUtil.create("div", "trail-map-controls");
    bar.onAdd = () => host;
    bar.addTo(m);
    L.control.zoom({ position: "topright" }).addTo(m);
    L.DomEvent.disableClickPropagation(host);
    L.DomEvent.disableScrollPropagation(host);
    // Leaflet pans and zooms on arrow, + and - keys anywhere inside the map; keys typed in the bar are the bar's.
    host.addEventListener("keydown", (e) => e.stopPropagation());
    // Controls come before the markers in the DOM, so Tab goes map, layer bar, zoom, then markers.
    const corner = m.getContainer().querySelector(".leaflet-control-container");
    if (corner) m.getContainer().insertBefore(corner, m.getContainer().firstChild);
    setControlsHost(host);

    const container = m.getContainer();
    const unscroll = () => {
      container.scrollLeft = 0;
      container.scrollTop = 0;
    };
    container.addEventListener("scroll", unscroll);
    const onFocusIn = (e: FocusEvent) => {
      const icon = (e.target as HTMLElement).closest<HTMLElement>(".leaflet-marker-icon");
      if (icon) keepFocusVisible(m, icon);
    };
    container.addEventListener("focusin", onFocusIn);
    const onUser = () => {
      userMovedRef.current = true;
    };
    const userEvents = ["pointerdown", "wheel", "keydown", "touchstart"] as const;
    userEvents.forEach((ev) => container.addEventListener(ev, onUser, { passive: true }));
    // Only a gesture that moves the map counts as "the user moved it": a drag, the wheel, a pinch,
    // the arrow, + and - keys, or the zoom buttons. A tap on a pin or a result is not one.
    const markUserMove = () => {
      userMoveAtRef.current = Date.now();
    };
    m.on("dragstart", markUserMove);
    container.addEventListener("wheel", markUserMove, { passive: true });
    const onTouch = (e: TouchEvent) => {
      if (e.touches.length > 1) markUserMove();
    };
    container.addEventListener("touchstart", onTouch, { passive: true });
    const onKey = (e: KeyboardEvent) => {
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "+", "-", "="].includes(e.key)) markUserMove();
    };
    container.addEventListener("keydown", onKey);
    const onZoomButton = (e: Event) => {
      if ((e.target as HTMLElement).closest(".leaflet-control-zoom")) markUserMove();
    };
    container.addEventListener("click", onZoomButton);
    const reportView = () => {
      const b = m.getBounds();
      const byUser = Date.now() - userMoveAtRef.current < 1500;
      handlersRef.current.onViewChange?.(
        [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]],
        byUser,
      );
    };
    m.on("moveend", reportView);
    // A hook for tests (and nothing else): set while the map is moving, e.g. flying to a result.
    const markMoving = () => {
      container.dataset.moving = "1";
    };
    const clearMoving = () => {
      delete container.dataset.moving;
    };
    m.on("movestart", markMoving);
    m.on("moveend", clearMoving);
    reportView();

    mapRef.current = m;
    const tiles = tileRefs.current;
    return () => {
      container.removeEventListener("scroll", unscroll);
      container.removeEventListener("focusin", onFocusIn);
      userEvents.forEach((ev) => container.removeEventListener(ev, onUser));
      m.off("dragstart", markUserMove);
      m.off("moveend", reportView);
      m.off("movestart", markMoving);
      m.off("moveend", clearMoving);
      container.removeEventListener("wheel", markUserMove);
      container.removeEventListener("touchstart", onTouch);
      container.removeEventListener("keydown", onKey);
      container.removeEventListener("click", onZoomButton);
      if (refitTimerRef.current) clearTimeout(refitTimerRef.current);
      m.remove();
      mapRef.current = null;
      for (const k of Object.keys(tiles) as MapBase[]) delete tiles[k];
      routesRef.current = null;
      setControlsHost(null);
    };
  }, []);

  // Base map: one tile layer on the map at a time, created on first use.
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    for (const id of BASE_ORDER) {
      const l = tileRefs.current[id];
      if (id !== layers.base && l && m.hasLayer(l)) m.removeLayer(l);
    }
    let layer = tileRefs.current[layers.base];
    if (!layer) {
      const def = BASE_LAYERS[layers.base];
      layer = L.tileLayer(def.url, {
        maxZoom: def.maxZoom,
        maxNativeZoom: def.maxNativeZoom,
        ...(def.subdomains !== undefined ? { subdomains: def.subdomains } : {}),
      });
      tileRefs.current[layers.base] = layer;
    }
    if (!m.hasLayer(layer)) {
      layer.addTo(m);
      layer.bringToBack();
    }
  }, [layers.base]);

  // Routes overlay: Waymarked Trails hiking routes.
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    if (layers.routes) {
      routesRef.current ??= L.tileLayer(ROUTES_TILE_URL, { opacity: 0.7, maxNativeZoom: 18, maxZoom: 19 });
      if (!m.hasLayer(routesRef.current)) routesRef.current.addTo(m);
    } else if (routesRef.current && m.hasLayer(routesRef.current)) {
      m.removeLayer(routesRef.current);
    }
  }, [layers.routes]);

  // A search asked the map to show an area. Fit it clear of the panel; once the sheet has settled,
  // fit again unless the user has moved the map in the meantime.
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    lastFlyRef.current = fly ? fly.bounds : null; // no area to show: nothing for a sheet move to refit
    if (!fly) return;
    userMovedRef.current = false;
    userMoveAtRef.current = 0;
    let used = { left: -1, bottom: -1 };
    const go = () => {
      const insets = panelInsets(m);
      used = insets;
      flyToFit(m, L.latLngBounds(fly.bounds), [insets.left + 24, 64], [24, insets.bottom + 24], 13);
    };
    go();
    // Once the sheet has settled, fit again, but only when the free part of the map really changed.
    const t = setTimeout(() => {
      if (userMovedRef.current || lastFlyRef.current !== fly.bounds) return;
      const now = panelInsets(m);
      if (Math.abs(now.left - used.left) > 1 || Math.abs(now.bottom - used.bottom) > 1) go();
    }, 300);
    return () => clearTimeout(t);
  }, [fly]);

  // The mobile sheet moved (List / Map): the free part of the map changed, so fit the last area again.
  useEffect(() => {
    const m = mapRef.current;
    const b = lastFlyRef.current;
    if (!m || !b || !sheetSnap) return;
    const t = setTimeout(() => {
      if (userMovedRef.current || routeBoundsRef.current) return;
      const { left, bottom } = panelInsets(m);
      flyToFit(m, L.latLngBounds(b), [left + 24, 64], [24, bottom + 24], 13, 0.5);
    }, 320);
    return () => clearTimeout(t);
  }, [sheetSnap]);

  // Draw isochrone polygon
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;

    // Remove previous isochrone layer
    if (isoLayerRef.current) {
      m.removeLayer(isoLayerRef.current);
      isoLayerRef.current = null;
    }

    if (!isochronePolygon) return;

    const geoJsonData: GeoJSON.Feature = {
      type: "Feature",
      properties: {},
      geometry: isochronePolygon as GeoJSON.Geometry,
    };

    const layer = L.geoJSON(geoJsonData, {
      style: {
        // Colors come from the .iso-area class (tokens), so they follow the theme.
        className: "iso-area",
        weight: 2,
        opacity: 0.8,
        fillOpacity: 0.12,
      },
    }).addTo(m);

    isoLayerRef.current = layer;
    m.fitBounds(layer.getBounds(), { padding: [40, 40], maxZoom: 11 });
  }, [isochronePolygon]);

  // The pin layer: clusters at the state view, two-tier pins in a region, trail lines up close.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || pinsRef.current) return;
    const layer = new PinLayer(m, {
      onTrail: (t) => handlersRef.current.onTrailClick?.(t),
      onArea: (ts) => handlersRef.current.onAreaSelect?.(ts),
      onHover: (r) => handlersRef.current.onHover?.(r),
    });
    pinsRef.current = layer;
    return () => {
      // The map itself is removed by its own cleanup; just forget the layer (strict mode re-runs effects).
      layer.destroy();
      pinsRef.current = null;
      heatRef.current = null;
    };
  }, []);

  // Trails overlay: the pins are on the map or not.
  useEffect(() => {
    pinsRef.current?.setEnabled(layers.trails);
  }, [layers.trails]);

  // Crowds overlay: shown or hidden without rebuilding it.
  useEffect(() => {
    const m = mapRef.current;
    const heat = heatRef.current;
    if (!m || !heat) return;
    if (layers.crowds && !m.hasLayer(heat)) m.addLayer(heat);
    if (!layers.crowds && m.hasLayer(heat)) m.removeLayer(heat);
  }, [layers.crowds]);

  // Fill it from the filtered list.
  useEffect(() => {
    const m = mapRef.current;
    const pins = pinsRef.current;
    if (!m || !pins) return;
    pins.setTrails(trails);

    // Estimated crowds overlay (canvas circles sized by review_count)
    if (heatRef.current) {
      m.removeLayer(heatRef.current);
      heatRef.current = null;
    }
    const heatTrails = trails.filter((t) => t.lat && t.lng && (t.review_count ?? 0) > 0);
    if (heatTrails.length > 0) {
      const maxReviews = Math.max(...heatTrails.map((t) => t.review_count ?? 1), 1);
      const dots = heatTrails.map((t) => {
        const base = Math.max(4, Math.round(((t.review_count ?? 1) / maxReviews) * 24));
        const dot = L.circleMarker([t.lat!, t.lng!], {
          radius: base,
          stroke: false,
          fillOpacity: 0.1,
          interactive: false,
          className: "crowd-dot",
        });
        return { dot, base };
      });
      // Small at the state view so thousands of dots do not merge into one blob; full size once zoomed in.
      const scale = () => {
        const z = m.getZoom();
        const f = z <= 8 ? 0.35 : z <= 10 ? 0.65 : 1;
        for (const { dot, base } of dots) dot.setRadius(Math.max(3, Math.round(base * f)));
      };
      const heat = L.layerGroup(dots.map((d) => d.dot));
      scale();
      heat.on("add", () => {
        scale();
        m.on("zoomend", scale);
      });
      heat.on("remove", () => m.off("zoomend", scale));
      heatRef.current = heat;
      if (layersRef.current.crowds) m.addLayer(heat);
    }
  }, [trails]);

  // A row (or another pin) is hovered: its pin grows.
  useEffect(() => {
    pinsRef.current?.setHot(hoveredRef);
  }, [hoveredRef, trails]);

  // Highlight selected trail with special pin
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;

    if (selectedPinRef.current) {
      m.removeLayer(selectedPinRef.current);
      selectedPinRef.current = null;
    }
    if (pinKeyRef.current !== selectedKey) {
      pinKeyRef.current = selectedKey;
      routeBoundsRef.current = null; // a different trail: its route is not framed yet
    }

    if (selectedKey && selectedLat && selectedLng) {
      const pinName = `${selectedRef.current?.name ?? "Trail"}, selected`;
      const pin = L.marker([selectedLat, selectedLng], {
        icon: makeSelectedIcon(difficultyKey(selectedRef.current?.difficulty)),
        zIndexOffset: 2000,
        title: pinName,
        alt: pinName,
      });
      // divIcons have no alt text, so the name goes on the element as well as the title.
      pin.on("add", () => pin.getElement()?.setAttribute("aria-label", pinName));
      pin.addTo(m);
      selectedPinRef.current = pin;

      // Pan to the selected trail, unless its route is already framed.
      if (!routeBoundsRef.current) {
        m.setView([selectedLat, selectedLng], Math.max(m.getZoom(), 10), { animate: !reducedMotion(), duration: 0.6 });
      }
    }
  }, [selectedKey, selectedLat, selectedLng]);

  // The other pins step back and the trail's own pin (drawn above) hides.
  useEffect(() => {
    pinsRef.current?.setActive(selectedKey);
  }, [selectedKey, trails]);

  // Draw route polyline for selected trail
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    routeLayersRef.current.forEach((l) => l.remove());
    routeLayersRef.current = [];

    setRouteNotice(null);
    routeBoundsRef.current = null;
    const routeTrail = selectedRef.current;
    if (!routeTrail || !selectedKey) return;

    let cancelled = false;
    setLoading(true);
    loadGeometry(routeTrail)
      .then((res) => {
        if (cancelled || !mapRef.current) return;
        if (res.status === "error") {
          setRouteNotice(
            res.kind === "not_found"
              ? COPY.routeNotFound
              : COPY.routeFailed
          );
          return;
        }
        const data = res.data;
        const trail = data.trails[0];
        const paths = trail ? geometryPaths(trail) : [];
        if (!paths.length) {
          setRouteNotice(COPY.routeNotFound);
          return;
        }

        const color = getDiffColor(routeTrail.difficulty);
        const pathLatLngs: [number, number][][] = paths.map((p) =>
          p.map((c) => [c[1], c[0]] as [number, number])
        );
        const longest = pathLatLngs.reduce((a, b) => (b.length > a.length ? b : a));

        // Route outline + line, one polyline per segment
        pathLatLngs.forEach((latlngs) => {
          const outline = L.polyline(latlngs, { color: token("--color-surface", "#ffffff"), weight: 8, opacity: 0.6, className: "route-halo" }).addTo(m);
          const line = L.polyline(latlngs, {
            color, weight: 4, opacity: 0.95, className: `${routeClass("line", routeTrail.difficulty)} route-selected`,
            lineCap: "round", lineJoin: "round",
          }).addTo(m);
          routeLayersRef.current.push(outline, line);
        });

        // The route draws itself in (about 500 ms); nothing animates under reduced motion.
        if (!reducedMotion()) {
          for (const l of routeLayersRef.current) {
            const el = (l as L.Polyline).getElement?.() as SVGGeometryElement | undefined;
            if (!el || !(l as L.Polyline).options.className?.includes("route-line")) continue;
            if (typeof el.getTotalLength !== "function") continue;
            const len = Math.ceil(el.getTotalLength());
            el.style.strokeDasharray = `${len}`;
            el.style.strokeDashoffset = `${len}`;
            void el.getBoundingClientRect();
            el.style.transition = "stroke-dashoffset 500ms cubic-bezier(0.4, 0, 0.2, 1)";
            el.style.strokeDashoffset = "0";
            setTimeout(() => {
              el.style.strokeDasharray = "";
              el.style.strokeDashoffset = "";
              el.style.transition = "";
            }, 560);
          }
        }

        // Start dot (hollow) on the longest path
        const s = L.circleMarker(longest[0], {
          radius: 7, color, fillColor: token("--color-surface", "#ffffff"), fillOpacity: 1, weight: 3,
          className: routeClass("start", routeTrail.difficulty),
        }).addTo(m);
        routeLayersRef.current.push(s);
        // End dot (filled)
        if (longest.length > 1) {
          const e = L.circleMarker(longest[longest.length - 1], {
            radius: 7, color: token("--color-surface", "#ffffff"), fillColor: color, fillOpacity: 1, weight: 3,
            className: routeClass("end", routeTrail.difficulty),
          }).addTo(m);
          routeLayersRef.current.push(e);
        }

        // Fit bounds to all paths, clear of the panel or sheet
        const bounds = L.latLngBounds(pathLatLngs.flat());
        routeBoundsRef.current = bounds;
        routePiecesRef.current = clusterPaths(pathLatLngs);
        fitClearOfPanel(m, bounds, routePiecesRef.current);
        // Safety net: once the sheet has finished moving, fit again unless the user has moved the map.
        userMovedRef.current = false;
        if (refitTimerRef.current) clearTimeout(refitTimerRef.current);
        refitTimerRef.current = setTimeout(() => {
          if (!userMovedRef.current && routeBoundsRef.current === bounds) fitClearOfPanel(m, bounds, routePiecesRef.current);
        }, 260);

        // Trailheads
        data.trailheads.forEach((th) => {
          const thm = L.marker([th.latitude, th.longitude], {
            icon: L.divIcon({
              className: "",
              iconSize: [22, 22],
              iconAnchor: [11, 11],
              html: `<div style="width:22px;height:22px;border-radius:50%;background:var(--color-accent);border:2px solid var(--color-surface);box-shadow:var(--shadow-1);display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--color-on-accent);font-weight:600;">P</div>`,
            }),
          })
            .bindPopup(`<b>${esc(th.name)}</b><br/><span style="font-size:12px;color:var(--color-muted);">Trailhead / Parking</span>`, { closeButton: false })
            .addTo(m);
          routeLayersRef.current.push(thm);
        });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [selectedKey]);

  // "Show on map": refit the drawn route once the sheet has finished moving.
  useEffect(() => {
    if (routeFitNonce === 0) return;
    const t = setTimeout(() => {
      const m = mapRef.current;
      const b = routeBoundsRef.current;
      if (m && b) fitClearOfPanel(m, b, routePiecesRef.current);
    }, 300);
    return () => clearTimeout(t);
  }, [routeFitNonce]);

  // Draw AI highlighted trails
  useEffect(() => {
    const m = mapRef.current;
    if (!m || activeTrail || highlightedTrails.length === 0) return;

    routeLayersRef.current.forEach((l) => l.remove());
    routeLayersRef.current = [];

    setLoading(true);
    fetchGeometry(highlightedTrails)
      .then((res) => {
        if (!mapRef.current || res.status === "error") return;
        const data = res.data;
        const bounds = L.latLngBounds([]);
        let hasBounds = false;

        data.trails.forEach((trail) => {
          const paths = geometryPaths(trail);
          if (!paths.length) return;
          const ref =
            highlightedTrails.find(
              (t) => !!t.trail_id && t.trail_id === trail.trail_id
            ) ??
            highlightedTrails.find(
              (t) => t.name.toLowerCase() === trail.name.toLowerCase()
            );
          const color = getDiffColor(ref?.difficulty);
          paths.forEach((p) => {
            const latlngs: [number, number][] = p.map(
              (c) => [c[1], c[0]] as [number, number]
            );
            const outline = L.polyline(latlngs, { color: token("--color-surface", "#ffffff"), weight: 7, opacity: 0.5, className: "route-halo" }).addTo(m);
            const line = L.polyline(latlngs, { color, weight: 4, opacity: 0.9, className: routeClass("line", ref?.difficulty) }).addTo(m);
            routeLayersRef.current.push(outline, line);
            latlngs.forEach((ll) => { bounds.extend(ll); hasBounds = true; });
          });
        });

        if (hasBounds) m.fitBounds(bounds, { padding: [50, 50], maxZoom: 14 });
      })
      .finally(() => setLoading(false));
  }, [highlightedTrails, activeTrail]);

  const status = !layers.trails
    ? "Trail pins hidden"
    : countText !== undefined
      ? countText
      : trailsError && trails.length === 0
        ? trailsError === "offline"
          ? COPY.offlineTitle
          : COPY.trailListLoadFailedTitle
        : loadingTrails && trails.length === 0
          ? COPY.trailListLoading
          : null;

  return (
    <div className="relative w-full h-full flex flex-col">
      {/* isolate: Leaflet's own z-indexes (400+) stay inside, so the overlays below can sit above the markers at z-map-controls. */}
      <div
        ref={mapContainer}
        role="group"
        aria-label="Trail map"
        tabIndex={0}
        data-testid="trail-map"
        className="w-full flex-1 isolate"
      />
      {controlsHost && createPortal(<MapControls />, controlsHost)}
      {layers.crowds && !hasCrowdData && (
        <p
          role="status"
          data-testid="crowds-empty"
          className="pointer-events-none absolute right-2.5 top-28 z-map-controls rounded-sm bg-surface px-3 py-1.5 text-xs text-muted shadow-1 md:top-16"
        >
          No crowd reports here yet
        </p>
      )}
      {/* Mobile: the top row, above the controls (which are moved down 32px in globals.css) and of the sheet and nav at the bottom. */}
      {!isDesktop && (
        <MapAttribution
          layers={layers}
          placement="down"
          className="absolute left-2 top-2 z-map-controls max-w-[calc(100%-1rem)]"
        />
      )}
      {(showSearchArea || onShowList) && (
        <div className="pointer-events-none absolute inset-x-0 top-16 z-map-controls flex flex-wrap justify-center gap-2 px-3 md:top-3 md:pl-[26.5rem]">
          {onShowList && (
            <button
              type="button"
              data-testid="map-show-list"
              onClick={onShowList}
              className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full bg-surface px-4 text-sm font-semibold text-text shadow-2"
            >
              <List className="size-4" aria-hidden="true" />
              List
            </button>
          )}
          {showSearchArea && (
            <button
              type="button"
              data-testid="search-this-area"
              onClick={onSearchArea}
              className="pointer-events-auto min-h-11 rounded-full bg-accent px-5 text-sm font-semibold text-on-accent shadow-2 hover:bg-accent-hover"
            >
              Search this area
            </button>
          )}
        </div>
      )}
      {/* Bottom-right column, clear of the 400px panel on desktop and of the top-right controls. */}
      <div
        style={isDesktop ? undefined : { bottom: ABOVE_SHEET[sheetSnap ?? "half"] ?? ABOVE_SHEET.half }}
        className={`absolute right-0 z-map-controls flex max-w-full flex-col items-end gap-2 p-2 md:bottom-0 md:max-w-[min(36rem,calc(100%-26.5rem))] max-md:pr-3 ${!isDesktop && sheetSnap === "full" ? "max-md:hidden" : ""}`}
      >
        {loading && (
          <div role="status" className="flex items-center gap-2 rounded-sm bg-surface px-3 py-2 shadow-1">
            <Loader2 className="size-4 animate-spin text-accent motion-essential" aria-hidden="true" />
            <span className="text-sm text-text">Loading trail...</span>
          </div>
        )}
        {!loading && routeNotice && (
          <div role="status" className="flex items-center gap-1 rounded-sm bg-surface pl-3 shadow-1">
            <span className="text-sm text-text">{routeNotice}</span>
            <button
              onClick={() => setRouteNotice(null)}
              aria-label="Dismiss route message"
              className="size-11 text-muted hover:text-text"
            >
              ×
            </button>
          </div>
        )}
        {approximateArea && (
          <div
            data-testid="map-approximate"
            className="rounded-sm bg-warning-subtle px-3 py-1.5 text-xs font-semibold text-warning shadow-1"
          >
            Approximate area
          </div>
        )}
        {layers.trails && trails.length > 0 && !(!isDesktop && pinTrail) && <DifficultyLegend />}
        {status && (
          <div className="rounded-sm bg-surface px-3 py-1.5 shadow-1">
            <span role="status" data-testid="map-count" className="text-xs text-muted">
              {status}
            </span>
          </div>
        )}
        {isDesktop && (
          <MapAttribution layers={layers} />
        )}
      </div>
    </div>
  );
}
