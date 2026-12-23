"use client";

import { useMemo } from "react";
import dynamic from "next/dynamic";
import { matchesFitnessProfile } from "@/features/me/fitness";
import { useAppStore } from "@/store/app";

const TrailMap = dynamic(() => import("@/components/TrailMap"), { ssr: false });

/**
 * The map, subscribed only to what it draws. Search text, tabs and the sheet
 * snap live elsewhere in the store, so typing never re-renders it.
 */
export default function MapView() {
  const allTrails = useAppStore((s) => s.trails);
  const fitnessOn = useAppStore((s) => s.fitnessFilterOn && s.fitnessSet);
  const profile = useAppStore((s) => s.fitnessProfile);
  // Same rule as the list: hidden only while "Only trails that fit me" is on.
  const trails = useMemo(
    () => (fitnessOn ? allTrails.filter((t) => matchesFitnessProfile(t, profile)) : allTrails),
    [allTrails, fitnessOn, profile],
  );
  const selectedTrail = useAppStore((s) => s.selectedTrail);
  const highlighted = useAppStore((s) => s.highlightedTrails);
  const mapBounds = useAppStore((s) => s.mapBounds);
  const polygon = useAppStore((s) => s.drive.polygon);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const openCluster = useAppStore((s) => s.openCluster);
  return (
    <TrailMap
      featuredTrails={trails}
      selectedTrail={selectedTrail}
      highlightedTrails={highlighted}
      onTrailClick={selectTrail}
      onClusterClick={openCluster}
      mapBounds={mapBounds}
      isochronePolygon={polygon}
    />
  );
}
