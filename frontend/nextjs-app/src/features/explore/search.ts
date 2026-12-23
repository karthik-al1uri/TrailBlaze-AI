import type { MapTrail } from "@/lib/api";
import { filterByDrive } from "./filters";
import { locate } from "./locate";
import type { RegionCard } from "./regions";
import {
  emptyParsed,
  evaluate,
  hasRealPoint,
  inRegion,
  suggestNearby,
  topTrails,
  type Outcome,
} from "@/lib/search/engine";
import type { Bounds } from "@/lib/search/geo";
import { parseQuery, queryText, withoutTag, type ParsedQuery } from "@/lib/search/parse";
import { loadPlaceIndex } from "@/lib/search/places";
import { useAppStore } from "@/store/app";

// The search controller: turns typed text, chips, cards and map taps into one outcome in the store.
// The pure rules live in lib/search; this file only wires them to the page.

const st = () => useAppStore.getState();
let seq = 0;

/** Resolves when the trail list is there (or it failed: the page shows that state itself). */
function trailsReady(): Promise<void> {
  const s = st();
  if (s.trails.length > 0 || s.trailsLoad.state === "error") return Promise.resolve();
  return new Promise((resolve) => {
    const unsub = useAppStore.subscribe((n) => {
      if (n.trails.length > 0 || n.trailsLoad.state === "error") {
        unsub();
        resolve();
      }
    });
  });
}

/** Shows an outcome, then loads its suggestions after it (never before, never blocking it). */
function show(outcome: Outcome | null, text?: string) {
  const s = st();
  const isDrive = outcome?.kind === "list" && outcome.scope === "drive";
  if (!isDrive && s.drive.polygon) s.clearDrive();
  s.setOutcome(outcome, text);
  if (!outcome) return;
  const wantsSuggestions = outcome.kind === "trail" || (outcome.kind === "none" && !outcome.reason);
  if (!wantsSuggestions) return;
  st().setSuggestions({ state: "loading", trails: [] });
  setTimeout(() => {
    if (st().outcome !== outcome) return; // a newer search replaced it
    const trails = st().trails;
    const list = outcome.kind === "trail" ? suggestNearby(outcome.trail, trails) : topTrails(trails, 6);
    st().setSuggestions({ state: "ready", trails: list });
  }, 0);
}

/** Runs the text in the search box. Empty text goes back to the home. */
export async function submitSearch(raw: string): Promise<void> {
  const id = ++seq;
  const text = raw.trim();
  st().setExploreText(raw);
  if (!text) {
    show(null, "");
    return;
  }
  st().setSearching(true);
  let index;
  try {
    [index] = await Promise.all([loadPlaceIndex(), trailsReady()]);
  } catch {
    if (id !== seq) return;
    show({
      kind: "none",
      parsed: parseQuery(text, null),
      message: "Search could not load its place list. Check your connection and try again.",
      spellings: [],
      reason: "unavailable",
    });
    return;
  }
  if (id !== seq) return;
  const trails = st().trails;
  if (trails.length === 0) {
    st().setSearching(false); // the list failed to load: the page shows that error
    return;
  }
  const parsed = parseQuery(text, index);
  let user: { lat: number; lng: number } | null = null;
  if (parsed.nearMe) {
    const here = await locate();
    if (id !== seq) return;
    if (!here.ok) {
      show({
        kind: "none",
        parsed,
        message:
          here.reason === "denied"
            ? "Location is turned off for this site, so I can't tell what is near you. Allow location in your browser, or search for a town."
            : "Your location is not available right now. Search for a town instead.",
        spellings: [],
        reason: "location",
      });
      return;
    }
    user = { lat: here.lat, lng: here.lng };
  }
  show(evaluate(parsed, { trails, index, view: st().viewBounds, user }));
}

export function clearSearch(): void {
  seq++;
  show(null, "");
}

/** Picking one trail from the "Which one?" list. */
export function pickCandidate(trail: MapTrail): void {
  const o = st().outcome;
  const parsed = o && o.kind !== "home" ? o.parsed : emptyParsed(trail.name);
  show({ kind: "trail", parsed, trail, onMap: hasRealPoint(trail, st().trails) }, trail.name);
}

/** Removing one applied filter: the rest of the query runs again. */
export function removeTag(key: string): void {
  const o = st().outcome;
  if (!o || o.kind === "home") return;
  const next = withoutTag(o.parsed, key);
  void submitSearch(queryText(next));
}

/** "Search this area": the same filters, over what the map shows now. */
export function searchThisArea(): void {
  const s = st();
  const o = s.outcome;
  const base: ParsedQuery = o && o.kind !== "home" ? o.parsed : emptyParsed();
  const keepName = o?.kind === "list" && o.scope === "viewport";
  const parsed: ParsedQuery = { ...base, place: null, nearMe: false, text: keepName ? base.text : "" };
  const text = queryText(parsed);
  const index = { places: [], find: () => null, nearest: () => null, similar: () => [] };
  show(evaluate({ ...parsed, raw: text }, { trails: s.trails, index, view: s.viewBounds, user: null }), text);
}

export function showRegion(r: RegionCard): void {
  const trails = inRegion(st().trails, r.bounds);
  show(
    trails.length
      ? { kind: "list", parsed: emptyParsed(r.name), scope: "region", title: `Trails in ${r.name}`, trails, focus: { type: "bounds", bounds: r.bounds } }
      : { kind: "none", parsed: emptyParsed(r.name), message: `No trails found in ${r.name}.`, spellings: [], reason: "empty" },
    r.name,
  );
}

/** A cluster that cannot split any further was tapped: its trails. */
export function showArea(trails: MapTrail[]): void {
  show({
    kind: "list",
    parsed: emptyParsed(),
    scope: "area",
    title: `${trails.length.toLocaleString()} ${trails.length === 1 ? "trail" : "trails"} in this area`,
    trails: [...trails].sort((a, b) => (b.trailblaze_score ?? -1) - (a.trailblaze_score ?? -1) || a.name.localeCompare(b.name)),
    focus: { type: "keep" },
  }, "");
}

/** The drive-time polygon was just applied: its trails are the result. */
export function showDrive(): void {
  const s = st();
  const real = s.trails.filter((t) => hasRealPoint(t, s.trails));
  const trails = filterByDrive(real, s.drive.polygon) ?? [];
  const where = s.drive.place || "your location";
  const label = `Within ${s.drive.appliedMinutes} min of ${where}`;
  s.setOutcome(
    trails.length
      ? { kind: "list", parsed: emptyParsed(), scope: "drive", title: label, trails, focus: { type: "keep" } }
      : { kind: "none", parsed: emptyParsed(), message: `No trails found ${label.toLowerCase()}.`, spellings: [], reason: "empty" },
    "",
  );
}

/** A box around some trails, for "Show suggestions on map". */
export function boundsOf(trails: MapTrail[]): Bounds | null {
  const pts = trails.filter((t) => typeof t.lat === "number" && typeof t.lng === "number");
  if (!pts.length) return null;
  const lats = pts.map((t) => t.lat!);
  const lngs = pts.map((t) => t.lng!);
  return [
    [Math.min(...lats), Math.min(...lngs)],
    [Math.max(...lats), Math.max(...lngs)],
  ];
}
