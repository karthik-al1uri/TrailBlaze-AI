// Distances and bounds. Pure functions.

export type LatLng = { lat: number; lng: number };
/** [[south, west], [north, east]], the same shape Leaflet and the store use. */
export type Bounds = [[number, number], [number, number]];

/** How far "near a place" reaches. One number, so it is easy to change. */
export const PLACE_RADIUS_MI = 15;

export function haversineMi(a: LatLng, b: LatLng): number {
  const R = 3959;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A box around a point, `miles` out in every direction. */
export function boundsAround(c: LatLng, miles: number): Bounds {
  const dLat = miles / 69;
  const dLng = miles / (69 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180)));
  return [
    [c.lat - dLat, c.lng - dLng],
    [c.lat + dLat, c.lng + dLng],
  ];
}

export function inBounds(p: LatLng, b: Bounds): boolean {
  return p.lat >= b[0][0] && p.lat <= b[1][0] && p.lng >= b[0][1] && p.lng <= b[1][1];
}

/** Colorado with a small margin. A trail point outside it is a bad coordinate, not a trail in Utah. */
export const COLORADO_BOX: Bounds = [
  [36.9, -109.2],
  [41.1, -101.9],
];
