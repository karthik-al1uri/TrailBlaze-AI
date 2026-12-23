"use client";

import { useCallback } from "react";
import { fetchIsochrone, geocodeAddress } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useAppStore } from "@/store/app";
import { clearSearch, showDrive } from "./search";

/** Drive-time filter: geocode a town, fetch the isochrone, store the polygon. The shared filter does the rest. */
export function useDriveTime() {
  const drive = useAppStore((s) => s.drive);
  const setDrive = useAppStore((s) => s.setDrive);
  const clearDrive = useAppStore((s) => s.clearDrive);

  const search = useCallback(async () => {
    const { address, minutes } = useAppStore.getState().drive;
    if (!address.trim()) return;
    setDrive({ loading: true, error: null });

    const geo = await geocodeAddress(address);
    if (geo.status === "error") {
      setDrive({ loading: false, error: geo.message });
      return;
    }
    if (geo.status === "empty" || !geo.data) {
      setDrive({ loading: false, error: COPY.geocodeNotFound });
      return;
    }

    const result = await fetchIsochrone(geo.data.lat, geo.data.lng, minutes);
    if (result.status === "error") {
      setDrive({ loading: false, error: result.message, polygon: null, approximate: false });
    } else if (result.data.error || !result.data.polygon) {
      setDrive({ loading: false, error: COPY.driveFailed, polygon: null, approximate: false });
    } else {
      setDrive({
        loading: false,
        polygon: result.data.polygon,
        approximate: result.data.approximate ?? false,
        place: address.split(",")[0].trim(),
        appliedMinutes: minutes,
      });
      showDrive();
    }
  }, [setDrive]);

  return {
    ...drive,
    setAddress: (address: string) => setDrive({ address }),
    setMinutes: (minutes: number) => setDrive({ minutes }),
    search,
    clear: () => {
      clearDrive();
      const o = useAppStore.getState().outcome;
      if (o?.kind === "list" && o.scope === "drive") clearSearch();
    },
  };
}
