import { apiError, apiFetch, type ApiResult } from "@/lib/apiFetch";
import { fetchGpxData, type GpxDataResponse, type TrailRefLike } from "@/lib/api";
import { safeFileName } from "./format";

type LngLat = [number, number];

export interface ProfilePoint {
  /** Miles from the start of the route, counted along the mapped sections only (gaps add nothing). */
  d: number;
  /** Feet. */
  e: number;
  /** Where the point is, when known (the scrub dot on the map needs it). */
  lat?: number;
  lng?: number;
}

export interface ProfileSection {
  points: ProfilePoint[];
}

export interface RouteData {
  distanceMi: number;
  sections: ProfileSection[];
  /** Miles covered by the sections: the x-axis length. */
  profileMi: number;
  /** "all" = every mapped section; "longest" = the backend profile (longest section only). */
  scope: "all" | "longest" | "none";
  gainFt: number | null;
  minFt: number | null;
  maxFt: number | null;
  sectionCount: number;
}

const EARTH_MI = 3958.8;
const MAX_ELEVATION_POINTS = 90; // Open-Meteo accepts up to 100 coordinates per request
const MIN_SECTION_MI = 0.01;

function haversineMi(a: LngLat, b: LngLat): number {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

function lengthMi(path: LngLat[]): number {
  let t = 0;
  for (let i = 1; i < path.length; i++) t += haversineMi(path[i - 1], path[i]);
  return t;
}

/** One [lng, lat][] per <trkseg>, in file order. */
export function parseGpxPaths(gpx: string): LngLat[][] {
  const paths: LngLat[][] = [];
  const seg = /<trkseg>([\s\S]*?)<\/trkseg>/g;
  let m: RegExpExecArray | null;
  while ((m = seg.exec(gpx))) {
    const pts: LngLat[] = [];
    const pt = /<trkpt\s+lat="([-\d.]+)"\s+lon="([-\d.]+)"/g;
    let p: RegExpExecArray | null;
    while ((p = pt.exec(m[1]))) pts.push([parseFloat(p[2]), parseFloat(p[1])]);
    if (pts.length > 0) paths.push(pts);
  }
  return paths;
}

/** n evenly spaced points along a path, each with its distance from the path's start. */
function sampleAlong(path: LngLat[], n: number): { lng: number; lat: number; d: number }[] {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + haversineMi(path[i - 1], path[i]));
  const total = cum[cum.length - 1];
  const out: { lng: number; lat: number; d: number }[] = [];
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const target = n > 1 ? (i * total) / (n - 1) : 0;
    while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
    const span = cum[seg + 1] - cum[seg];
    const f = span > 0 ? (target - cum[seg]) / span : 0;
    out.push({
      lng: path[seg][0] + f * (path[seg + 1][0] - path[seg][0]),
      lat: path[seg][1] + f * (path[seg + 1][1] - path[seg][1]),
      d: target,
    });
  }
  return out;
}

/** Elevations (feet) from Open-Meteo for the sampled points, or null when the service fails. */
async function fetchElevationsFt(points: { lat: number; lng: number }[]): Promise<number[] | null> {
  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(5)).join(","),
    longitude: points.map((p) => p.lng.toFixed(5)).join(","),
  });
  const r = await apiFetch<{ elevation?: (number | null)[] }>(`https://api.open-meteo.com/v1/elevation?${params}`, {
    timeoutMs: 8000,
  });
  if (r.status === "error") return null;
  const el = r.data?.elevation;
  if (!Array.isArray(el) || el.length !== points.length || el.some((v) => typeof v !== "number" || !Number.isFinite(v))) {
    return null;
  }
  return (el as number[]).map((m) => Math.round(m * 3.28084));
}

/**
 * Elevation profile across every mapped section, in order. Sections are separate polylines on the
 * x-axis (gaps between them are not counted), so the axis length equals the route distance.
 */
async function profileAllSections(paths: LngLat[][]): Promise<{ sections: ProfileSection[]; profileMi: number } | null> {
  let usable = paths
    .map((p, i) => ({ p, i, len: lengthMi(p) }))
    .filter((s) => s.p.length >= 2 && s.len >= MIN_SECTION_MI);
  if (usable.length === 0) return null;
  const maxSections = Math.floor(MAX_ELEVATION_POINTS / 2);
  if (usable.length > maxSections) {
    // Keep the longest sections, restored to file order.
    usable = [...usable].sort((a, b) => b.len - a.len).slice(0, maxSections).sort((a, b) => a.i - b.i);
  }
  const total = usable.reduce((t, s) => t + s.len, 0);
  const spare = MAX_ELEVATION_POINTS - usable.length * 2;
  const counts = usable.map((s) => 2 + Math.floor((spare * s.len) / total));

  const sampled = usable.map((s, k) => sampleAlong(s.p, counts[k]));
  const elev = await fetchElevationsFt(sampled.flat());
  if (!elev) return null;

  const sections: ProfileSection[] = [];
  let offset = 0;
  let idx = 0;
  usable.forEach((s, k) => {
    const pts: ProfilePoint[] = sampled[k].map((pt) => ({ d: offset + pt.d, e: elev[idx++], lat: pt.lat, lng: pt.lng }));
    sections.push({ points: pts });
    offset += s.len;
  });
  return { sections, profileMi: offset };
}

export function gainOf(sections: ProfileSection[]): number {
  let gain = 0;
  for (const s of sections) {
    for (let i = 1; i < s.points.length; i++) gain += Math.max(0, s.points[i].e - s.points[i - 1].e);
  }
  return Math.round(gain);
}

/** gpx-data (one backend call) plus an all-sections elevation profile. */
export async function loadRoute(trail: TrailRefLike & { hidden_fields?: string[] }): Promise<ApiResult<RouteData>> {
  const res = await fetchGpxData(trail);
  if (res.status === "error") return res;
  const data: GpxDataResponse = res.data;
  const paths = parseGpxPaths(data.gpx ?? "");
  if (paths.length === 0) return apiError("not_found");
  const distanceMi = data.stats?.distance_mi ?? paths.reduce((t, p) => t + lengthMi(p), 0);

  // Elevation the API flagged as untrustworthy (a route far shorter than the real trail): no chart at all.
  if (trail.hidden_fields?.includes("elevation")) {
    return {
      status: "ok",
      data: { distanceMi, sections: [], profileMi: 0, scope: "none", gainFt: null, minFt: null, maxFt: null, sectionCount: paths.length },
    };
  }

  // The precomputed profile (30 to 200 points along the cleaned route, each with lat/lng): no browser elevation call.
  const stored = (data.elevation_profile ?? []).filter((p) => Number.isFinite(p.distance_mi) && Number.isFinite(p.elev_ft));
  if (stored.length >= 2 && stored.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))) {
    const points: ProfilePoint[] = stored.map((p) => ({ d: p.distance_mi, e: p.elev_ft, lat: p.lat, lng: p.lng }));
    const els = points.map((p) => p.e);
    return {
      status: "ok",
      data: {
        distanceMi,
        sections: [{ points }],
        profileMi: points[points.length - 1].d,
        scope: "all",
        gainFt: data.stats?.elevation_gain_ft ?? gainOf([{ points }]),
        minFt: Math.min(...els),
        maxFt: Math.max(...els),
        sectionCount: 1,
      },
    };
  }

  const all = await profileAllSections(paths);
  if (all) {
    const els = all.sections.flatMap((s) => s.points.map((p) => p.e));
    return {
      status: "ok",
      data: {
        distanceMi,
        sections: all.sections,
        profileMi: all.profileMi,
        scope: "all",
        gainFt: gainOf(all.sections),
        minFt: Math.min(...els),
        maxFt: Math.max(...els),
        sectionCount: all.sections.length,
      },
    };
  }

  // The elevation service failed: fall back to the backend's profile, which covers the longest section only.
  const prof = (data.elevation_profile ?? []).map((p) => ({ d: p.distance_mi, e: p.elev_ft }));
  if (prof.length >= 2) {
    return {
      status: "ok",
      data: {
        distanceMi,
        sections: [{ points: prof }],
        profileMi: prof[prof.length - 1].d,
        scope: "longest",
        gainFt: data.stats?.elevation_gain_ft ?? gainOf([{ points: prof }]),
        minFt: data.stats?.min_elevation_ft ?? null,
        maxFt: data.stats?.max_elevation_ft ?? null,
        sectionCount: paths.length,
      },
    };
  }
  return {
    status: "ok",
    data: { distanceMi, sections: [], profileMi: 0, scope: "none", gainFt: null, minFt: null, maxFt: null, sectionCount: paths.length },
  };
}

export type GpxDownloadResult = { ok: true; filename: string } | { ok: false; kind: "not_found" | "failed" };

/** Download /api/geometry/gpx for a trail (one <trkseg> per mapped section) as `<Trail_name>.gpx`. */
export async function downloadGpx(trail: TrailRefLike): Promise<GpxDownloadResult> {
  const params = new URLSearchParams(trail.trail_id ? { id: trail.trail_id } : { names: trail.name });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(`/api/geometry/gpx?${params}`, { signal: controller.signal });
    if (res.status === 404) return { ok: false, kind: "not_found" };
    if (!res.ok) return { ok: false, kind: "failed" };
    const blob = await res.blob();
    const filename = safeFileName(trail.name, "gpx");
    const url = URL.createObjectURL(new Blob([blob], { type: "application/gpx+xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { ok: true, filename };
  } catch {
    return { ok: false, kind: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
