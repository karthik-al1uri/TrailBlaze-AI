"use client";

import { Clock, Download, Map as MapIcon, Ruler, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import { Button, EmptyState, ErrorState, LoadingStatus, Skeleton, useToast } from "@/components/ui";
import { trailRef, type MapTrail } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import { useAppStore } from "@/store/app";
import ElevationProfile, { flattenSections } from "./ElevationProfile";
import { estimateHikingTime } from "./format";
import { pathsOf, useGeometry } from "./geometry";
import { displayGainFt, displayTime } from "./quality";
import RouteMiniMap from "./RouteMiniMap";
import { downloadGpx, loadRoute, type RouteData } from "./routeData";
import { useSessionApi } from "./sessionCache";

function Figure({ icon: Icon, label, value, hint }: { icon: typeof Ruler; label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3">
      <dt className="flex items-center gap-1 text-xs text-muted">
        <Icon className="size-4" aria-hidden="true" />
        {label}
      </dt>
      <dd className="mt-1 text-base font-semibold text-text">{value}</dd>
      {hint && <dd className="text-xs text-muted">{hint}</dd>}
    </div>
  );
}

export default function RouteTab({ trail }: { trail: MapTrail }) {
  const route = useSessionApi<RouteData>(`route:${trailRef(trail)}`, () => loadRoute(trail));
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const setSheetSnap = useAppStore((s) => s.setSheetSnap);
  const requestRouteFit = useAppStore((s) => s.requestRouteFit);
  const [downloading, setDownloading] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const geometry = useGeometry(trail); // shared with the map and the Overview: no extra call

  const notFound = route.state === "error" && route.error?.kind === "not_found";

  async function onDownload() {
    setDownloading(true);
    const res = await downloadGpx(trail);
    setDownloading(false);
    if (res.ok) toast.show(`Downloaded ${res.filename}`);
    else toast.show(res.kind === "not_found" ? COPY.routeNotFound : COPY.routeFailed);
  }

  function onShowOnMap() {
    if (!isDesktop) setSheetSnap("peek"); // drop the sheet so the map shows the route
    requestRouteFit();
  }

  const data = route.state === "ok" ? route.data : undefined;
  const hidden = trail.hidden_fields ?? [];
  const gain = hidden.includes("elevation") ? null : (displayGainFt(trail) ?? data?.gainFt ?? null);
  const distance = hidden.includes("length") ? null : (data?.distanceMi ?? null);
  const paths = geometry.state === "ok" ? pathsOf(geometry.data) : [];
  const geo = geometry.state === "ok" ? geometry.data?.trails?.[0] : undefined;
  const positions = useMemo(
    () => (data ? flattenSections(data.sections).map((p) => (Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: p.lat as number, lng: p.lng as number } : null)) : []),
    [data],
  );
  const canScrub = positions.some(Boolean);

  return (
    <div className="space-y-4 px-4 pb-2 pt-4">
      <h3 className="text-base font-semibold text-text">Route</h3>

      {(route.state === "loading" || route.state === "idle") && (
        <div aria-busy="true" className="space-y-3">
          <LoadingStatus>Loading route…</LoadingStatus>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      )}

      {notFound && <EmptyState title="No route yet" text={COPY.routeNotFound} />}

      {route.state === "error" && !notFound && (
        <ErrorState title="Couldn't load the route" message={COPY.routeFailed} onRetry={route.retry} />
      )}

      {data && (
        <>
          <dl className="grid grid-cols-3 gap-2" aria-label="Route stats">
            {distance !== null && <Figure icon={Ruler} label="Mapped route" value={`${distance.toFixed(1)} mi`} />}
            {gain !== null && gain > 0 && (
              <Figure icon={TrendingUp} label="Elevation gain" value={`${Math.round(gain).toLocaleString("en-US")} ft`} />
            )}
            {(() => {
              const t = (typeof trail.est_time_min === "number" && trail.est_time_min > 0) || hidden.includes("time") || trail.low_confidence ? displayTime(trail) : estimateHikingTime(distance, gain);
              return t ? <Figure icon={Clock} label="Estimated time" value={t} hint="from mapped route" /> : null;
            })()}
          </dl>

          {paths.length > 0 && (
            <RouteMiniMap
              name={trail.name}
              paths={paths}
              start={geo?.start}
              end={geo?.end}
              testId="route-scrub-map"
              profile={canScrub ? positions : undefined}
              activeIndex={active}
              onActiveIndex={canScrub ? setActive : undefined}
            />
          )}

          <section aria-label="Elevation profile" className="space-y-2">
            <h3 className="text-base font-semibold text-text">Elevation profile</h3>
            {data.scope !== "none" && data.minFt !== null && data.maxFt !== null ? (
              <>
                <ElevationProfile
                  sections={data.sections}
                  totalMi={data.profileMi}
                  minFt={data.minFt}
                  maxFt={data.maxFt}
                  activeIndex={active}
                  onActiveIndex={canScrub ? setActive : undefined}
                />
                {data.scope === "all" && data.sectionCount > 1 && (
                  <p className="text-xs text-muted">
                    The route has {data.sectionCount} mapped sections. Dashed lines mark the gaps between them.
                  </p>
                )}
                {data.scope === "longest" && (
                  <p role="status" className="text-xs text-muted">
                    Elevation is shown for the longest of {data.sectionCount} sections only. The elevation service didn&apos;t answer.
                  </p>
                )}
              </>
            ) : (
              <EmptyState title="No elevation data" text="We have no elevation for this route yet." className="py-4" />
            )}
          </section>
        </>
      )}

      {!notFound && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="primary" onClick={onDownload} loading={downloading} data-testid="gpx-download" className="w-full sm:flex-1">
            <Download className="size-5" aria-hidden="true" />
            Download GPX
          </Button>
          <Button variant="secondary" onClick={onShowOnMap} disabled={route.state === "error" || route.state === "loading"} data-testid="show-on-map" className="w-full sm:flex-1">
            <MapIcon className="size-5" aria-hidden="true" />
            Show on map
          </Button>
        </div>
      )}
    </div>
  );
}
