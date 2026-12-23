"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet.markercluster";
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
import MapAttribution from "@/features/map/MapAttribution";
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

/** The pin colors, as the same tokens the pins use. */
const LEGEND = [
  { label: "Easy", dot: "bg-success" },
  { label: "Moderate", dot: "bg-warning" },
  { label: "Hard", dot: "bg-danger" },
  { label: "Unrated", dot: "bg-muted" },
];

const DIFFICULTY_LABEL: Record<string, string> = { easy: "Easy", moderate: "Moderate", hard: "Hard", unrated: "Unrated" };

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

/** Marker icons, one per difficulty. The fill is a CSS variable so it follows the theme. */
const TRAIL_ICONS: Record<string, L.DivIcon> = Object.fromEntries(
  (["easy", "moderate", "hard", "unrated"] as const).map((k) => [
    k,
    L.divIcon({
      html: `
      <svg width="24" height="32" viewBox="0 0 24 32" aria-hidden="true" focusable="false" style="filter:drop-shadow(0 2px 3px rgba(0,0,0,0.3))">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 20 12 20s12-11 12-20C24 5.4 18.6 0 12 0z"
              style="fill:var(${difficultyVar(k)});stroke:var(--color-surface)" stroke-width="1.5"/>
        <circle cx="12" cy="11" r="4.5" style="fill:var(--color-surface)"/>
      </svg>`,
      className: "custom-trail-icon",
      iconSize: [24, 32],
      iconAnchor: [12, 32],
      popupAnchor: [0, -32],
    }),
  ]),
);

/** The pin a list row is hovering: bigger, with an accent ring, so it is found at a glance. */
const TRAIL_ICONS_HOT: Record<string, L.DivIcon> = Object.fromEntries(
  (["easy", "moderate", "hard", "unrated"] as const).map((k) => [
    k,
    L.divIcon({
      html: `
      <svg width="34" height="45" viewBox="0 0 24 32" aria-hidden="true" focusable="false" style="filter:drop-shadow(0 3px 5px rgba(0,0,0,0.45))">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 20 12 20s12-11 12-20C24 5.4 18.6 0 12 0z"
              style="fill:var(${difficultyVar(k)});stroke:var(--color-accent)" stroke-width="2.5"/>
        <circle cx="12" cy="11" r="4.5" style="fill:var(--color-surface)"/>
      </svg>`,
      className: "custom-trail-icon",
      iconSize: [34, 45],
      iconAnchor: [17, 45],
      popupAnchor: [0, -45],
    }),
  ]),
);

function makeSelectedIcon() {
  // Larger than the difficulty pins, accent fill, a thick surface ring and a halo: never mistaken for a Hard/Moderate pin.
  return L.divIcon({
    className: "",
    iconSize: [44, 58],
    iconAnchor: [22, 58],
    popupAnchor: [0, -58],
    html: `<div style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.45));cursor:pointer;animation:bounce 0.3s ease-out;">
      <svg width="44" height="58" viewBox="0 0 44 58" aria-hidden="true" focusable="false">
        <ellipse cx="22" cy="54" rx="12" ry="3.5" style="fill:var(--color-accent);opacity:0.35"/>
        <path d="M22 1C10.4 1 1 10.4 1 22c0 16 21 32 21 32s21-16 21-32C43 10.4 33.6 1 22 1z"
              style="fill:var(--color-accent);stroke:var(--color-surface)" stroke-width="3.5"/>
        <circle cx="22" cy="21" r="8.5" style="fill:var(--color-on-accent)"/>
        <circle cx="22" cy="21" r="3.5" style="fill:var(--color-accent)"/>
      </svg>
    </div>`,
  });
}

type NamedDivIconCtor = new (options: L.DivIconOptions & { label: string }) => L.DivIcon;

/** A DivIcon whose element carries an accessible name ("12 trails"), so the cluster button is not unnamed. */
const NamedDivIcon = (L.DivIcon as unknown as { extend(props: object): NamedDivIconCtor }).extend({
  createIcon(this: L.DivIcon & { options: { label?: string } }, oldIcon?: HTMLElement) {
    const el = L.DivIcon.prototype.createIcon.call(this, oldIcon);
    if (this.options.label) {
      el.setAttribute("aria-label", this.options.label);
      el.title = this.options.label;
    }
    return el;
  },
});

function makeClusterIcon(cluster: L.MarkerCluster) {
  const total = cluster.getChildCount();
  const size = total < 10 ? 36 : total < 100 ? 42 : total < 1000 ? 48 : 56;
  const half = size / 2;
  const label = `${total.toLocaleString()} ${total === 1 ? "trail" : "trails"}`;

  return new NamedDivIcon({
    label,
    html: `
      <div style="cursor:pointer;">
        <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false"
             style="filter:drop-shadow(0 1px 3px rgba(0,0,0,0.25))">
          <circle cx="${half}" cy="${half}" r="${half - 1}" style="fill:var(--color-accent)"/>
          <circle cx="${half}" cy="${half}" r="${half - 3}" fill="none" style="stroke:var(--color-on-accent)" stroke-width="1.5" opacity="0.6"/>
          <text x="${half}" y="${half}" text-anchor="middle" dominant-baseline="central"
            style="fill:var(--color-on-accent)" font-weight="600" font-size="12"
            font-family="-apple-system,BlinkMacSystemFont,sans-serif">${total}</text>
        </svg>
      </div>
    `,
    className: "custom-cluster-icon",
    iconSize: [size, size],
    iconAnchor: [half, half],
  });
}

function tooltipHtml(trail: MapTrail): string {
  const key = difficultyKey(trail.difficulty);
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;min-width:120px;">
      <div style="font-size:14px;font-weight:600;margin-bottom:2px;">${esc(trail.name)}</div>
      <div style="font-size:12px;display:flex;gap:6px;flex-wrap:wrap;">
        ${trail.nearby_city ? `<span style="color:var(--color-muted)">${esc(trail.nearby_city)}</span>` : ""}
        <span style="color:var(${difficultyVar(trail.difficulty)});font-weight:600;">${DIFFICULTY_LABEL[key]}</span>
        ${trail.length_miles ? `<span style="color:var(--color-muted)">${esc(String(trail.length_miles))} mi</span>` : ""}
      </div>
      ${trail.wildlife_alert ? `<div style="font-size:12px;color:var(--color-danger);margin-top:4px;font-weight:600;">Recent wildlife alert${trail.wildlife_alert_species?.length ? `: ${esc(trail.wildlife_alert_species.join(", "))}` : ""}</div>` : ""}
    </div>`;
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
        snap === "peek" ? 120 : snap === "half" ? window.innerHeight / 2 : snap === "full" ? window.innerHeight - 48 - gap : r.height;
      bottom = Math.max(0, mapEl.bottom - (window.innerHeight - gap - target));
    }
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
  const minY = mapEl.top + 64; // layer bar / Layers button on top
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

function fitClearOfPanel(m: L.Map, bounds: L.LatLngBounds) {
  const { left, bottom } = panelInsets(m);
  m.fitBounds(bounds, {
    paddingTopLeft: [left + 32, 48],
    paddingBottomRight: [32, bottom + 32],
    maxZoom: 15,
    animate: true,
  });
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
  /** Replaces the "N trails on map" text. */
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
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const routeLayersRef = useRef<L.Layer[]>([]);
  const selectedPinRef = useRef<L.Marker | null>(null);
  const trailByMarkerRef = useRef<Map<L.Marker, MapTrail>>(new Map());
  /** One marker per trail object, reused across filter changes. */
  const markerCacheRef = useRef<WeakMap<MapTrail, L.Marker>>(new WeakMap());
  const heatRef = useRef<L.LayerGroup | null>(null);
  const handlersRef = useRef({ onTrailClick, onAreaSelect, onHover, onViewChange });
  const markerByRefRef = useRef<Map<string, L.Marker>>(new Map());
  const hotRef = useRef<L.Marker | null>(null);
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
  /** The element inside Leaflet's top-right corner that the layer bar renders into. */
  const [controlsHost, setControlsHost] = useState<HTMLElement | null>(null);
  const isoLayerRef = useRef<L.GeoJSON | null>(null);
  useEffect(() => {
    handlersRef.current = { onTrailClick, onAreaSelect, onHover, onViewChange };
  });
  /** Bounds of the route currently drawn (all segments), for refits. */
  const routeBoundsRef = useRef<L.LatLngBounds | null>(null);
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
      zoomAnimation: true,
      markerZoomAnimation: true,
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
    reportView();

    mapRef.current = m;
    const tiles = tileRefs.current;
    return () => {
      container.removeEventListener("scroll", unscroll);
      container.removeEventListener("focusin", onFocusIn);
      userEvents.forEach((ev) => container.removeEventListener(ev, onUser));
      m.off("dragstart", markUserMove);
      m.off("moveend", reportView);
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
    if (!m || !fly) return;
    lastFlyRef.current = fly.bounds;
    userMovedRef.current = false;
    userMoveAtRef.current = 0;
    let used = { left: -1, bottom: -1 };
    const go = () => {
      const insets = panelInsets(m);
      used = insets;
      m.fitBounds(fly.bounds, {
        paddingTopLeft: [insets.left + 24, 64],
        paddingBottomRight: [24, insets.bottom + 24],
        maxZoom: 13,
        animate: true,
      });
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
      m.fitBounds(b, { paddingTopLeft: [left + 24, 64], paddingBottomRight: [24, bottom + 24], maxZoom: 13, animate: true });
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

  // The one clustered layer. Created once; filter changes swap its markers.
  useEffect(() => {
    const m = mapRef.current;
    if (!m || clusterRef.current) return;
    const cluster = L.markerClusterGroup({
      // Clusters shrink as the map zooms in, so they split a few at a time instead of all at once.
      maxClusterRadius: (zoom: number) => (zoom >= 12 ? 36 : zoom >= 9 ? 52 : 68),
      // Clusters persist to the map's max zoom; clicking one there filters Explore to those trails.
      spiderfyOnMaxZoom: false,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      animate: true,
      animateAddingMarkers: false,
      chunkedLoading: true,
      iconCreateFunction: (c) => makeClusterIcon(c),
    });
    const onCluster = (e: L.LeafletEvent & { layer: L.MarkerCluster; originalEvent?: KeyboardEvent }) => {
      if (e.type === "clusterkeypress" && e.originalEvent?.keyCode !== 13) return;
      if (m.getZoom() < m.getMaxZoom()) return; // the default zooms in
      const seen = new Set<MapTrail>();
      e.layer.getAllChildMarkers().forEach((marker: L.Marker) => {
        const t = trailByMarkerRef.current.get(marker);
        if (t) seen.add(t);
      });
      if (seen.size > 0) handlersRef.current.onAreaSelect?.([...seen]);
    };
    cluster.on("clusterclick clusterkeypress", onCluster as L.LeafletEventHandlerFn);
    clusterRef.current = cluster;
    return () => {
      // The map itself is removed by its own cleanup; just forget the layers (strict mode re-runs effects).
      clusterRef.current = null;
      heatRef.current = null;
    };
  }, []);

  // Trails overlay: the cluster layer is on the map or not.
  useEffect(() => {
    const m = mapRef.current;
    const cluster = clusterRef.current;
    if (!m || !cluster) return;
    if (layers.trails && !m.hasLayer(cluster)) m.addLayer(cluster);
    if (!layers.trails && m.hasLayer(cluster)) m.removeLayer(cluster);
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
    const cluster = clusterRef.current;
    if (!m || !cluster) return;

    cluster.clearLayers();
    trailByMarkerRef.current.clear();
    markerByRefRef.current.clear();
    hotRef.current = null;
    const markers: L.Marker[] = [];
    for (const trail of trails) {
      if (!trail.lat || !trail.lng) continue;
      let marker = markerCacheRef.current.get(trail);
      if (!marker) {
        const key = difficultyKey(trail.difficulty);
        const name = `${trail.name}, ${DIFFICULTY_LABEL[key]}`;
        marker = L.marker([trail.lat, trail.lng], {
          icon: TRAIL_ICONS[key],
          title: name,
          alt: name,
          keyboard: true,
        });
        const mk = marker;
        // divIcons have no alt text, so the name goes on the element as well.
        mk.on("add", () => mk.getElement()?.setAttribute("aria-label", name));
        mk.bindTooltip(() => tooltipHtml(trail), { direction: "top", offset: [0, -34], className: "trail-tooltip", sticky: false });
        mk.on("click", () => handlersRef.current.onTrailClick?.(trail));
        mk.on("mouseover", () => handlersRef.current.onHover?.(trailRef(trail)));
        mk.on("mouseout", () => handlersRef.current.onHover?.(null));
        // Leaflet turns Enter on a marker into a "keypress" event only, never a click: open the trail ourselves.
        mk.on("keypress", (e) => {
          const key = (e as L.LeafletKeyboardEvent).originalEvent;
          if (key.key !== "Enter" && key.key !== " ") return;
          key.preventDefault();
          handlersRef.current.onTrailClick?.(trail);
        });
        markerCacheRef.current.set(trail, mk);
      }
      trailByMarkerRef.current.set(marker, trail);
      markerByRefRef.current.set(trailRef(trail), marker);
      markers.push(marker);
    }
    cluster.addLayers(markers);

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

  // A row (or another pin) is hovered: its pin grows. The previous one goes back to normal.
  useEffect(() => {
    const restore = (mk: L.Marker | null) => {
      const t = mk && trailByMarkerRef.current.get(mk);
      if (!mk || !t) return;
      const key = difficultyKey(t.difficulty);
      mk.setIcon(TRAIL_ICONS[key]);
      mk.setZIndexOffset(0);
      mk.getElement()?.setAttribute("aria-label", `${t.name}, ${DIFFICULTY_LABEL[key]}`);
    };
    restore(hotRef.current);
    hotRef.current = null;
    const mk = hoveredRef ? markerByRefRef.current.get(hoveredRef) : undefined;
    const t = mk && trailByMarkerRef.current.get(mk);
    if (!mk || !t) return;
    const key = difficultyKey(t.difficulty);
    mk.setIcon(TRAIL_ICONS_HOT[key]);
    mk.setZIndexOffset(1500);
    mk.getElement()?.setAttribute("aria-label", `${t.name}, ${DIFFICULTY_LABEL[key]}`);
    hotRef.current = mk;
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
        icon: makeSelectedIcon(),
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
        m.setView([selectedLat, selectedLng], Math.max(m.getZoom(), 10), { animate: true, duration: 0.5 });
      }
    }
  }, [selectedKey, selectedLat, selectedLng]);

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
            color, weight: 4, opacity: 0.95, className: routeClass("line", routeTrail.difficulty),
            lineCap: "round", lineJoin: "round",
          }).addTo(m);
          routeLayersRef.current.push(outline, line);
        });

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
        fitClearOfPanel(m, bounds);
        // Safety net: once the sheet has finished moving, fit again unless the user has moved the map.
        userMovedRef.current = false;
        if (refitTimerRef.current) clearTimeout(refitTimerRef.current);
        refitTimerRef.current = setTimeout(() => {
          if (!userMovedRef.current && routeBoundsRef.current === bounds) fitClearOfPanel(m, bounds);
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
      if (m && b) fitClearOfPanel(m, b);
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
      {/* Mobile: top-left, clear of the top-right controls and of the sheet and nav at the bottom. */}
      {!isDesktop && (
        <MapAttribution
          layers={layers}
          className="absolute left-2 top-1 z-map-controls max-w-[calc(100%-4.5rem)] rounded-sm bg-surface px-2 py-0.5 text-xs text-muted shadow-1"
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
      <div className="absolute bottom-0 right-0 z-map-controls flex max-w-full flex-col items-end gap-2 p-2 md:max-w-[min(36rem,calc(100%-26.5rem))] max-md:bottom-48 max-md:pr-3">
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
        {layers.trails && trails.length > 0 && (
          <ul
            aria-label="Pin colors"
            data-testid="map-legend"
            className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 rounded-sm bg-surface px-3 py-1.5 text-xs text-text shadow-1"
          >
            {LEGEND.map((l) => (
              <li key={l.label} className="flex items-center gap-1">
                <span aria-hidden="true" className={`size-3 rounded-full border border-surface ${l.dot}`} />
                {l.label}
              </li>
            ))}
          </ul>
        )}
        <div className="rounded-sm bg-surface px-3 py-1.5 shadow-1">
          <span role="status" data-testid="map-count" className="text-xs text-muted">
            {countText !== undefined && layers.trails
              ? countText
              : !layers.trails
              ? "Trail pins hidden"
              : trailsError && trails.length === 0
              ? trailsError === "offline"
                ? COPY.offlineTitle
                : COPY.trailListLoadFailedTitle
              : loadingTrails && trails.length === 0
                ? COPY.trailListLoading
                : `${trails.length.toLocaleString()} trails on map`}
          </span>
        </div>
        {isDesktop && (
          <MapAttribution layers={layers} className="rounded-sm bg-surface px-2 py-0.5 text-right text-xs text-muted shadow-1" />
        )}
      </div>
    </div>
  );
}
