"use client";

import { Clock, Download, Map as MapIcon, Ruler, TrendingUp } from "lucide-react";
import { useState } from "react";
import { Button, EmptyState, ErrorState, LoadingStatus, Skeleton, useToast } from "@/components/ui";
import { trailRef, type MapTrail } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import { useAppStore } from "@/store/app";
import ElevationProfile from "./ElevationProfile";
import { estimateHikingTime } from "./format";
import { downloadGpx, loadRoute, type RouteData } from "./routeData";
import { useSessionApi } from "./sessionCache";

/** The mapped route and the catalog length disagree when they differ by more than this share of the listed length. */
export const LENGTH_MISMATCH = 0.25;

export function lengthsDiffer(mapped: number | null | undefined, listed: number | null | undefined): boolean {
  if (typeof mapped !== "number" || typeof listed !== "number" || !(mapped > 0) || !(listed > 0)) return false;
  return Math.abs(mapped - listed) / listed > LENGTH_MISMATCH;
}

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
  const gain = data?.gainFt ?? trail.elevation_gain_ft ?? null;
  const distance = data?.distanceMi ?? null;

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
            <Figure icon={Ruler} label="Mapped route" value={`${data.distanceMi.toFixed(1)} mi`} />
            {gain !== null && gain > 0 && (
              <Figure icon={TrendingUp} label="Elevation gain" value={`${Math.round(gain).toLocaleString("en-US")} ft`} />
            )}
            {(() => {
              const t = estimateHikingTime(distance, gain);
              return t ? <Figure icon={Clock} label="Estimated time" value={t} hint="from mapped route" /> : null;
            })()}
          </dl>

          {lengthsDiffer(data.distanceMi, trail.length_miles) && (
            <p data-testid="length-note" className="text-xs text-muted">
              The mapped route ({data.distanceMi.toFixed(1)} mi) differs from the listed length ({(trail.length_miles as number).toFixed(1)} mi).
              It may combine nearby sections with the same name.
            </p>
          )}

          <section aria-label="Elevation profile" className="space-y-2">
            <h3 className="text-base font-semibold text-text">Elevation profile</h3>
            {data.scope !== "none" && data.minFt !== null && data.maxFt !== null ? (
              <>
                <ElevationProfile sections={data.sections} totalMi={data.profileMi} minFt={data.minFt} maxFt={data.maxFt} />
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
