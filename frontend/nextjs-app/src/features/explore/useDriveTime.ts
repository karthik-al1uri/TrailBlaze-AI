"use client";

import { useCallback, useMemo } from "react";
import { fetchIsochrone, type MapTrail } from "@/lib/api";
import { useAppStore } from "@/store/app";

/** Ray casting; polygon points are [lng, lat], the point is [lat, lng]. */
function pointInPolygon(point: [number, number], polygon: number[][]): boolean {
  const [y, x] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0], yi = polygon[i][1];
    const xj = polygon[j][0], yj = polygon[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function filterByDrive(trails: MapTrail[], polygon: { coordinates: number[][][] } | null): MapTrail[] | null {
  if (!polygon || !polygon.coordinates) return null;
  const ring = polygon.coordinates[0];
  return trails.filter((t) => !!t.lat && !!t.lng && pointInPolygon([t.lat as number, t.lng as number], ring));
}

/** Drive-time filter: geocode a town, fetch the isochrone, keep trails inside it. */
export function useDriveTime() {
  const drive = useAppStore((s) => s.drive);
  const setDrive = useAppStore((s) => s.setDrive);
  const clearDrive = useAppStore((s) => s.clearDrive);

  const search = useCallback(async () => {
    const { address, minutes } = useAppStore.getState().drive;
    if (!address.trim()) return;
    setDrive({ loading: true, error: null });
    try {
      const geoRes = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=json&limit=1`,
      );
      const geoData = await geoRes.json();
      if (!geoData.length) {
        setDrive({ loading: false, error: "Location not found. Try a more specific address." });
        return;
      }
      const result = await fetchIsochrone(parseFloat(geoData[0].lat), parseFloat(geoData[0].lon), minutes);
      if (result.status === "error") {
        setDrive({ loading: false, error: result.message, polygon: null, approximate: false });
      } else if (result.data.error) {
        setDrive({ loading: false, error: "Couldn't work out that drive-time area. Please try again.", polygon: null, approximate: false });
      } else if (result.data.polygon) {
        setDrive({ loading: false, polygon: result.data.polygon, approximate: result.data.approximate ?? false });
      } else {
        setDrive({ loading: false });
      }
    } catch {
      setDrive({ loading: false, error: "Couldn't calculate the drive-time area. Please try again." });
    }
  }, [setDrive]);

  return {
    ...drive,
    setAddress: (address: string) => setDrive({ address }),
    setMinutes: (minutes: number) => setDrive({ minutes }),
    search,
    clear: clearDrive,
  };
}

/** Trails inside the drive-time polygon, or null when no polygon is active. */
export function useDriveFiltered(trails: MapTrail[]): MapTrail[] | null {
  const polygon = useAppStore((s) => s.drive.polygon);
  return useMemo(() => filterByDrive(trails, polygon), [trails, polygon]);
}
