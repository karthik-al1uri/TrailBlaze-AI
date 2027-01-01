"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { useExploreTrails } from "@/features/explore/useExploreTrails";
import { searchThisArea, showArea } from "@/features/explore/search";
import PinCard from "@/features/map/PinCard";
import { useIsDesktop } from "./useMediaQuery";
import { useAppStore } from "@/store/app";

const TrailMap = dynamic(() => import("@/components/TrailMap"), { ssr: false });

/**
 * The map. Its pins are exactly what the current search shows (same hook as the list): nothing
 * else is drawn. Tapping a pin opens its preview card; the trail detail opens from the card.
 */
export default function MapView() {
  const { pins, outcome } = useExploreTrails();
  const selectedTrail = useAppStore((s) => s.selectedTrail);
  const pinTrail = useAppStore((s) => s.pinTrail);
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const fly = useAppStore((s) => s.fly);
  const hoveredRef = useAppStore((s) => s.hoveredRef);
  const mapMoved = useAppStore((s) => s.mapMoved);
  const sheetSnap = useAppStore((s) => s.sheetSnap);
  const polygon = useAppStore((s) => s.drive.polygon);
  const approximate = useAppStore((s) => s.drive.approximate);
  const routeFitNonce = useAppStore((s) => s.routeFitNonce);
  const trailsState = useAppStore((s) => s.trailsLoad.state);
  const trailsKind = useAppStore((s) => s.trailsLoad.kind);
  const setSheetSnap = useAppStore((s) => s.setSheetSnap);
  const isDesktop = useIsDesktop();
  const setPinTrail = useAppStore((s) => s.setPinTrail);
  const setHovered = useAppStore((s) => s.setHovered);
  const setView = useAppStore((s) => s.setView);
  const layers = useAppStore((s) => s.mapLayers);
  const layersReady = useAppStore((s) => s.mapLayersReady);
  const loadMapLayers = useAppStore((s) => s.loadMapLayers);
  // Read the saved layer choice before the map mounts, so it never flashes the default.
  useEffect(() => {
    loadMapLayers();
  }, [loadMapLayers]);
  if (!layersReady) return null;
  return (
    <>
      <TrailMap
        trails={pins}
        countText={!outcome && trailsState === "ok" ? "Search to see trails on the map" : undefined}
        loadingTrails={trailsState === "loading"}
        trailsError={trailsState === "error" ? (trailsKind === "offline" ? "offline" : "failed") : null}
        selectedTrail={selectedTrail}
        pinTrail={pinTrail}
        highlightedTrails={highlighted}
        onTrailClick={setPinTrail}
        onAreaSelect={showArea}
        hoveredRef={hoveredRef}
        onHover={setHovered}
        onViewChange={setView}
        showSearchArea={mapMoved && !!outcome}
        onSearchArea={searchThisArea}
        onShowList={!isDesktop && sheetSnap === "peek" && !!outcome ? () => setSheetSnap("full") : undefined}
        sheetSnap={sheetSnap}
        fly={fly}
        routeFitNonce={routeFitNonce}
        isochronePolygon={polygon}
        approximateArea={!!polygon && approximate}
        layers={layers}
      />
      <PinCard />
    </>
  );
}
