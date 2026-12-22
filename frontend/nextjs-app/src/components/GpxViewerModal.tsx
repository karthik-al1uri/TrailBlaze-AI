"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Mountain, Ruler, TrendingUp, TrendingDown, MapPin, Loader2 } from "lucide-react";
import L from "leaflet";
import {
  fetchGpxData,
  type TrailRefLike,
  isNotFound,
  type GpxDataResponse,
  type GpxElevationPoint,
} from "@/lib/api";

interface GpxViewerModalProps {
  trail: TrailRefLike;
  onClose: () => void;
}

/** One [lat, lng][] array per <trkseg>; a GPX with no segments is parsed as a single path. */
function parseGpxSegments(gpxXml: string): [number, number][][] {
  const trkptRegex = /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"/g;
  const parsePoints = (xml: string): [number, number][] => {
    const points: [number, number][] = [];
    let match;
    trkptRegex.lastIndex = 0;
    while ((match = trkptRegex.exec(xml)) !== null) {
      const lat = parseFloat(match[1]);
      const lng = parseFloat(match[2]);
      if (!isNaN(lat) && !isNaN(lng)) points.push([lat, lng]);
    }
    return points;
  };
  const segs: [number, number][][] = [];
  const segRegex = /<trkseg[^>]*>([\s\S]*?)<\/trkseg>/g;
  let m;
  while ((m = segRegex.exec(gpxXml)) !== null) {
    const pts = parsePoints(m[1]);
    if (pts.length) segs.push(pts);
  }
  if (segs.length) return segs;
  const all = parsePoints(gpxXml);
  return all.length ? [all] : [];
}

export default function GpxViewerModal({ trail, onClose }: GpxViewerModalProps) {
  const trailName = trail.name;
  const refKey = trail.trail_id ?? trail.name;
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [data, setData] = useState<GpxDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchGpxData(trail)
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          isNotFound(err)
            ? { message: "No mapped route is available for this trail yet.", retryable: false }
            : { message: "Couldn't load the route. The route service may be busy.", retryable: true }
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [refKey, attempt]);

  useEffect(() => {
    if (!data || !mapContainer.current) return;
    if (mapRef.current) return;

    const segments = parseGpxSegments(data.gpx)
      .map((seg) => seg.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b)))
      .filter((seg) => seg.length >= 2);
    if (segments.length === 0) return;
    const points = segments.reduce((a, b) => (b.length > a.length ? b : a));

    const m = L.map(mapContainer.current, {
      zoomControl: true,
      scrollWheelZoom: true,
      attributionControl: false,
    });

    L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
      maxZoom: 17,
    }).addTo(m);

    // Give the map a view before adding vector layers (Leaflet clips them to the view).
    const bounds = L.latLngBounds(segments.flat());
    if (bounds.isValid()) {
      m.fitBounds(bounds, { padding: [30, 30], maxZoom: 15 });
    } else {
      m.setView(points[0], 13);
    }

    const group = L.featureGroup().addTo(m);
    segments.forEach((seg) => {
      L.polyline(seg, {
        color: "white",
        weight: 8,
        opacity: 0.4,
      }).addTo(m);
      L.polyline(seg, {
        color: "#10b981",
        weight: 4,
        opacity: 0.9,
        lineCap: "round",
        lineJoin: "round",
      }).addTo(group);
    });

    // Start marker (longest segment)
    L.circleMarker(points[0], {
      radius: 7,
      color: "#10b981",
      fillColor: "white",
      fillOpacity: 1,
      weight: 3,
    })
      .bindTooltip("Start", { permanent: false, direction: "top" })
      .addTo(m);

    // End marker
    if (points.length > 1) {
      L.circleMarker(points[points.length - 1], {
        radius: 7,
        color: "white",
        fillColor: "#10b981",
        fillOpacity: 1,
        weight: 3,
      })
        .bindTooltip("End", { permanent: false, direction: "top" })
        .addTo(m);
    }

    mapRef.current = m;

    return () => {
      m.remove();
      mapRef.current = null;
    };
  }, [data]);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const stats = data?.stats;
  const profile = data?.elevation_profile ?? [];

  // Rendered on document.body: inside the detail panel the modal was stacked
  // under the main map (audit H2), hiding its loading and error states.
  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Route for ${trailName}`}
    >
      <div className="relative bg-gray-900 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto flex flex-col">
        {/* Header */}
        <div className="sticky top-0 z-10 bg-gray-900 border-b border-gray-700 px-5 py-3.5 flex items-center justify-between rounded-t-2xl">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-white truncate">{trailName}</h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-gray-700 transition-colors"
            aria-label="Close GPX viewer"
          >
            <X className="w-4 h-4 text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 p-4 space-y-4">
          {loading && (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-6 h-6 text-emerald-400 animate-spin" />
              <span className="ml-2 text-sm text-gray-400">Loading route...</span>
            </div>
          )}

          {error && (
            <div className="text-center py-16" role="alert">
              <p className={`text-sm ${error.retryable ? "text-red-400" : "text-gray-400"}`}>
                {error.message}
              </p>
              {error.retryable && (
                <button
                  onClick={() => setAttempt((a) => a + 1)}
                  className="mt-3 px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-sm text-white transition-colors"
                >
                  Try again
                </button>
              )}
            </div>
          )}

          {data && (
            <>
              {/* Map */}
              <div
                ref={mapContainer}
                className="w-full h-64 sm:h-80 rounded-xl overflow-hidden border border-gray-700"
              />

              {/* Stats grid */}
              {stats && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <StatCard
                    icon={<Ruler className="w-3.5 h-3.5 text-blue-400" />}
                    label="Distance"
                    value={`${stats.distance_mi} mi`}
                  />
                  <StatCard
                    icon={<TrendingUp className="w-3.5 h-3.5 text-emerald-400" />}
                    label="Elev. Gain"
                    value={`${stats.elevation_gain_ft.toLocaleString()} ft`}
                  />
                  <StatCard
                    icon={<TrendingDown className="w-3.5 h-3.5 text-orange-400" />}
                    label="Elev. Loss"
                    value={`${stats.elevation_loss_ft.toLocaleString()} ft`}
                  />
                  {stats.max_elevation_ft != null && (
                    <StatCard
                      icon={<Mountain className="w-3.5 h-3.5 text-purple-400" />}
                      label="Max Elev."
                      value={`${stats.max_elevation_ft.toLocaleString()} ft`}
                    />
                  )}
                  {stats.min_elevation_ft != null && (
                    <StatCard
                      icon={<Mountain className="w-3.5 h-3.5 text-gray-400" />}
                      label="Min Elev."
                      value={`${stats.min_elevation_ft.toLocaleString()} ft`}
                    />
                  )}
                  <StatCard
                    icon={<MapPin className="w-3.5 h-3.5 text-amber-400" />}
                    label="Waypoints"
                    value={stats.waypoint_count.toLocaleString()}
                  />
                </div>
              )}

              {/* Elevation profile chart */}
              {profile.length > 1 && (
                <div>
                  <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-2">
                    Elevation Profile
                  </p>
                  <ElevationChart profile={profile} />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}

function StatCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="bg-gray-800 rounded-lg px-3 py-2.5 flex items-center gap-2.5">
      {icon}
      <div>
        <p className="text-[10px] text-gray-400">{label}</p>
        <p className="text-xs font-semibold text-white">{value}</p>
      </div>
    </div>
  );
}

function ElevationChart({ profile }: { profile: GpxElevationPoint[] }) {
  if (profile.length < 2) return null;

  const width = 500;
  const height = 120;
  const padL = 45;
  const padR = 10;
  const padT = 10;
  const padB = 25;
  const chartW = width - padL - padR;
  const chartH = height - padT - padB;

  const minD = profile[0].distance_mi;
  const maxD = profile[profile.length - 1].distance_mi;
  const minE = Math.min(...profile.map((p) => p.elev_ft));
  const maxE = Math.max(...profile.map((p) => p.elev_ft));
  const eRange = maxE - minE || 1;
  const dRange = maxD - minD || 1;

  const toX = (d: number) => padL + ((d - minD) / dRange) * chartW;
  const toY = (e: number) => padT + chartH - ((e - minE) / eRange) * chartH;

  const linePath = profile
    .map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.distance_mi).toFixed(1)},${toY(p.elev_ft).toFixed(1)}`)
    .join(" ");

  const areaPath =
    linePath +
    ` L${toX(profile[profile.length - 1].distance_mi).toFixed(1)},${(padT + chartH).toFixed(1)}` +
    ` L${toX(profile[0].distance_mi).toFixed(1)},${(padT + chartH).toFixed(1)} Z`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="gpx-elev-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
          <stop offset="100%" stopColor="#10b981" stopOpacity="0.05" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill="url(#gpx-elev-grad)" />
      <path d={linePath} fill="none" stroke="#10b981" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {/* Y-axis labels */}
      <text x={padL - 4} y={padT + 4} textAnchor="end" className="fill-gray-400" fontSize="9">
        {Math.round(maxE).toLocaleString()}
      </text>
      <text x={padL - 4} y={padT + chartH} textAnchor="end" className="fill-gray-400" fontSize="9">
        {Math.round(minE).toLocaleString()}
      </text>
      {/* X-axis labels */}
      <text x={padL} y={height - 4} textAnchor="start" className="fill-gray-400" fontSize="9">
        0 mi
      </text>
      <text x={padL + chartW} y={height - 4} textAnchor="end" className="fill-gray-400" fontSize="9">
        {maxD.toFixed(1)} mi
      </text>
    </svg>
  );
}
