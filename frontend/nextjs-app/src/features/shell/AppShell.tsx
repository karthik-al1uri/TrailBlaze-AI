"use client";

import { useEffect, type MouseEvent } from "react";
import { SignInSheet, ToastProvider } from "@/components/ui";
import { warmupAssistant } from "@/lib/api";
import { installClientErrorHandlers } from "@/lib/clientErrors";
import { useTrailsLoader } from "@/features/explore/useTrails";
import { useFavoritesSync } from "@/features/saved/useFavorites";
import { useDeepLink } from "@/features/trail/useDeepLink";
import { useAppStore } from "@/store/app";
import AppPanel from "./AppPanel";
import BottomNav, { NAV_HEIGHT } from "./BottomNav";
import MapView from "./MapView";
import { useIsDesktop } from "./useMediaQuery";

const SKIP =
  "sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-modal focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-accent focus:shadow-2";

function focusId(id: string) {
  // Wait a frame so a tab switch has rendered the target.
  requestAnimationFrame(() => {
    const el = document.getElementById(id);
    // The map section hands focus to the focusable map itself, so the next Tab is the layer bar.
    (el?.querySelector<HTMLElement>('[data-testid="trail-map"]') ?? el)?.focus();
  });
}

export default function AppShell() {
  useTrailsLoader();
  useFavoritesSync();
  useDeepLink();
  const isDesktop = useIsDesktop();

  useEffect(() => {
    installClientErrorHandlers();
  }, []);

  // Fire-and-forget: wake the AI backend while the user looks around.
  useEffect(() => {
    void warmupAssistant();
  }, []);

  function skipToResults(e: MouseEvent) {
    e.preventDefault();
    const s = useAppStore.getState();
    if (s.activeTab !== "explore") s.setActiveTab("explore");
    if (s.selectedTrail || s.detailPending) s.closeTrail();
    focusId("results");
  }

  return (
    <ToastProvider>
      <div
        className="relative h-dvh w-full overflow-hidden bg-bg text-text"
        style={{ "--sheet-bottom": NAV_HEIGHT } as React.CSSProperties}
      >
        <a href="#results" onClick={skipToResults} className={SKIP}>
          Skip to results
        </a>
        <a
          href="#map"
          onClick={(e) => {
            e.preventDefault();
            focusId("map");
          }}
          className={SKIP}
        >
          Skip to map
        </a>

        {/* Visible over the top of the desktop panel; screen-reader only on mobile. */}
        <header className="sr-only md:not-sr-only md:pointer-events-none md:fixed md:left-3 md:top-3 md:z-nav md:w-100">
          <h1 className="px-4 py-2 text-xl font-semibold text-text">TrailBlaze</h1>
        </header>

        <main className="absolute inset-0">
          <section
            id="map"
            aria-label="Map"
            tabIndex={-1}
            className="absolute inset-0 isolate z-map"
          >
            <MapView />
          </section>
          <AppPanel isDesktop={isDesktop} />
        </main>

        {!isDesktop && <BottomNav />}
        <SignInSheet />
      </div>
    </ToastProvider>
  );
}
