"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

interface Coordinate {
  0: number; // lng
  1: number; // lat
}

interface RouteMapProps {
  geometry: {
    paths?: Coordinate[][];
    coordinates: Coordinate[];
    elevation_profile?: { distance_mi: number; elev_ft: number }[];
  };
  trailName: string;
}

export default function RouteMap({ geometry, trailName }: RouteMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (!mapRef.current || !geometry?.coordinates?.length) return;

    // Cleanup previous map instance
    if (mapInstanceRef.current) {
      mapInstanceRef.current.remove();
      mapInstanceRef.current = null;
    }

    // One polyline per segment; fall back to flattened coordinates.
    const rawPaths: Coordinate[][] =
      geometry.paths && geometry.paths.some((p) => p.length)
        ? geometry.paths.filter((p) => p.length)
        : [geometry.coordinates];
    const paths: [number, number][][] = rawPaths
      .map((p) =>
        p
          .map((c) => [c[1], c[0]] as [number, number])
          .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b))
      )
      .filter((p) => p.length > 0);
    if (!paths.length) return;
    const longest = paths.reduce((a, b) => (b.length > a.length ? b : a));

    const map = L.map(mapRef.current).setView(longest[0], 13);
    mapInstanceRef.current = map;

    L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenTopoMap",
      maxZoom: 17,
    }).addTo(map);

    const group = L.featureGroup(
      paths.map((p) =>
        L.polyline(p, { color: "#22c55e", weight: 4, opacity: 0.9 })
      )
    ).addTo(map);

    map.fitBounds(group.getBounds(), { padding: [20, 20] });

    // Start marker (longest path)
    L.circleMarker(longest[0], {
      radius: 8,
      color: "#22c55e",
      fillColor: "#22c55e",
      fillOpacity: 1,
    })
      .bindPopup("Start")
      .addTo(map);

    // End marker (longest path)
    L.circleMarker(longest[longest.length - 1], {
      radius: 8,
      color: "#ef4444",
      fillColor: "#ef4444",
      fillOpacity: 1,
    })
      .bindPopup("End")
      .addTo(map);

    return () => {
      map.remove();
      mapInstanceRef.current = null;
    };
  }, [geometry, trailName]);

  return <div ref={mapRef} style={{ width: "100%", height: "100%" }} />;
}
