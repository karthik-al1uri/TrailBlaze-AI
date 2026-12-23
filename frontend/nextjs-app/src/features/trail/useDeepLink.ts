"use client";

import { useEffect } from "react";
import { fetchTrailById, looksLikeTrailId, trailRef } from "@/lib/api";
import { APP_TABS, useAppStore, type AppTab } from "@/store/app";

function readUrl(): { trail: string | null; tab: AppTab | null } {
  const p = new URLSearchParams(window.location.search);
  const tab = p.get("tab");
  return {
    trail: p.get("trail"),
    tab: tab && tab !== "explore" && (APP_TABS as string[]).includes(tab) ? (tab as AppTab) : null,
  };
}

function buildUrl(tab: AppTab | null, trail: string | null): string {
  const p = new URLSearchParams();
  if (tab && tab !== "explore") p.set("tab", tab);
  if (trail) p.set("trail", trail);
  const qs = p.toString();
  return `${window.location.pathname}${qs ? `?${qs}` : ""}`;
}

/** Open the detail for a ?trail= value: a trail_id (or old alias) is fetched in full, a name waits for the list. */
export function resolveTrailParam(param: string): void {
  const store = useAppStore.getState();
  store.setDetailPending(param);
  if (!looksLikeTrailId(param)) return; // names resolve in the effect below once trails load
  fetchTrailById(param).then((res) => {
    const s = useAppStore.getState();
    if (s.detailPending !== param) return; // user moved on
    if (res.status === "error") {
      // Only a real "not found" says the link is old; offline, server and unavailable get their own copy and Retry.
      if (res.kind === "not_found") s.setDetailPending(param, true);
      else s.setDetailError(param, { kind: res.kind, message: res.message });
      return;
    }
    const t = res.data;
    if (t.resolved_from && t.trail_id) {
      // Old alias: rewrite the URL and any saved favorite to the current id.
      s.renameFavorite(param, t.trail_id);
      window.history.replaceState(window.history.state, "", buildUrl(readUrl().tab, t.trail_id));
    }
    s.selectTrail(t);
  });
}

/**
 * Mount once. Keeps the URL and the store in step:
 * ?trail=<id|alias|name> opens the detail (pushState, so Back closes it),
 * ?tab=saved|ask|me selects a tab (replaceState).
 */
export function useDeepLink(): void {
  useEffect(() => {
    let popping = false;

    const initial = readUrl();
    if (initial.tab) useAppStore.getState().setActiveTab(initial.tab);
    if (initial.trail) resolveTrailParam(initial.trail);

    const onPop = () => {
      popping = true;
      const { trail } = readUrl();
      const s = useAppStore.getState();
      if (trail) {
        if (!s.selectedTrail || trailRef(s.selectedTrail) !== trail) resolveTrailParam(trail);
      } else {
        s.closeTrail();
      }
      popping = false;
    };
    window.addEventListener("popstate", onPop);

    const unsub = useAppStore.subscribe((s, prev) => {
      if (popping) return;
      const urlTrail = readUrl().trail;

      if (s.activeTab !== prev.activeTab) {
        window.history.replaceState(window.history.state, "", buildUrl(s.activeTab, urlTrail));
      }

      const ref = s.selectedTrail ? trailRef(s.selectedTrail) : null;
      const prevRef = prev.selectedTrail ? trailRef(prev.selectedTrail) : null;
      if (ref === prevRef) return;
      if (ref) {
        if (ref !== urlTrail) window.history.pushState({ tbTrail: true }, "", buildUrl(s.activeTab, ref));
      } else if (prevRef && urlTrail && !s.detailPending) {
        if (window.history.state?.tbTrail) window.history.back();
        else window.history.replaceState(null, "", buildUrl(s.activeTab, null));
      }
    });

    return () => {
      window.removeEventListener("popstate", onPop);
      unsub();
    };
  }, []);

  // ?trail=<name>: wait for the list, then open the match (or the not-found state).
  const pending = useAppStore((s) => s.detailPending);
  const missing = useAppStore((s) => s.detailMissing);
  const trails = useAppStore((s) => s.trails);
  const load = useAppStore((s) => s.trailsLoad.state);
  useEffect(() => {
    if (!pending || missing || looksLikeTrailId(pending) || load === "loading") return;
    if (load === "error" && trails.length === 0) {
      // The list itself failed: we can't tell whether the name exists.
      const { message, kind } = useAppStore.getState().trailsLoad;
      useAppStore.getState().setDetailError(pending, { kind: kind ?? "server", message: message ?? "" });
      return;
    }
    const found = trails.find((t) => t.name.toLowerCase() === pending.toLowerCase());
    const s = useAppStore.getState();
    if (found?.trail_id) {
      window.history.replaceState(window.history.state, "", buildUrl(readUrl().tab, found.trail_id));
    }
    if (!found) {
      // Unknown link: say so. Name-only stubs are only for trails named in chat answers.
      s.setDetailPending(pending, true);
      return;
    }
    s.selectTrail(found);
  }, [pending, missing, trails, load]);
}
