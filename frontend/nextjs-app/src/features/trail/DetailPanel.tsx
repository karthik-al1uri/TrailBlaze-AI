"use client";

import dynamic from "next/dynamic";
import { ArrowLeft } from "lucide-react";
import { EmptyState, ErrorState, IconButton, LoadingStatus, Skeleton, useToast } from "@/components/ui";
import { looksLikeTrailId, trailRef } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { resolveTrailParam } from "./useDeepLink";
import { useAppStore } from "@/store/app";

const TrailDetail = dynamic(() => import("./TrailDetail"), {
  ssr: false,
  loading: () => <Skeleton className="m-4 h-40" />,
});

function BackBar({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex items-center border-b border-border px-1">
      <IconButton aria-label="Back" onClick={onBack} data-testid="detail-back">
        <ArrowLeft className="size-5" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

/** Trail detail slide-over. Covers the tab content inside the panel or sheet. */
export default function DetailPanel() {
  const selected = useAppStore((s) => s.selectedTrail);
  const pending = useAppStore((s) => s.detailPending);
  const missing = useAppStore((s) => s.detailMissing);
  const failure = useAppStore((s) => s.detailError);
  const favorites = useAppStore((s) => s.favorites);
  const compare = useAppStore((s) => s.compareTrails);
  const closeTrail = useAppStore((s) => s.closeTrail);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const toggleCompare = useAppStore((s) => s.toggleCompare);
  const toast = useToast();

  if (!selected && !pending) return null;

  return (
    <div id="detail-panel" tabIndex={-1} data-testid="detail-panel" className="slide-over absolute inset-0 flex flex-col bg-surface">
      {selected ? (
        <TrailDetail
          key={trailRef(selected)}
          trail={selected}
          onClose={closeTrail}
          isFavorite={favorites.includes(trailRef(selected)) || favorites.includes(selected.name)}
          onToggleFavorite={() => toggleFavorite(trailRef(selected), selected.name)}
          onShare={() => {
            const url = `${window.location.origin}${window.location.pathname}?trail=${encodeURIComponent(trailRef(selected))}`;
            navigator.clipboard.writeText(url).then(
              () => toast.show("Link copied"),
              () => toast.show("Couldn't copy the link"),
            );
          }}
          onCompare={() => {
            const added = toggleCompare(selected);
            toast.show(added ? "Added to compare. See it in Saved." : "Already in compare, or the list is full.");
          }}
          isComparing={compare.some((t) => trailRef(t) === trailRef(selected))}
        />
      ) : (
        <>
          <BackBar onBack={closeTrail} />
          {failure ? (
            <ErrorState
              headingLevel={2}
              title={failure.kind === "offline" ? COPY.offlineTitle : "Couldn't open that trail"}
              message={failure.message}
              onRetry={() => {
                if (!pending) return;
                if (looksLikeTrailId(pending)) resolveTrailParam(pending);
                else useAppStore.getState().retryTrails?.();
              }}
            />
          ) : missing ? (
            <EmptyState
              headingLevel={2}
              title="We couldn't find that trail"
              text="The link may be old. Go back to browse all trails."
            />
          ) : (
            <div className="space-y-3 p-4">
              <LoadingStatus>Loading trail…</LoadingStatus>
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-4 w-full" />
            </div>
          )}
        </>
      )}
    </div>
  );
}
