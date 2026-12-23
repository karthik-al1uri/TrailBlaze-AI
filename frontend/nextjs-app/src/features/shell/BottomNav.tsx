"use client";

import { useAppStore, type AppTab } from "@/store/app";
import { TAB_ICON, TAB_LABEL } from "./tabs";
import { useNavigateTab } from "./useNavigateTab";

export const NAV_HEIGHT = "calc(64px + env(safe-area-inset-bottom, 0px))";

/** Mobile bottom nav. Always visible, including while chatting. */
export default function BottomNav() {
  const activeTab = useAppStore((s) => s.activeTab);
  const navigate = useNavigateTab();
  return (
    <nav
      aria-label="Main"
      style={{ height: NAV_HEIGHT, paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
      className="fixed inset-x-0 bottom-0 z-nav flex border-t md:hidden border-border bg-surface"
    >
      {(Object.keys(TAB_LABEL) as AppTab[]).map((tab) => {
        const Icon = TAB_ICON[tab];
        const active = activeTab === tab;
        return (
          <button
            key={tab}
            type="button"
            data-testid={`tab-${tab}`}
            aria-current={active ? "page" : undefined}
            onClick={() => navigate(tab)}
            className={`flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 text-xs transition-colors duration-200 ${
              active ? "font-semibold text-accent" : "text-muted"
            }`}
          >
            <Icon className="size-5" aria-hidden="true" />
            {TAB_LABEL[tab]}
          </button>
        );
      })}
    </nav>
  );
}
