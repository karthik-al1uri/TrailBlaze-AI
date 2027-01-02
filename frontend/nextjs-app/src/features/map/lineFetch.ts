// Loads route lines for the map in requests the server accepts (5 ids each), and decides what may be
// remembered as "no route". Kept free of Leaflet and the "@/" alias so `npm run test:unit` can run it.

export const GEOMETRY_CHUNK = 5;

export type LinePaths = [number, number][][];

export interface LineRef {
  trail_id: string;
  name: string;
}

/** The slice of the /api/geometry answer this needs (structurally compatible with ApiResult). */
export type GeometryAnswer =
  | { status: "ok" | "empty"; data: { trails: { trail_id?: string; paths?: LinePaths; coordinates?: [number, number][] }[]; processed?: string[] } }
  | { status: "error"; kind?: string };

export type GeometryFetcher = (refs: LineRef[]) => Promise<GeometryAnswer>;

function pathsOf(g: { paths?: LinePaths; coordinates?: [number, number][] }): LinePaths {
  const paths = (g.paths ?? []).filter((p) => p.length > 0);
  if (paths.length) return paths;
  return g.coordinates?.length ? [g.coordinates] : [];
}

/**
 * Fetch `refs` in chunks of GEOMETRY_CHUNK. Returns one entry per id the server ANSWERED: the paths,
 * or null when it reported no route (processed but not returned). Ids in a failed chunk, ids the
 * server skipped, and every id when the server sent no `processed` list are left out, so the caller
 * does not cache them and asks again later.
 */
export async function loadLines(refs: LineRef[], fetchChunk: GeometryFetcher): Promise<Map<string, LinePaths | null>> {
  const chunks: LineRef[][] = [];
  for (let i = 0; i < refs.length; i += GEOMETRY_CHUNK) chunks.push(refs.slice(i, i + GEOMETRY_CHUNK));
  const answers = await Promise.all(chunks.map((c) => fetchChunk(c)));
  const out = new Map<string, LinePaths | null>();
  answers.forEach((res, i) => {
    if (res.status === "error") return;
    const asked = new Set(chunks[i].map((r) => r.trail_id));
    for (const g of res.data.trails) {
      if (g.trail_id && asked.has(g.trail_id)) out.set(g.trail_id, pathsOf(g));
    }
    for (const id of res.data.processed ?? []) {
      if (asked.has(id) && !out.has(id)) out.set(id, null);
    }
  });
  return out;
}
