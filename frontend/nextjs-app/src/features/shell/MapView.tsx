"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { useExploreTrails } from "@/features/explore/useExploreTrails";
import { useAppStore } from "@/store/app";

const TrailMap = dynamic(() => import("@/components/TrailMap"), { ssr: false });

/**
 * The map. Its points are exactly the Explore list (same hook), so every filter
 * (search, difficulty, length, region, fitness, drive time, cluster area) applies
 * to both. Search text is debounced in the store, so typing never rebuilds the layer.
 */
export default function MapView() {
  const { shown } = useExploreTrails();
  const selectedTrail = useAppStore((s) => s.selectedTrail);
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const mapBounds = useAppStore((s) => s.mapBounds);
  const polygon = useAppStore((s) => s.drive.polygon);
  const approximate = useAppStore((s) => s.drive.approximate);
  const routeFitNonce = useAppStore((s) => s.routeFitNonce);
  const trailsState = useAppStore((s) => s.trailsLoad.state);
  const trailsKind = useAppStore((s) => s.trailsLoad.kind);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const openArea = useAppStore((s) => s.openArea);
  const layers = useAppStore((s) => s.mapLayers);
  const layersReady = useAppStore((s) => s.mapLayersReady);
  const loadMapLayers = useAppStore((s) => s.loadMapLayers);
  // Read the saved layer choice before the map mounts, so it never flashes the default.
  useEffect(() => {
    loadMapLayers();
  }, [loadMapLayers]);
  if (!layersReady) return null;
  return (
    <TrailMap
      trails={shown}
      loadingTrails={trailsState === "loading"}
      trailsError={trailsState === "error" ? (trailsKind === "offline" ? "offline" : "failed") : null}
      selectedTrail={selectedTrail}
      highlightedTrails={highlighted}
      onTrailClick={selectTrail}
      onAreaSelect={openArea}
      mapBounds={mapBounds}
      routeFitNonce={routeFitNonce}
      isochronePolygon={polygon}
      approximateArea={!!polygon && approximate}
      layers={layers}
    />
  );
}
