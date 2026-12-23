import type { Page, Route } from "@playwright/test";

// Shared mocks for specs that open a trail. The AI endpoints are rate limited and cost money, so
// they are always mocked; tiles are stubbed so nothing reaches the tile servers; the elevation
// service is stubbed so the profile is deterministic. Everything else hits the real backend.

const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  "base64",
);
const TILE_HOSTS = [
  "**/*.tile.openstreetmap.org/**",
  "**/*opentopomap.org/**",
  "**/*.arcgisonline.com/**",
  "**/*.nationalmap.gov/**",
  "**/*.waymarkedtrails.org/**",
];

export async function stubTiles(page: Page) {
  for (const pattern of TILE_HOSTS) {
    await page.route(pattern, (route) => route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG }));
  }
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** A POST /api/client-errors body, as the page sent it. */
export type ClientErrorBody = Record<string, unknown> & { kind: string; message: string; page: string };

/** Capture client error reports (answering 204) so no test writes to the database. Later calls replace earlier ones. */
export async function captureClientErrors(page: Page): Promise<ClientErrorBody[]> {
  const reports: ClientErrorBody[] = [];
  await page.route("**/api/client-errors", (route) => {
    try {
      reports.push(route.request().postDataJSON());
    } catch {
      reports.push({ kind: "unparsable", message: route.request().postData() ?? "", page: "" });
    }
    return route.fulfill({ status: 204 });
  });
  return reports;
}

export interface AiMocks {
  /** Number of POST /api/trails/narrate requests seen. */
  narrate: () => number;
  /** Make narrate answer with this status (200 with `body`, or an error status). */
  setNarrate: (status: number, body?: unknown) => void;
}

/** Mock narrate, similar, chat and the elevation service. Returns counters and a switch for narrate. */
export async function mockAi(page: Page): Promise<AiMocks> {
  await captureClientErrors(page); // default: swallow reports; specs that assert on them call it again
  let narrateCount = 0;
  let narrate: { status: number; body: unknown } = {
    status: 200,
    body: { narrative: "A mocked two-sentence preview of this trail." },
  };

  await page.route("**/api/trails/narrate", (route) => {
    narrateCount += 1;
    return json(route, narrate.body, narrate.status);
  });
  await page.route("**/api/trails/similar/**", (route) =>
    json(route, {
      similar_trails: [
        { trail_id: "cotrex:28996873", source: "cotrex", name: "Mesa Trail", difficulty: "easy", length_miles: 3.9 },
      ],
    }),
  );
  await page.route("**/api/chat", (route) =>
    json(route, { answer: "A mocked answer.", session_id: "mock", trails_referenced: [] }),
  );
  // Open-Meteo elevation: 1,500 m plus 3 m per point, so every call gets a valid, rising answer.
  await page.route(/api\.open-meteo\.com\/v1\/elevation/, (route) => {
    const n = (new URL(route.request().url()).searchParams.get("latitude") ?? "").split(",").length;
    return json(route, { elevation: Array.from({ length: n }, (_, i) => 1500 + i * 3) });
  });

  return {
    narrate: () => narrateCount,
    setNarrate: (status, body) => {
      narrate = { status, body: body ?? { detail: "unavailable" } };
    },
  };
}
