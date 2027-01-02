import L from "leaflet";
import { fetchGeometry, trailRef, type MapTrail } from "@/lib/api";
import { loadLines } from "./lineFetch";
import { DIFFICULTY_LABEL, difficultyKey, type DifficultyKey } from "@/features/explore/filters";

/**
 * The trail pins on the map, in three zoom levels (Airbnb / onX / Komoot patterns):
 *  - state view (zoom <= CLUSTER_MAX_ZOOM): numberless clusters, the size hints at density;
 *  - region (zoom >= 9): two-tier pins. The best few trails in view are pills that show only the
 *    length; every other trail is a dot with a 44px tap area;
 *  - close zoom (zoom >= LINES_MIN_ZOOM): the trail lines themselves, in difficulty color.
 *
 * Pins are sticky: a marker's element is created once and kept. Panning never re-creates or
 * reshuffles the pins already on screen (a pill stays a pill until the zoom level changes); only
 * new pins fade in, a few at a time, and a cluster that splits sends its pins out from its center.
 * Colors and shapes come from CSS (difficulty tokens, or ski style on html[data-ski]).
 */

export const CLUSTER_MAX_ZOOM = 8;
export const LINES_MIN_ZOOM = 13;
/** Pills allowed in view at once (the best by TrailBlaze score). */
export const MAX_PILLS = 18;
/** With more pins than this in view the map shows clusters instead. */
const MAX_PINS = 500;
const CELL_PX = 76;
const MAX_LINES = 12;

type Tier = "pill" | "dot";

interface Item {
  key: string;
  trails: MapTrail[];
  lead: MapTrail;
  latlng: L.LatLng;
  diff: DifficultyKey;
  /** Trails that share one spot: one marker that opens the list of them. */
  stack: boolean;
  sig: string;
  marker: L.Marker | null;
  tier: Tier;
  /** Zoom this item's tier was decided at (-1 = not decided). */
  tierZoom: number;
  from: { x: number; y: number } | null;
}

interface ClusterRec {
  key: string;
  members: Item[];
  latlng: L.LatLng;
  marker: L.Marker;
  size: number;
}

export interface PinHandlers {
  onTrail: (trail: MapTrail) => void;
  onArea: (trails: MapTrail[]) => void;
  onHover: (ref: string | null) => void;
}

function esc(value: string | undefined | null): string {
  return (value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function score(t: MapTrail): number {
  return t.trailblaze_score ?? -1;
}

function difficultyVar(k: DifficultyKey): string {
  return k === "easy" ? "--color-success" : k === "moderate" ? "--color-warning" : k === "hard" ? "--color-danger" : "--color-muted";
}

function tooltipHtml(trail: MapTrail): string {
  const key = difficultyKey(trail.difficulty);
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;min-width:120px;">
      <div style="font-size:14px;font-weight:600;margin-bottom:2px;">${esc(trail.name)}</div>
      <div style="font-size:12px;display:flex;gap:6px;flex-wrap:wrap;">
        ${trail.nearby_city ? `<span style="color:var(--color-muted)">${esc(trail.nearby_city)}</span>` : ""}
        <span style="color:var(${difficultyVar(key)});font-weight:600;">${DIFFICULTY_LABEL[key]}</span>
        ${trail.length_miles ? `<span style="color:var(--color-muted)">${esc(String(trail.length_miles))} mi</span>` : ""}
      </div>
      ${trail.wildlife_alert ? `<div style="font-size:12px;color:var(--color-danger);margin-top:4px;font-weight:600;">Recent wildlife alert${trail.wildlife_alert_species?.length ? `: ${esc(trail.wildlife_alert_species.join(", "))}` : ""}</div>` : ""}
    </div>`;
}

export function lengthLabel(t: MapTrail): string | null {
  return typeof t.length_miles === "number" && t.length_miles > 0 ? `${t.length_miles.toFixed(1)} mi` : null;
}

/** Route paths already fetched for close zoom, by trail id (null = no route on file). */
const lineCache = new Map<string, [number, number][][] | null>();

export class PinLayer {
  private map: L.Map;
  private handlers: PinHandlers;
  private items = new Map<string, Item>();
  private clusters = new Map<string, ClusterRec>();
  private mode: "pins" | "clusters" | null = null;
  private tierZoom = -1;
  private enabled = true;
  private hotKey: string | null = null;
  private activeKey: string | null = null;
  private batch = 0;
  private lines = new Map<string, L.Polyline[]>();
  private lineGroup: L.LayerGroup;
  private lineSet: string[] = [];
  private lineTimer: ReturnType<typeof setTimeout> | null = null;
  private lineToken = 0;
  /** Automatic re-tries of drawLines since the last pan or pin change (capped: no loops, no request storms). */
  private lineRetries = 0;
  private gone = false;

  constructor(map: L.Map, handlers: PinHandlers) {
    this.map = map;
    this.handlers = handlers;
    this.lineGroup = L.layerGroup().addTo(map);
    map.on("moveend", this.onMove);
  }

  setHandlers(h: PinHandlers) {
    this.handlers = h;
  }

  destroy() {
    this.gone = true;
    this.map.off("moveend", this.onMove);
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.map.getContainer().classList.remove("pins-dim");
  }

  private onMove = () => {
    this.lineRetries = 0;
    this.refresh();
  };

  /** The trails to draw. Pins that are in both the old and the new set keep their element. */
  setTrails(trails: MapTrail[]) {
    const groups = new Map<string, MapTrail[]>();
    for (const t of trails) {
      if (typeof t.lat !== "number" || typeof t.lng !== "number" || !t.lat || !t.lng) continue;
      const gk = `${t.lat.toFixed(4)},${t.lng.toFixed(4)}`;
      const g = groups.get(gk);
      if (g) g.push(t);
      else groups.set(gk, [t]);
    }
    const next = new Map<string, Item>();
    for (const [gk, list] of groups) {
      const sorted = [...list].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
      const lead = sorted[0];
      const stack = sorted.length > 1;
      const key = stack ? `stack:${gk}` : trailRef(lead);
      const diff = difficultyKey(lead.difficulty);
      const sig = `${diff}|${lengthLabel(lead) ?? ""}|${lead.name}|${stack ? sorted.length : 1}`;
      const old = this.items.get(key);
      const latlng = L.latLng(lead.lat!, lead.lng!);
      if (old) {
        old.trails = sorted;
        old.lead = lead;
        old.latlng = latlng;
        if (old.sig !== sig) {
          this.dropMarker(old);
          old.sig = sig;
          old.diff = diff;
          old.stack = stack;
        }
        next.set(key, old);
      } else {
        next.set(key, { key, trails: sorted, lead, latlng, diff, stack, sig, marker: null, tier: "dot", tierZoom: -1, from: null });
      }
    }
    for (const [key, it] of this.items) if (!next.has(key)) this.dropMarker(it);
    this.items = next;
    this.lineRetries = 0;
    this.refresh();
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!on) {
      this.map.getContainer().dataset.pinTotal = "0";
      for (const it of this.items.values()) this.dropMarker(it);
      this.clearClusters();
      this.clearLines();
      this.mode = null;
    } else {
      this.refresh();
    }
  }

  /** The pin a list row points at: bigger, with a ring. */
  setHot(ref: string | null) {
    const prev = this.hotKey ? this.items.get(this.hotKey) : null;
    if (prev?.marker) {
      prev.marker.getElement()?.classList.remove("is-hot");
      prev.marker.setZIndexOffset(this.zFor(prev));
    }
    this.hotKey = ref;
    const it = ref ? this.items.get(ref) : null;
    if (it?.marker) {
      it.marker.getElement()?.classList.add("is-hot");
      it.marker.setZIndexOffset(1500);
    }
  }

  /** A trail is selected: its own pin is drawn elsewhere, so this one hides and the rest step back. */
  setActive(ref: string | null) {
    const prev = this.activeKey ? this.items.get(this.activeKey) : null;
    prev?.marker?.getElement()?.classList.remove("is-active");
    this.activeKey = ref;
    this.map.getContainer().classList.toggle("pins-dim", !!ref);
    const it = ref ? this.items.get(ref) : null;
    it?.marker?.getElement()?.classList.add("is-active");
    this.scheduleLines();
  }

  /** The marker for a trail, if it is on the map now (tests and keyboard focus). */
  markerFor(ref: string): L.Marker | null {
    return this.items.get(ref)?.marker ?? null;
  }

  private zFor(it: Item): number {
    return it.tier === "pill" ? 500 : 0;
  }

  private inView(it: Item, b: L.LatLngBounds) {
    return b.contains(it.latlng);
  }

  // ---- rendering ----------------------------------------------------------------------------

  refresh() {
    if (this.gone || !this.enabled) return;
    const m = this.map;
    const z = m.getZoom();
    const view = m.getBounds();
    const pad = view.pad(0.3);
    let wantClusters = z <= CLUSTER_MAX_ZOOM;
    if (!wantClusters) {
      let n = 0;
      for (const it of this.items.values()) if (pad.contains(it.latlng) && ++n > MAX_PINS) break;
      wantClusters = n > MAX_PINS;
    }
    this.batch = 0;
    if (wantClusters) {
      if (this.mode === "pins") for (const it of this.items.values()) this.dropMarker(it);
      this.mode = "clusters";
      this.renderClusters(z, pad);
      this.clearLines();
    } else {
      const slideFrom = this.mode === "clusters" ? this.clusterCenters() : null;
      if (this.clusters.size) this.clearClusters();
      this.mode = "pins";
      this.renderPins(z, view, pad, slideFrom);
      this.scheduleLines();
    }
    const c = m.getContainer();
    c.dataset.pinMode = this.mode;
    // Not shown anywhere: a hook so tests can compare the map's trails with the list's.
    let total = 0;
    for (const it of this.items.values()) total += it.trails.length;
    c.dataset.pinTotal = String(total);
  }

  private clusterCenters(): Map<string, L.LatLng> {
    const out = new Map<string, L.LatLng>();
    for (const c of this.clusters.values()) for (const it of c.members) out.set(it.key, c.latlng);
    return out;
  }

  private clearClusters() {
    for (const c of this.clusters.values()) c.marker.remove();
    this.clusters.clear();
  }

  private renderClusters(z: number, pad: L.LatLngBounds) {
    const m = this.map;
    const cells = new Map<string, Item[]>();
    for (const it of this.items.values()) {
      const p = m.project(it.latlng, z);
      const k = `${z}:${Math.floor(p.x / CELL_PX)}:${Math.floor(p.y / CELL_PX)}`;
      const c = cells.get(k);
      if (c) c.push(it);
      else cells.set(k, [it]);
    }
    for (const [k, rec] of this.clusters) {
      if (!cells.has(k)) {
        rec.marker.remove();
        this.clusters.delete(k);
      }
    }
    for (const [k, members] of cells) {
      let lat = 0;
      let lng = 0;
      let total = 0;
      for (const it of members) {
        lat += it.latlng.lat;
        lng += it.latlng.lng;
        total += it.trails.length;
      }
      const center = L.latLng(lat / members.length, lng / members.length);
      const size = total <= 1 ? 22 : total <= 3 ? 28 : total <= 10 ? 34 : total <= 40 ? 42 : total <= 150 ? 52 : 62;
      const have = this.clusters.get(k);
      if (have) {
        have.members = members;
        if (!have.latlng.equals(center)) {
          have.latlng = center;
          have.marker.setLatLng(center);
        }
        continue;
      }
      if (!pad.contains(center)) continue;
      const box = Math.max(44, size + 10);
      const icon = L.divIcon({
        className: "pin pin-cluster",
        iconSize: [box, box],
        iconAnchor: [box / 2, box / 2],
        html: `<span class="pin-body" style="--cluster-size:${size}px"><span class="pin-core"></span></span>`,
      });
      const marker = L.marker(center, { icon, keyboard: true, zIndexOffset: -100 });
      const rec: ClusterRec = { key: k, members, latlng: center, marker, size };
      const idx = this.batch++;
      marker.on("add", () => {
        const el = marker.getElement();
        if (!el) return;
        el.setAttribute("aria-label", "Trails in this area");
        el.querySelector<HTMLElement>(".pin-body")?.style.setProperty("--pin-delay", `${Math.min(idx, 12) * 20}ms`);
      });
      const open = () => this.zoomInto(rec);
      marker.on("click", open);
      marker.on("keypress", (e) => {
        const ev = (e as L.LeafletKeyboardEvent).originalEvent;
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        open();
      });
      marker.addTo(m);
      this.clusters.set(k, rec);
    }
  }

  private zoomInto(rec: ClusterRec) {
    const m = this.map;
    const bounds = L.latLngBounds(rec.members.map((it) => it.latlng));
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const maxZoom = Math.min(m.getMaxZoom(), CLUSTER_MAX_ZOOM + 4);
    const z = Math.max(m.getZoom() + 1, Math.min(maxZoom, m.getBoundsZoom(bounds, false, L.point(80, 80))));
    if (reduced) m.setView(bounds.getCenter(), z, { animate: false });
    else m.flyTo(bounds.getCenter(), z, { duration: 0.6 });
  }

  private dropMarker(it: Item) {
    if (it.marker) {
      it.marker.remove();
      it.marker = null;
    }
  }

  private makeMarker(it: Item): L.Marker {
    const len = lengthLabel(it.lead);
    const stack = it.stack;
    const body = stack
      ? `<span class="pin-body" style="--cluster-size:30px"><span class="pin-core"></span></span>`
      : `<span class="pin-body"><span class="dshape"></span><span class="pin-len">${len ? esc(len) : ""}</span></span>`;
    const icon = L.divIcon({
      className: stack ? "pin pin-cluster is-stack" : `pin custom-trail-icon d-${it.diff} pin-dot`,
      iconSize: [44, 44],
      iconAnchor: [22, 22],
      html: body,
    });
    const marker = L.marker(it.latlng, { icon, keyboard: true });
    // The accessible name contains the visible text of a pill (its length), as WCAG 2.5.3 asks.
    const name = stack ? "Trails at this spot" : `${it.lead.name}, ${DIFFICULTY_LABEL[it.diff]}${len ? `, ${len}` : ""}`;
    marker.on("add", () => this.onAdded(it, name));
    const open = () => (stack ? this.handlers.onArea(it.trails) : this.handlers.onTrail(it.lead));
    marker.on("click", open);
    if (!stack) {
      // The hover card is for a pointer; on a phone a tap opens the preview card instead (a tooltip would stick).
      if (typeof matchMedia === "function" && matchMedia("(hover: hover)").matches) {
        marker.bindTooltip(() => tooltipHtml(it.lead), { direction: "top", offset: [0, -16], className: "trail-tooltip", sticky: false });
      }
      marker.on("mouseover", () => this.handlers.onHover(trailRef(it.lead)));
      marker.on("mouseout", () => this.handlers.onHover(null));
    }
    // Leaflet turns Enter on a marker into a "keypress" event only, never a click.
    marker.on("keypress", (e) => {
      const ev = (e as L.LeafletKeyboardEvent).originalEvent;
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      open();
    });
    return marker;
  }

  private onAdded(it: Item, name: string) {
    const el = it.marker?.getElement();
    if (!el) return;
    el.setAttribute("aria-label", name);
    el.dataset.trailId = it.key;
    if (!it.stack) {
      this.applyTier(it);
      el.classList.toggle("is-hot", this.hotKey === it.key);
      el.classList.toggle("is-active", this.activeKey === it.key);
    }
    const body = el.querySelector<HTMLElement>(".pin-body");
    if (body) {
      body.style.setProperty("--pin-delay", `${Math.min(this.batch++, 14) * 24}ms`);
      if (it.from) {
        body.style.setProperty("--from-x", `${it.from.x}px`);
        body.style.setProperty("--from-y", `${it.from.y}px`);
        it.from = null;
      }
    }
  }

  private applyTier(it: Item) {
    const el = it.marker?.getElement();
    if (!el || it.stack) return;
    el.classList.toggle("pin-pill", it.tier === "pill");
    el.classList.toggle("pin-dot", it.tier !== "pill");
    it.marker?.setZIndexOffset(this.hotKey === it.key ? 1500 : this.zFor(it));
  }

  private setTier(it: Item, tier: Tier, z: number) {
    it.tierZoom = z;
    if (it.tier !== tier) {
      it.tier = tier;
      this.applyTier(it);
    }
  }

  private renderPins(z: number, view: L.LatLngBounds, pad: L.LatLngBounds, slideFrom: Map<string, L.LatLng> | null) {
    const m = this.map;
    const far = view.pad(0.7);
    const all = [...this.items.values()];

    // Markers well outside the view go; ones just outside stay (so panning back re-uses them).
    for (const it of all) if (it.marker && !far.contains(it.latlng)) this.dropMarker(it);

    // Tiers. A new zoom level decides again; at the same zoom only newcomers are decided.
    const fresh = this.tierZoom !== z;
    this.tierZoom = z;
    const pending = all.filter((it) => !it.stack && pad.contains(it.latlng) && (fresh || it.tierZoom !== z));
    pending.sort((a, b) => score(b.lead) - score(a.lead) || a.key.localeCompare(b.key));
    const taken: L.Point[] = [];
    let pillsInView = 0;
    let pillsInPad = 0;
    const pt = (it: Item) => m.latLngToLayerPoint(it.latlng);
    if (!fresh) {
      for (const it of all) {
        if (it.stack || !it.marker || it.tier !== "pill" || it.tierZoom !== z) continue;
        if (pad.contains(it.latlng)) {
          pillsInPad++;
          taken.push(pt(it));
          if (view.contains(it.latlng)) pillsInView++;
        }
      }
    }
    const clear = (p: L.Point) => taken.every((q) => Math.abs(q.x - p.x) > 76 || Math.abs(q.y - p.y) > 34);
    // Pass 1: what is in view. Pass 2: the ring around it (so a pin does not change shape as it slides in).
    for (const ring of [false, true]) {
      for (const it of pending) {
        const inside = view.contains(it.latlng);
        if (ring === inside) continue;
        if (it.tierZoom === z && !fresh) continue;
        const p = pt(it);
        const can =
          !!lengthLabel(it.lead) &&
          (ring ? pillsInPad < MAX_PILLS : pillsInView < MAX_PILLS) &&
          clear(p);
        if (can) {
          taken.push(p);
          pillsInPad++;
          if (inside) pillsInView++;
        }
        this.setTier(it, can ? "pill" : "dot", z);
      }
    }
    // The cap holds at all times, also while a zoom animates (old pills slide in from outside the view)
    // and when pills are remembered from earlier views: at most MAX_PILLS pills exist anywhere. Pills far
    // from the view go first (and are decided again when they come back), then the ring, then the weakest.
    const pills = all.filter((it) => !it.stack && it.tier === "pill");
    if (pills.length > MAX_PILLS) {
      const rank = (it: Item) => (view.contains(it.latlng) ? 2 : pad.contains(it.latlng) ? 1 : 0);
      const drop = pills.filter((it) => it.key !== this.hotKey);
      drop.sort((a, b) => rank(a) - rank(b) || score(a.lead) - score(b.lead));
      for (const it of drop.slice(0, pills.length - MAX_PILLS)) {
        const outside = rank(it) === 0;
        this.setTier(it, "dot", z);
        if (outside) it.tierZoom = -1; // undecided: judged again when it is back in the padded view
      }
    }

    // Markers for everything in the padded view; new ones are added best-first so they fade in in that order.
    const toAdd = all.filter((it) => !it.marker && pad.contains(it.latlng)).sort((a, b) => score(b.lead) - score(a.lead));
    for (const it of toAdd) {
      if (slideFrom) {
        const c = slideFrom.get(it.key);
        if (c) {
          const a = m.latLngToLayerPoint(c);
          const b = m.latLngToLayerPoint(it.latlng);
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (Math.hypot(dx, dy) < 260) it.from = { x: dx, y: dy };
        }
      }
      it.marker = this.makeMarker(it);
      it.marker.addTo(m);
    }
  }

  // ---- trail lines at close zoom --------------------------------------------------------------

  private clearLines() {
    this.lineToken++;
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.lineTimer = null;
    this.lineGroup.clearLayers();
    this.lines.clear();
    this.lineSet = [];
  }

  private scheduleLines(delay = 320) {
    if (this.lineTimer) clearTimeout(this.lineTimer);
    this.lineTimer = null;
    if (this.map.getZoom() < LINES_MIN_ZOOM || this.mode !== "pins") {
      if (this.lines.size) this.clearLines();
      return;
    }
    this.lineTimer = setTimeout(() => void this.drawLines(), delay);
  }

  /** Schedule another drawLines, at most 3 times per pan / pin change. Returns whether it did. */
  private retryLines(delay = 700): boolean {
    if (this.lineRetries >= 3) return false;
    this.lineRetries++;
    this.scheduleLines(delay);
    return true;
  }

  private async drawLines() {
    const m = this.map;
    if (this.gone || m.getZoom() < LINES_MIN_ZOOM || this.mode !== "pins") return;
    const token = ++this.lineToken;
    const view = m.getBounds();
    const visible = [...this.items.values()].filter((it) => !it.stack && it.lead.trail_id && view.contains(it.latlng) && it.key !== this.activeKey);
    const visibleKeys = new Set(visible.map((it) => it.key));
    // Sticky: lines already chosen stay while in view; free slots go to the best newcomers.
    const set = this.lineSet.filter((k) => visibleKeys.has(k));
    visible.sort((a, b) => score(b.lead) - score(a.lead));
    for (const it of visible) {
      if (set.length >= MAX_LINES) break;
      if (!set.includes(it.key)) set.push(it.key);
    }
    this.lineSet = set;
    // Pins not laid out yet (no visible trail although trails are known): look again shortly.
    if (!set.length && this.items.size && this.retryLines()) return;
    const need = set.map((k) => this.items.get(k)!).filter((it) => it.lead.trail_id && !lineCache.has(it.lead.trail_id));
    if (need.length) {
      // Chunks of 5 (what the server accepts). An id is remembered as "no route" only when the
      // server answered for it; failed, skipped and unanswered ids are asked again on a later move.
      const answered = await loadLines(
        need.map((it) => ({ trail_id: it.lead.trail_id!, name: it.lead.name })),
        (refs) => fetchGeometry(refs),
      );
      if (this.gone || token !== this.lineToken) return;
      for (const [id, paths] of answered) lineCache.set(id, paths);
      // Ids the server did not answer (source down, skipped): one more try a little later.
      if (need.some((it) => !lineCache.has(it.lead.trail_id!))) this.retryLines(1500);
    }
    if (this.gone || token !== this.lineToken) return;
    for (const [k, layers] of this.lines) {
      if (!set.includes(k)) {
        layers.forEach((l) => l.remove());
        this.lines.delete(k);
      }
    }
    for (const k of set) {
      if (this.lines.has(k)) continue;
      const it = this.items.get(k);
      const paths = it?.lead.trail_id ? lineCache.get(it.lead.trail_id) : null;
      if (!it || !paths?.length) continue;
      const layers: L.Polyline[] = [];
      for (const p of paths) {
        const ll = p.map((c) => [c[1], c[0]] as [number, number]);
        const halo = L.polyline(ll, { weight: 7, opacity: 0.55, interactive: false, className: "route-halo trail-line fade-in" }).addTo(this.lineGroup);
        const line = L.polyline(ll, {
          weight: 4,
          opacity: 0.9,
          interactive: false,
          lineCap: "round",
          lineJoin: "round",
          className: `route-line route-${it.diff} trail-line fade-in`,
        }).addTo(this.lineGroup);
        layers.push(halo, line);
      }
      this.lines.set(k, layers);
    }
  }
}
