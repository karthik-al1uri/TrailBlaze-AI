#!/usr/bin/env node
// Builds src/lib/search/data/co-places.json: the Colorado towns and cities Explore search knows.
//
// Source: US Census Bureau Gazetteer, "Places" national file (public domain).
//   https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip
// Unzip it, then run once (the output is checked in; the app never runs this):
//   node scripts/build-places.mjs path/to/2024_Gaz_place_national.txt
//
// Each row is [name, lat, lng] using the Census internal point of the place. Census-designated
// places (CDP) are kept so unincorporated towns such as Nederland-area communities resolve; when a
// city or town and a CDP share a name, the city or town wins.
//
// EXTRAS are well-known places that are not Census places (national parks, landmarks).
// TODO: verify the EXTRAS coordinates against USGS GNIS (they are rounded public coordinates).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const input = process.argv[2];
if (!input) {
  console.error("usage: node scripts/build-places.mjs <Gaz_place_national.txt>");
  process.exit(1);
}

const EXTRAS = [
  ["Rocky Mountain National Park", 40.3428, -105.6836],
  ["Great Sand Dunes National Park", 37.7916, -105.5943],
  ["Mesa Verde National Park", 37.1853, -108.4618],
  ["Black Canyon of the Gunnison National Park", 38.5754, -107.7416],
  ["Colorado National Monument", 39.0455, -108.7298],
  ["Indian Peaks Wilderness", 40.0, -105.65],
  ["Maroon Bells", 39.0708, -106.989],
  ["Pikes Peak", 38.8409, -105.0423],
  ["Garden of the Gods", 38.8784, -104.8697],
  ["Mount Evans", 39.5883, -105.6438],
  ["Hanging Lake", 39.5997, -107.1917],
];

const SUFFIX = /\s+(city and county|consolidated government|municipality|city|town|CDP)$/i;
const rows = fs.readFileSync(input, "utf8").split(/\r?\n/);
const header = rows[0].split("\t").map((h) => h.trim());
const col = Object.fromEntries(header.map((h, i) => [h, i]));

const best = new Map(); // lowercase name -> { name, lat, lng, rank }
for (const line of rows.slice(1)) {
  const f = line.split("\t").map((x) => x.trim());
  if (f[col.USPS] !== "CO") continue;
  const raw = f[col.NAME];
  const name = raw.replace(SUFFIX, "");
  const rank = /\bCDP$/i.test(raw) ? 1 : 0;
  const key = name.toLowerCase();
  const cur = best.get(key);
  if (!cur || rank < cur.rank) {
    best.set(key, { name, lat: Number(f[col.INTPTLAT]), lng: Number(f[col.INTPTLONG]), rank });
  }
}
for (const [name, lat, lng] of EXTRAS) best.set(name.toLowerCase(), { name, lat, lng, rank: 0 });

const out = [...best.values()]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((p) => [p.name, +p.lat.toFixed(4), +p.lng.toFixed(4)]);

const dest = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "lib", "search", "data", "co-places.json");
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`${out.length} places -> ${dest}`);
