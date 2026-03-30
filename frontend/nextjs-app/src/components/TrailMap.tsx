"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import L from "leaflet";
import "leaflet.markercluster";
import { Loader2 } from "lucide-react";
import {
  fetchGeometry,
  type TrailReference,
  type MapTrail,
} from "@/lib/api";

const CO_CENTER: [number, number] = [39.55, -105.78];
const CO_ZOOM = 7;

function getDiffColor(d?: string) {
  switch (d) {
    case "easy": return "#22c55e";
    case "moderate": return "#f59e0b";
    case "hard": return "#ef4444";
    default: return "#6b7280";
  }
}

function makePinIcon(color: string) {
  return L.divIcon({
    className: "",
    iconSize: [24, 32],
    iconAnchor: [12, 32],
    popupAnchor: [0, -34],
    html: `<div style="filter:drop-shadow(0 2px 3px rgba(0,0,0,0.35));cursor:pointer;">
      <svg width="24" height="32" viewBox="0 0 24 32">
        <path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 20 12 20s12-11 12-20C24 5.4 18.6 0 12 0z" fill="${color}" stroke="white" stroke-width="1.5"/>
        <circle cx="12" cy="11" r="4.5" fill="white" opacity="0.85"/>
      </svg>
    </div>`,
  });
}

function makeSelectedIcon(color: string) {
  return L.divIcon({
    className: "",
    iconSize: [34, 44],
    iconAnchor: [17, 44],
    popupAnchor: [0, -46],
    html: `<div style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.4));cursor:pointer;animation:bounce 0.3s ease-out;">
      <svg width="34" height="44" viewBox="0 0 34 44">
        <path d="M17 0C7.6 0 0 7.6 0 17c0 12.7 17 27 17 27s17-14.3 17-27C34 7.6 26.4 0 17 0z" fill="${color}" stroke="white" stroke-width="2.5"/>
        <circle cx="17" cy="15" r="6.5" fill="white" opacity="0.9"/>
        <circle cx="17" cy="15" r="3" fill="${color}"/>
      </svg>
    </div>`,
  });
}

function makeClusterIcon(count: number) {
  let bg = "#059669";
  let dim = 38;
  let fontSize = 12;
  if (count > 50) { bg = "#0d9488"; dim = 52; fontSize = 14; }
  else if (count > 20) { bg = "#059669"; dim = 46; fontSize = 13; }
  else if (count > 5) { bg = "#10b981"; dim = 40; fontSize = 12; }
  return L.divIcon({
    html: `<div style="
      width:${dim}px;height:${dim}px;border-radius:50%;
      background:${bg};border:3px solid white;
      box-shadow:0 2px 10px rgba(0,0,0,0.3);
      display:flex;align-items:center;justify-content:center;
      color:white;font-weight:700;font-size:${fontSize}px;
      cursor:pointer;transition:transform 0.15s ease;
    " onmouseover="this.style.transform='scale(1.15)'" onmouseout="this.style.transform='scale(1)'">${count}</div>`,
    className: "",
    iconSize: [dim, dim],
    iconAnchor: [dim / 2, dim / 2],
  });
}

interface TrailMapProps {
  featuredTrails?: MapTrail[];
  selectedTrail?: MapTrail | null;
  highlightedTrails?: TrailReference[];
  onTrailClick?: (trail: MapTrail) => void;
  onClusterClick?: (trails: MapTrail[]) => void;
}

export default function TrailMap({
  featuredTrails = [],
  selectedTrail = null,
  highlightedTrails = [],
  onTrailClick,
  onClusterClick,
}: TrailMapProps) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const clusterRef = useRef<L.MarkerClusterGroup | null>(null);
  const routeLayersRef = useRef<L.Layer[]>([]);
  const selectedPinRef = useRef<L.Marker | null>(null);
  const trailByMarkerRef = useRef<Map<L.Marker, MapTrail>>(new Map());
  const [loading, setLoading] = useState(false);

  // Initialize map
  useEffect(() => {
    if (!mapContainer.current || mapRef.current) return;
    const m = L.map(mapContainer.current, {
      center: CO_CENTER,
      zoom: CO_ZOOM,
      zoomControl: true,
      scrollWheelZoom: true,
      zoomAnimation: true,
      markerZoomAnimation: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 18,
    }).addTo(m);
    mapRef.current = m;
    return () => { m.remove(); mapRef.current = null; };
  }, []);

  // Build cluster group with ALL trails
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;

    if (clusterRef.current) {
      m.removeLayer(clusterRef.current);
      clusterRef.current = null;
    }
    trailByMarkerRef.current.clear();
    if (featuredTrails.length === 0) return;

    const cluster = L.markerClusterGroup({
      maxClusterRadius: 25,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      disableClusteringAtZoom: 12,
      animate: true,
      animateAddingMarkers: false,
      chunkedLoading: true,
      spiderfyDistanceMultiplier: 1.5,
      iconCreateFunction: (c) => makeClusterIcon(c.getChildCount()),
    });

    // When a cluster is clicked, extract its child trails and pass to sidebar
    cluster.on("clusterclick", (e: any) => {
      const childMarkers = e.layer.getAllChildMarkers();
      const clusterTrails: MapTrail[] = [];
      childMarkers.forEach((marker: L.Marker) => {
        const t = trailByMarkerRef.current.get(marker);
        if (t) clusterTrails.push(t);
      });
      if (clusterTrails.length > 0 && onClusterClick) {
        onClusterClick(clusterTrails);
      }
    });

    featuredTrails.forEach((trail) => {
      if (!trail.lat || !trail.lng) return;
      const color = getDiffColor(trail.difficulty);
      const marker = L.marker([trail.lat, trail.lng], {
        icon: makePinIcon(color),
      });

      // Store trail reference for cluster click
      trailByMarkerRef.current.set(marker, trail);

      // Hover tooltip
      const diffLabel = trail.difficulty ? trail.difficulty.charAt(0).toUpperCase() + trail.difficulty.slice(1) : "";
      marker.bindTooltip(
        `<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;min-width:120px;">
          <div style="font-size:12px;font-weight:600;color:#1e293b;margin-bottom:2px;">${trail.name}</div>
          <div style="font-size:10px;color:#64748b;display:flex;gap:6px;flex-wrap:wrap;">
            ${trail.nearby_city ? `<span>${trail.nearby_city}</span>` : ""}
            ${diffLabel ? `<span style="color:${color};font-weight:600;">${diffLabel}</span>` : ""}
            ${trail.length_miles ? `<span>${trail.length_miles} mi</span>` : ""}
          </div>
        </div>`,
        {
          direction: "top",
          offset: [0, -34],
          className: "trail-tooltip",
          sticky: false,
        }
      );

      marker.on("click", () => onTrailClick?.(trail));
      cluster.addLayer(marker);
    });

    m.addLayer(cluster);
    clusterRef.current = cluster;
  }, [featuredTrails, onTrailClick, onClusterClick]);

  // Highlight selected trail with special pin
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;

    if (selectedPinRef.current) {
      m.removeLayer(selectedPinRef.current);
      selectedPinRef.current = null;
    }

    if (selectedTrail?.lat && selectedTrail?.lng) {
      const color = getDiffColor(selectedTrail.difficulty);
      const pin = L.marker([selectedTrail.lat, selectedTrail.lng], {
        icon: makeSelectedIcon(color),
        zIndexOffset: 2000,
      }).addTo(m);
      selectedPinRef.current = pin;

      // Pan to the selected trail
      m.setView([selectedTrail.lat, selectedTrail.lng], Math.max(m.getZoom(), 10), {
        animate: true,
        duration: 0.5,
      });
    }
  }, [selectedTrail]);

  // Draw route polyline for selected trail
  useEffect(() => {
    const m = mapRef.current;
    if (!m) return;
    routeLayersRef.current.forEach((l) => l.remove());
    routeLayersRef.current = [];

    if (!selectedTrail) return;

    setLoading(true);
    fetchGeometry([selectedTrail.name])
      .then((data) => {
        if (!mapRef.current) return;
        const trail = data.trails[0];
        if (!trail?.coordinates?.length) return;

        const color = getDiffColor(selectedTrail.difficulty);
        const latlngs: [number, number][] = trail.coordinates.map(
          (c) => [c[1], c[0]] as [number, number]
        );

        // Route outline + line
        const outline = L.polyline(latlngs, { color: "white", weight: 8, opacity: 0.6 }).addTo(m);
        const line = L.polyline(latlngs, {
          color, weight: 4, opacity: 0.95,
          lineCap: "round", lineJoin: "round",
        }).addTo(m);
        routeLayersRef.current.push(outline, line);

        // Start dot (hollow)
        if (latlngs.length > 0) {
          const s = L.circleMarker(latlngs[0], {
            radius: 7, color, fillColor: "white", fillOpacity: 1, weight: 3,
          }).addTo(m);
          routeLayersRef.current.push(s);
        }
        // End dot (filled)
        if (latlngs.length > 1) {
          const e = L.circleMarker(latlngs[latlngs.length - 1], {
            radius: 7, color: "white", fillColor: color, fillOpacity: 1, weight: 3,
          }).addTo(m);
          routeLayersRef.current.push(e);
        }

        // Fit bounds to route
        m.fitBounds(L.latLngBounds(latlngs), { padding: [60, 60], maxZoom: 15 });

        // Trailheads
        data.trailheads.forEach((th) => {
          const thm = L.marker([th.latitude, th.longitude], {
            icon: L.divIcon({
              className: "",
              iconSize: [22, 22],
              iconAnchor: [11, 11],
              html: `<div style="width:22px;height:22px;border-radius:50%;background:#1e40af;border:2px solid white;box-shadow:0 2px 6px rgba(0,0,0,0.3);display:flex;align-items:center;justify-content:center;font-size:10px;color:white;font-weight:700;">P</div>`,
            }),
          })
            .bindPopup(`<b>${th.name}</b><br/><span style="font-size:11px;color:#64748b;">Trailhead / Parking</span>`, { closeButton: false })
            .addTo(m);
          routeLayersRef.current.push(thm);
        });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [selectedTrail]);

  // Draw AI highlighted trails
  useEffect(() => {
    const m = mapRef.current;
    if (!m || selectedTrail || highlightedTrails.length === 0) return;

    routeLayersRef.current.forEach((l) => l.remove());
    routeLayersRef.current = [];

    setLoading(true);
    fetchGeometry(highlightedTrails.map((t) => t.name))
      .then((data) => {
        if (!mapRef.current) return;
        const bounds = L.latLngBounds([]);
        let hasBounds = false;

        data.trails.forEach((trail) => {
          if (!trail.coordinates?.length) return;
          const ref = highlightedTrails.find(
            (t) => t.name.toLowerCase() === trail.name.toLowerCase()
          );
          const color = getDiffColor(ref?.difficulty);
          const latlngs: [number, number][] = trail.coordinates.map(
            (c) => [c[1], c[0]] as [number, number]
          );

          const outline = L.polyline(latlngs, { color: "white", weight: 7, opacity: 0.5 }).addTo(m);
          const line = L.polyline(latlngs, { color, weight: 4, opacity: 0.9 }).addTo(m);
          routeLayersRef.current.push(outline, line);
          latlngs.forEach((ll) => { bounds.extend(ll); hasBounds = true; });
        });

        if (hasBounds) m.fitBounds(bounds, { padding: [50, 50], maxZoom: 14 });
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [highlightedTrails, selectedTrail]);

  return (
    <div className="relative w-full h-full">
      <div ref={mapContainer} className="w-full h-full" />
      {loading && (
        <div className="absolute top-4 right-4 bg-white/95 backdrop-blur rounded-lg shadow-lg px-3 py-2 z-[1000] flex items-center gap-2">
          <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />
          <span className="text-sm text-gray-600">Loading trail...</span>
        </div>
      )}
      {/* Trail count overlay */}
      <div className="absolute bottom-3 left-3 bg-white/90 backdrop-blur rounded-lg shadow px-3 py-1.5 z-[1000]">
        <span className="text-[11px] text-gray-600 font-medium">
          {featuredTrails.length} trails on map
        </span>
      </div>
    </div>
  );
}
