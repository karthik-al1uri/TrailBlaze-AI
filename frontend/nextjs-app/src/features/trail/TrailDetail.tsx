"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import ErrorBoundary from "@/components/ErrorBoundary";
import ReportProblem from "@/features/feedback/ReportProblem";
import { LoadingStatus, Skeleton, Tabs } from "@/components/ui";
import { trailRef, type MapTrail } from "@/lib/api";
import DetailHeader from "./DetailHeader";
import OverviewTab from "./OverviewTab";
import { useTrailRecord } from "./useTrailRecord";

const tabLoading = () => (
  <div className="space-y-3 p-4">
    <LoadingStatus>Loading…</LoadingStatus>
    <Skeleton className="h-24 w-full" />
    <Skeleton className="h-24 w-full" />
  </div>
);
const RouteTab = dynamic(() => import("./RouteTab"), { ssr: false, loading: tabLoading });
const ConditionsTab = dynamic(() => import("./ConditionsTab"), { ssr: false, loading: tabLoading });
const ReviewsTab = dynamic(() => import("./ReviewsTab"), { ssr: false, loading: tabLoading });

type DetailTab = "overview" | "route" | "conditions" | "reviews";
const TABS: { id: DetailTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "route", label: "Route" },
  { id: "conditions", label: "Conditions" },
  { id: "reviews", label: "Reviews" },
];

export interface TrailDetailProps {
  trail: MapTrail;
  onClose: () => void;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onShare: () => void;
  onCompare: () => void;
  isComparing: boolean;
}

/**
 * The trail detail: header plus four tabs. A tab's component mounts (and so loads its data) the
 * first time it is shown, then stays mounted, hidden, so its scroll position and forms survive.
 * Data is cached per trail for the session (sessionCache).
 */
export default function TrailDetail({ trail: selected, onClose, isFavorite, onToggleFavorite, onShare, onCompare, isComparing }: TrailDetailProps) {
  const { trail, loading } = useTrailRecord(selected);
  const [active, setActive] = useState<DetailTab>("overview");
  const [reporting, setReporting] = useState(false);
  const [visited, setVisited] = useState<Set<DetailTab>>(() => new Set<DetailTab>(["overview"]));
  const prefix = `detail-${trailRef(trail).replace(/[^A-Za-z0-9_-]/g, "_")}`;

  function show(id: string) {
    const tab = id as DetailTab;
    setActive(tab);
    setVisited((v) => (v.has(tab) ? v : new Set(v).add(tab)));
  }

  const panel = (id: DetailTab, node: React.ReactNode) =>
    visited.has(id) && (
      <div
        key={id}
        role="tabpanel"
        id={`${prefix}-panel-${id}`}
        aria-labelledby={`${prefix}-tab-${id}`}
        hidden={active !== id}
        tabIndex={0}
        data-testid={`detail-panel-${id}`}
      >
        <ErrorBoundary action="retry">{node}</ErrorBoundary>
      </div>
    );

  return (
    <div data-testid="trail-detail" className="flex h-full w-full flex-col bg-surface text-text">
      <DetailHeader
        trail={trail}
        isFavorite={isFavorite}
        isComparing={isComparing}
        onBack={onClose}
        onToggleFavorite={onToggleFavorite}
        onShare={onShare}
        onCompare={onCompare}
        onReport={() => setReporting(true)}
      />
      <Tabs idPrefix={prefix} testIdPrefix="detail-tab" tabs={TABS} value={active} onValueChange={show} label="Trail sections" className="shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {panel("overview", <OverviewTab trail={trail} recordLoading={loading} />)}
        {panel("route", <RouteTab trail={trail} />)}
        {panel("conditions", <ConditionsTab trail={trail} />)}
        {panel("reviews", <ReviewsTab trail={trail} />)}
      </div>
      <ReportProblem open={reporting} onClose={() => setReporting(false)} trailId={trail.trail_id ?? undefined} />
    </div>
  );
}
