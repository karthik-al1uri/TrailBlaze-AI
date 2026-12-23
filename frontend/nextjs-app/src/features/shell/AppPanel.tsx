"use client";

import dynamic from "next/dynamic";
import { Sheet, Tabs } from "@/components/ui";
import { useIsClient } from "@/components/ui/useIsClient";
import ExploreTab from "@/features/explore/ExploreTab";
import DetailPanel from "@/features/trail/DetailPanel";
import { useAppStore, type AppTab } from "@/store/app";
import AppVersion from "./AppVersion";
import { TAB_ITEMS, TAB_LABEL } from "./tabs";
import { useNavigateTab } from "./useNavigateTab";

const bodyLoading = () => <p role="status" className="p-4 text-sm text-muted">Loading…</p>;
const SavedTab = dynamic(() => import("@/features/saved/SavedTab"), { ssr: false, loading: bodyLoading });
const AskTab = dynamic(() => import("@/features/ask/AskTab"), { ssr: false, loading: bodyLoading });
const MeTab = dynamic(() => import("@/features/me/MeTab"), { ssr: false, loading: bodyLoading });

/**
 * The one panel: a left panel on desktop, a bottom sheet on mobile. The same tab
 * bodies render in both. On desktop the tab strip sits at the top of the panel;
 * on mobile the bottom nav (AppShell) does that job.
 */
export default function AppPanel({ isDesktop }: { isDesktop: boolean }) {
  const activeTab = useAppStore((s) => s.activeTab);
  const sheetSnap = useAppStore((s) => s.sheetSnap);
  const setSheetSnap = useAppStore((s) => s.setSheetSnap);
  const hasDetail = useAppStore((s) => !!s.selectedTrail || !!s.detailPending);
  const navigate = useNavigateTab();
  // Before hydration isDesktop is false on the server; show the desktop chrome then and let CSS
  // (max-md:hidden) hide it on small screens, so desktop never paints without it.
  const hydrated = useIsClient();
  const showDesktopChrome = !hydrated || isDesktop;

  const body: Record<AppTab, React.ReactNode> = {
    explore: <ExploreTab />,
    saved: <SavedTab />,
    ask: <AskTab />,
    me: <MeTab />,
  };

  return (
    <Sheet snap={sheetSnap} onSnapChange={setSheetSnap} label={TAB_LABEL[activeTab]} data-testid="app-panel">
      <div className="flex h-full flex-col">
        {showDesktopChrome && (
          <>
            {/* Room for the h1 (the header is positioned over this strip). */}
            <div aria-hidden="true" className="h-12 shrink-0 max-md:hidden" />
            <nav aria-label="Main" className="shrink-0 max-md:hidden">
              <Tabs
                idPrefix="app"
                tabs={TAB_ITEMS}
                value={activeTab}
                onValueChange={(id) => navigate(id as AppTab)}
                label="App sections"
              />
            </nav>
          </>
        )}
        <div
          role="tabpanel"
          id={`app-panel-${activeTab}`}
          aria-labelledby={`app-tab-${activeTab}`}
          tabIndex={-1}
          className="relative min-h-0 flex-1 overflow-hidden"
        >
          {/* Kept mounted under the detail so Back returns to the same scroll position. */}
          <div key={activeTab} inert={hasDetail} className="tab-fade h-full">
            {body[activeTab]}
          </div>
          <DetailPanel />
        </div>
        {showDesktopChrome && (
          <footer className="shrink-0 border-t border-border px-4 py-1.5 max-md:hidden">
            <AppVersion />
          </footer>
        )}
      </div>
    </Sheet>
  );
}
