import { create } from "zustand";
import { trailRef, type IsochroneResponse, type MapTrail, type TrailReference } from "@/lib/api";
import type { ApiErrorKind } from "@/lib/copy";
import type { SheetSnap } from "@/components/ui/Sheet";
import { DEFAULT_MAP_LAYERS, readMapLayers, writeMapLayers, type MapBase, type MapLayers, type MapOverlay } from "@/features/map/layers";
import type { DifficultyKey, LengthBucket, SortKey } from "@/features/explore/filters";

export type AppTab = "explore" | "saved" | "ask" | "me";
export const APP_TABS: AppTab[] = ["explore", "saved", "ask", "me"];

/** Sheet height each tab opens at on mobile (design system section 2). */
export const TAB_DEFAULT_SNAP: Record<AppTab, SheetSnap> = {
  explore: "peek",
  saved: "half",
  ask: "full",
  me: "half",
};

export const MAX_COMPARE = 3;
export const FAVORITES_KEY = "trailblaze_favorites";
export const FITNESS_KEY = "trailblaze_fitness";

export interface FitnessProfile {
  fitness_level: "beginner" | "intermediate" | "advanced";
  max_distance_miles: number;
  max_elevation_gain_ft: number;
  pace_min_per_mile: number;
  preferred_surface: "any" | "paved" | "dirt" | "gravel";
}

export const DEFAULT_FITNESS: FitnessProfile = {
  fitness_level: "intermediate",
  max_distance_miles: 10,
  max_elevation_gain_ft: 2000,
  pace_min_per_mile: 30,
  preferred_surface: "any",
};

export interface ChatMessage {
  role: "user" | "assistant";
  /** The backend message_id of an assistant answer (needed to rate it). */
  id?: string;
  /** The thumb the user gave this answer, once it was saved. */
  rating?: "up" | "down";
  content: string;
  trails?: TrailReference[];
  weatherContext?: string;
  route?: string;
}

export const CHAT_GREETING: ChatMessage = {
  role: "assistant",
  content:
    "Hey there! I'm TrailBlaze AI, your Colorado trail guide. Ask me about trails, difficulty levels, weather, or anything outdoor-related!",
};

export type TrailsLoad = {
  state: "loading" | "ok" | "empty" | "error";
  message?: string;
  /** Why it failed (set with state "error"): offline gets the "Can't reach TrailBlaze" title. */
  kind?: ApiErrorKind;
};

/** A failed chat send, shown as a system notice under the conversation (never as an assistant bubble). */
export interface ChatNotice {
  kind: ApiErrorKind;
  message: string;
  /** The question to resend on Retry. */
  query: string;
  language: string;
  /** Epoch ms when Retry becomes available (rate limit), else 0. */
  retryAt: number;
}

export interface DriveState {
  address: string;
  minutes: number;
  polygon: IsochroneResponse["polygon"] | null;
  loading: boolean;
  error: string | null;
  approximate: boolean;
  /** What the applied polygon was made from (for the "Within 60 min of Denver" chip). */
  place: string;
  appliedMinutes: number;
}

export const REGION_BOUNDS: Record<string, [[number, number], [number, number]]> = {
  "Rocky Mountains": [[40.1, -105.9], [40.7, -105.4]],
  Boulder: [[39.9, -105.4], [40.1, -105.0]],
  "Denver Foothills": [[39.6, -105.3], [39.9, -104.9]],
  "Colorado Springs": [[38.7, -105.0], [39.0, -104.6]],
  Aspen: [[39.0, -107.0], [39.3, -106.6]],
  Telluride: [[37.8, -108.0], [38.0, -107.6]],
  "Steamboat Springs": [[40.4, -107.0], [40.6, -106.6]],
};
export const COLORADO_BOUNDS: [[number, number], [number, number]] = [[37.0, -109.1], [41.0, -102.0]];

/** Replace an old favorite id with its current one and persist (Stage 2.6 alias rewrite). */
export function swapFavorite(cur: string[], oldId: string, newId: string): string[] {
  if (!cur.includes(oldId)) return cur;
  const next = cur.map((f) => (f === oldId ? newId : f)).filter((f, i, a) => a.indexOf(f) === i);
  persistFavorites(next);
  return next;
}

function persistFavorites(list: string[]) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch {}
}

interface AppState {
  activeTab: AppTab;
  sheetSnap: SheetSnap;

  /** Open trail detail. Null when closed. */
  selectedTrail: MapTrail | null;
  /** A deep link is being resolved (id or name); the detail slide-over shows a skeleton. */
  detailPending: string | null;
  detailMissing: boolean;
  /** Resolving a deep link failed for a reason other than "not found" (offline, server, unavailable). */
  detailError: { kind: ApiErrorKind; message: string } | null;

  trails: MapTrail[];
  trailsLoad: TrailsLoad;
  retryTrails: (() => void) | null;
  /** trailRefs of the trails in a clicked map cluster ("In this area"). */
  area: string[] | null;
  mapBounds: [[number, number], [number, number]] | null;
  /** Bumped by the Route tab's "Show on map"; the map refits the drawn route when it changes. */
  routeFitNonce: number;
  /** Base map and overlay switches (persisted in localStorage). */
  mapLayers: MapLayers;
  /** The stored selection has been read; the map mounts after this so it never flashes the default. */
  mapLayersReady: boolean;

  difficulties: DifficultyKey[];
  lengths: LengthBucket[];
  sort: SortKey;
  /** Debounced search text (the input debounces 200 ms before writing it). */
  search: string;
  region: string | null;

  favorites: string[];
  favoritesLoaded: boolean;

  drive: DriveState;

  fitnessProfile: FitnessProfile;
  /** The user has saved a fitness profile (stored key exists). Gates the label and the toggle. */
  fitnessSet: boolean;
  fitnessFilterOn: boolean;

  chatMessages: ChatMessage[];
  chatSessionId: string | undefined;
  chatLoading: boolean;
  chatWaking: boolean;
  chatNotice: ChatNotice | null;
  highlightedTrails: TrailReference[];
  weatherContext: string | undefined;

  compareTrails: MapTrail[];

  setActiveTab: (tab: AppTab) => void;
  setSheetSnap: (snap: SheetSnap) => void;
  selectTrail: (trail: MapTrail) => void;
  closeTrail: () => void;
  setDetailPending: (ref: string | null, missing?: boolean) => void;
  setDetailError: (ref: string, error: { kind: ApiErrorKind; message: string }) => void;
  openTrailRef: (ref: TrailReference) => void;

  setTrails: (trails: MapTrail[]) => void;
  setTrailsLoad: (load: TrailsLoad, retry?: (() => void) | null) => void;
  setMapBounds: (b: [[number, number], [number, number]] | null) => void;
  requestRouteFit: () => void;
  loadMapLayers: () => void;
  setMapBase: (base: MapBase) => void;
  toggleMapOverlay: (overlay: MapOverlay) => void;
  /** Filter Explore to the trails of a map cluster and show them. */
  openArea: (trails: MapTrail[]) => void;
  clearArea: () => void;

  toggleDifficulty: (d: DifficultyKey) => void;
  toggleLength: (l: LengthBucket) => void;
  setSort: (s: SortKey) => void;
  setSearch: (s: string) => void;
  setRegion: (r: string | null) => void;
  clearFilters: () => void;

  setFavorites: (list: string[]) => void;
  loadFavorites: () => void;
  toggleFavorite: (ref: string, name?: string) => void;
  renameFavorite: (oldId: string, newId: string) => void;

  setDrive: (patch: Partial<DriveState>) => void;
  clearDrive: () => void;

  loadFitness: () => void;
  updateFitness: (updates: Partial<FitnessProfile> & { _filterOn?: boolean }) => void;

  addChatMessage: (m: ChatMessage) => void;
  setChatSession: (id: string) => void;
  rateChatMessage: (id: string, rating: "up" | "down") => void;
  /** Start a fresh conversation (after sign-out or a different account). */
  resetChat: () => void;
  setChatLoading: (loading: boolean, waking?: boolean) => void;
  setChatNotice: (notice: ChatNotice | null) => void;
  setHighlighted: (trails: TrailReference[], weather?: string) => void;

  toggleCompare: (trail: MapTrail) => boolean;
  removeCompare: (ref: string) => void;
  clearCompare: () => void;
}

const INITIAL_DRIVE: DriveState = {
  address: "",
  minutes: 60,
  polygon: null,
  loading: false,
  error: null,
  approximate: false,
  place: "",
  appliedMinutes: 60,
};

export const useAppStore = create<AppState>()((set, get) => ({
  activeTab: "explore",
  sheetSnap: TAB_DEFAULT_SNAP.explore,

  selectedTrail: null,
  detailPending: null,
  detailMissing: false,
  detailError: null,

  trails: [],
  trailsLoad: { state: "loading" },
  retryTrails: null,
  area: null,
  mapBounds: null,
  routeFitNonce: 0,
  mapLayers: DEFAULT_MAP_LAYERS,
  mapLayersReady: false,

  difficulties: [],
  lengths: [],
  sort: "score",
  search: "",
  region: null,

  favorites: [],
  favoritesLoaded: false,

  drive: INITIAL_DRIVE,

  fitnessProfile: DEFAULT_FITNESS,
  fitnessSet: false,
  fitnessFilterOn: false,

  chatMessages: [CHAT_GREETING],
  chatSessionId: undefined,
  chatLoading: false,
  chatWaking: false,
  chatNotice: null,
  highlightedTrails: [],
  weatherContext: undefined,

  compareTrails: [],

  setActiveTab: (tab) => set({ activeTab: tab, sheetSnap: TAB_DEFAULT_SNAP[tab] }),
  setSheetSnap: (snap) => set({ sheetSnap: snap }),
  selectTrail: (trail) =>
    set({ selectedTrail: trail, detailPending: null, detailMissing: false, detailError: null, sheetSnap: "half" }),
  closeTrail: () => set({ selectedTrail: null, detailPending: null, detailMissing: false, detailError: null }),
  setDetailPending: (ref, missing = false) =>
    set({ detailPending: ref, detailMissing: missing, detailError: null, selectedTrail: null, sheetSnap: "half" }),
  setDetailError: (ref, detailError) =>
    set({ detailPending: ref, detailMissing: false, detailError, selectedTrail: null, sheetSnap: "half" }),
  openTrailRef: (t) => {
    const { trails, selectTrail } = get();
    const found = t.trail_id
      ? trails.find((x) => x.trail_id === t.trail_id)
      : trails.find((x) => x.name.toLowerCase() === t.name.toLowerCase());
    selectTrail(
      found ?? {
        trail_id: t.trail_id,
        source: t.source,
        name: t.name,
        difficulty: t.difficulty,
        length_miles: t.length_miles,
        location: t.location,
        nearby_city: t.nearby_city,
        review_count: 0,
        trailblaze_score: t.trailblaze_score,
      },
    );
  },

  setTrails: (trails) => set({ trails }),
  setTrailsLoad: (load, retry) =>
    set((s) => ({ trailsLoad: load, retryTrails: retry === undefined ? s.retryTrails : retry })),
  setMapBounds: (mapBounds) => set({ mapBounds }),
  loadMapLayers: () => set({ mapLayers: readMapLayers(), mapLayersReady: true }),
  setMapBase: (base) => {
    const next = { ...get().mapLayers, base };
    writeMapLayers(next);
    set({ mapLayers: next });
  },
  toggleMapOverlay: (overlay) => {
    const cur = get().mapLayers;
    const next = { ...cur, [overlay]: !cur[overlay] };
    writeMapLayers(next);
    set({ mapLayers: next });
  },
  requestRouteFit: () => set((s) => ({ routeFitNonce: s.routeFitNonce + 1 })),
  openArea: (trails) =>
    set({
      area: trails.map(trailRef),
      selectedTrail: null,
      detailPending: null,
      activeTab: "explore",
      sheetSnap: "half",
    }),
  clearArea: () => set({ area: null }),

  toggleDifficulty: (d) =>
    set((s) => ({ difficulties: s.difficulties.includes(d) ? s.difficulties.filter((x) => x !== d) : [...s.difficulties, d] })),
  toggleLength: (l) =>
    set((s) => ({ lengths: s.lengths.includes(l) ? s.lengths.filter((x) => x !== l) : [...s.lengths, l] })),
  setSort: (sort) => set({ sort }),
  setSearch: (search) => set({ search }),
  setRegion: (region) => set({ region }),
  /** Reset every filter that can leave the list empty (not the sort order). */
  clearFilters: () => {
    set((s) => ({
      difficulties: [],
      lengths: [],
      search: "",
      region: null,
      area: null,
      drive: { ...INITIAL_DRIVE, minutes: s.drive.minutes },
    }));
    if (get().fitnessFilterOn) get().updateFitness({ _filterOn: false });
  },

  setFavorites: (favorites) => set({ favorites }),
  loadFavorites: () => {
    let list: string[] = [];
    try {
      const saved = localStorage.getItem(FAVORITES_KEY);
      const parsed = saved ? JSON.parse(saved) : [];
      if (Array.isArray(parsed)) list = parsed.filter((x): x is string => typeof x === "string");
    } catch {}
    set({ favorites: list, favoritesLoaded: true });
  },
  // ref is a trail_id (or a name for trails without one); name also drops a legacy name entry.
  toggleFavorite: (ref, name) => {
    const prev = get().favorites;
    const isFav = prev.includes(ref) || (!!name && prev.includes(name));
    const next = isFav ? prev.filter((n) => n !== ref && n !== name) : [...prev, ref];
    persistFavorites(next);
    set({ favorites: next });
  },
  renameFavorite: (oldId, newId) => set((s) => ({ favorites: swapFavorite(s.favorites, oldId, newId) })),

  setDrive: (patch) => set((s) => ({ drive: { ...s.drive, ...patch } })),
  clearDrive: () => set((s) => ({ drive: { ...INITIAL_DRIVE, minutes: s.drive.minutes } })),

  loadFitness: () => {
    try {
      const saved = localStorage.getItem(FITNESS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        set({ fitnessProfile: { ...DEFAULT_FITNESS, ...parsed }, fitnessFilterOn: !!parsed._filterOn, fitnessSet: true });
      }
    } catch {}
  },
  updateFitness: (updates) => {
    const { _filterOn, ...profileUpdates } = updates;
    const profile = { ...get().fitnessProfile, ...profileUpdates };
    const filterOn = _filterOn ?? get().fitnessFilterOn;
    try {
      localStorage.setItem(FITNESS_KEY, JSON.stringify({ ...profile, _filterOn: filterOn }));
    } catch {}
    set({ fitnessProfile: profile, fitnessFilterOn: filterOn, fitnessSet: true });
  },

  addChatMessage: (m) => set((s) => ({ chatMessages: [...s.chatMessages, m] })),
  setChatSession: (id) => set({ chatSessionId: id }),
  rateChatMessage: (id, rating) =>
    set((s) => ({ chatMessages: s.chatMessages.map((m) => (m.id === id ? { ...m, rating } : m)) })),
  resetChat: () =>
    set({ chatMessages: [CHAT_GREETING], chatSessionId: undefined, chatLoading: false, chatWaking: false, chatNotice: null }),
  setChatLoading: (chatLoading, chatWaking = false) => set({ chatLoading, chatWaking }),
  setChatNotice: (chatNotice) => set({ chatNotice }),
  setHighlighted: (highlightedTrails, weatherContext) =>
    set({ highlightedTrails, weatherContext, selectedTrail: null, area: null }),

  toggleCompare: (trail) => {
    const ref = trailRef(trail);
    const cur = get().compareTrails;
    if (cur.some((t) => trailRef(t) === ref)) return false;
    if (cur.length >= MAX_COMPARE) return false;
    set({ compareTrails: [...cur, trail] });
    return true;
  },
  removeCompare: (ref) => set((s) => ({ compareTrails: s.compareTrails.filter((t) => trailRef(t) !== ref) })),
  clearCompare: () => set({ compareTrails: [] }),
}));
