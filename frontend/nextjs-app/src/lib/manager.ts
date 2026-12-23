/** Words that name a data source or a placeholder, never a land manager. */
const NOT_A_MANAGER = new Set([
  "",
  "unknown",
  "n/a",
  "na",
  "none",
  "null",
  "undefined",
  "other",
  "tbd",
  "-",
  "osm",
  "openstreetmap",
  "openstreetmap contributors",
  "openstreetmap contributor",
  "cotrex",
  "usfs",
  "nps",
]);

const titleCase = (s: string) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());

/**
 * The land manager to show for a trail, or null when the value is empty, a placeholder or a data
 * source (OpenStreetMap, COTREX, USFS, NPS). Forest codes are spelled out
 * ("Arapaho & Roosevelt NF" -> "Arapaho and Roosevelt National Forests") and a leading "USFS "
 * is dropped ("USFS Gunnison Ranger District" -> "Gunnison Ranger District").
 */
export function displayManager(manager: string | null | undefined): string | null {
  if (typeof manager !== "string") return null;
  let name = manager.replace(/\s+/g, " ").trim();
  if (NOT_A_MANAGER.has(name.toLowerCase())) return null;

  name = name.replace(/^(usfs|nps|osm|cotrex)\s*[:\-]\s*/i, "").replace(/^usfs\s+/i, "").trim();
  if (NOT_A_MANAGER.has(name.toLowerCase())) return null;

  const nf = /^(.+?)\s+NF$/.exec(name);
  if (nf) {
    const parts = nf[1].split(/\s*(?:\/|&|\band\b)\s*/i).filter(Boolean);
    const joined = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
    name = `${joined} National Forest${parts.length > 1 ? "s" : ""}`;
  }
  if (name === name.toUpperCase() && /[A-Z]{4}/.test(name)) name = titleCase(name.toLowerCase());
  return name;
}
