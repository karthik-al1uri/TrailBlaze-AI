"use client";

import { useCallback } from "react";
import { useAppStore, type AppTab } from "@/store/app";

/** User-initiated tab change: closes an open detail, then switches (and applies the tab's sheet height). */
export function useNavigateTab() {
  return useCallback((tab: AppTab) => {
    const s = useAppStore.getState();
    if (s.selectedTrail || s.detailPending) s.closeTrail();
    s.closeDrawer();
    s.setActiveTab(tab);
  }, []);
}
