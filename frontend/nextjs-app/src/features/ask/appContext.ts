/**
 * What the app tells the assistant with each question: the map area or searched place, active
 * filters, the open trail, saved trails. Read from the store as it is (nothing is added to it);
 * a value that is not there is skipped. The user's location is not kept in the store, so it is
 * never sent. The server checks and trims all of this again.
 */

export type LatLngBounds = [[number, number], [number, number]];

/** The parts of the app state this reads (the store satisfies this shape). */
export interface AskContextSource {
  viewBounds?: LatLngBounds | null;
  selectedTrail?: { trail_id?: string } | null;
  favorites?: string[];
  outcome?: {
    kind?: string;
    parsed?: {
      difficulties?: string[];
      dogs?: boolean;
      maxMiles?: number | null;
      minMiles?: number | null;
      features?: string[];
      place?: { text?: string } | null;
    };
  } | null;
}

export interface AppContextPayload {
  view?: { south: number; west: number; north: number; east: number };
  place?: string;
  filters?: {
    difficulty?: string[];
    dogs?: boolean;
    max_miles?: number;
    min_miles?: number;
    features?: string[];
  };
  open_trail?: string;
  saved_trail_ids?: string[];
}

const TRAIL_ID = /^(?:cotrex|usfs|osm|nps):[A-Za-z0-9_.-]{1,80}$/;
const MAX_SAVED = 12;

export function buildAppContext(s: AskContextSource): AppContextPayload | undefined {
  const out: AppContextPayload = {};
  const b = s.viewBounds;
  if (b && b.length === 2 && b.flat().every((n) => Number.isFinite(n))) {
    out.view = { south: b[0][0], west: b[0][1], north: b[1][0], east: b[1][1] };
  }
  const parsed = s.outcome?.parsed;
  const place = parsed?.place?.text?.trim();
  if (place) out.place = place.slice(0, 80);
  if (parsed) {
    const f: NonNullable<AppContextPayload["filters"]> = {};
    if (parsed.difficulties?.length) f.difficulty = [...parsed.difficulties];
    if (parsed.dogs) f.dogs = true;
    if (typeof parsed.maxMiles === "number") f.max_miles = parsed.maxMiles;
    if (typeof parsed.minMiles === "number") f.min_miles = parsed.minMiles;
    if (parsed.features?.length) f.features = [...parsed.features];
    if (Object.keys(f).length) out.filters = f;
  }
  const open = s.selectedTrail?.trail_id;
  if (open && TRAIL_ID.test(open)) out.open_trail = open;
  const saved = (s.favorites ?? []).filter((id) => TRAIL_ID.test(id)).slice(0, MAX_SAVED);
  if (saved.length) out.saved_trail_ids = saved;
  return Object.keys(out).length ? out : undefined;
}
