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

export const E2E_USER = { uid: "u-hiker", name: "Test Hiker", email: "hiker@example.com", token: "token-hiker" };
export const E2E_ADMIN = { uid: "u-admin", name: "Admin Person", email: "admin@example.com", token: "token-admin" };

/** The GET /api/me body for a signed-in user; override fields per test. */
export function meBody(over: Record<string, unknown> = {}, user = E2E_USER) {
  return {
    uid: user.uid,
    name: user.name,
    email: user.email,
    photo_url: null,
    ai_enabled: true,
    is_admin: false,
    ai_access: "approved",
    ai_quota: { limit: 30, used: 4, resets_at: "2030-01-02T00:00:00Z" },
    ...over,
  };
}

export interface MeMocks {
  /** Number of DELETE /api/me requests seen. */
  deleted: () => number;
  /** Bodies of POST /api/me/ai-access-request. */
  accessRequests: Record<string, unknown>[];
}

/**
 * Sign in as `user` (the e2e build reads window.__TB_E2E_AUTH__) and answer GET /api/me with `me`.
 * Call before page.goto. A later signedOut() or signInAs() in the same test wins.
 */
export async function signInAs(page: Page, me: Record<string, unknown> = {}, user = E2E_USER): Promise<MeMocks> {
  await page.addInitScript((u) => {
    (window as unknown as { __TB_E2E_AUTH__: unknown }).__TB_E2E_AUTH__ = u;
  }, user);
  let deleted = 0;
  const accessRequests: Record<string, unknown>[] = [];
  await page.route("**/api/me", (route) => {
    const method = route.request().method();
    if (method === "DELETE") {
      deleted += 1;
      return route.fulfill({ status: 204 });
    }
    return json(route, meBody(me, user));
  });
  await page.route("**/api/me/ai-access-request", (route) => {
    accessRequests.push(route.request().postDataJSON() ?? {});
    return json(route, { status: "pending" });
  });
  return { deleted: () => deleted, accessRequests };
}

/** Signed out: no Firebase user. Call after mockAi (which signs in by default). */
export async function signedOut(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __TB_E2E_AUTH__: unknown }).__TB_E2E_AUTH__ = null;
  });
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
  await signInAs(page); // AI-enabled by default; specs about signed-out states call signedOut(page) afterwards
  await page.route("**/api/chat", (route) =>
    json(route, { answer: "A mocked answer.", session_id: "mock", message_id: "msg-1", trails_referenced: [], trail_ids: [] }),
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

/** A POST /api/feedback body, as the page sent it. */
export type FeedbackBody = Record<string, unknown>;

/** Capture feedback reports (answering 201) so the request never reaches the backend. Later calls replace earlier ones. */
export async function captureFeedback(page: Page, reply: { status?: number; body?: unknown; headers?: Record<string, string> } = {}) {
  const reports: FeedbackBody[] = [];
  await page.route("**/api/feedback", (route) => {
    try {
      reports.push(route.request().postDataJSON());
    } catch {
      reports.push({ unparsable: route.request().postData() ?? "" });
    }
    return route.fulfill({
      status: reply.status ?? 201,
      contentType: "application/json",
      headers: reply.headers,
      body: JSON.stringify(reply.body ?? { ok: true }),
    });
  });
  return reports;
}

const WEATHER = {
  location: "Trail area",
  lat: 38.85,
  lng: -104.88,
  current: {
    temp_f: 61,
    feels_like_f: 59,
    humidity_pct: 40,
    weather_code: 1,
    weather_desc: "Mostly clear",
    weather_icon: "S",
    wind_mph: 6,
    wind_gusts_mph: 11,
    uv_index: 5,
  },
  forecast: [0, 1, 2].map((i) => ({
    date: `2030-01-0${i + 1}`,
    weather_code: 1,
    weather_desc: "Mostly clear",
    weather_icon: "S",
    temp_high_f: 64 - i,
    temp_low_f: 40,
    precipitation_sum_in: 0,
    snowfall_sum_in: 0,
    wind_max_mph: 9,
    precipitation_prob: 5,
  })),
  safety_notes: [],
  hiking_advisory: "Good conditions.",
};

// Shapes match GET /api/trails/best-day|crowd|seasonal (backend/app/routes/trails.py); the real handlers
// call Open-Meteo, so specs that do not test them must never depend on it.
const DAYS = ["2030-01-01", "2030-01-02", "2030-01-03"];
const BEST_DAY = {
  trail_id: null,
  trail_name: "Mock Trail",
  best_date: DAYS[0],
  score: 90,
  reason: "Mild and dry.",
  daily_scores: DAYS.map((date, i) => ({ date, score: 90 - i * 10 })),
};
const CROWD = {
  trail_id: null,
  trail_name: "Mock Trail",
  target_date: DAYS[0],
  score: 30,
  level: "Moderate",
  best_time: "Anytime",
  weekly_forecast: DAYS.map((date) => ({ date, score: 30, level: "Moderate" })),
};
const SEASONAL = {
  trail_id: null,
  trail_name: "Mock Trail",
  best_months: [6, 7, 8, 9],
  worst_months: [12, 1, 2],
  monthly_scores: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), i >= 5 && i <= 8 ? 85 : 40])),
};

/**
 * Mock everything external to the app's own pages: the weather, best-day, crowd and seasonal endpoints (the backend calls Open-Meteo),
 * the warm-up ping, iNaturalist (wildlife) and Nominatim (place search). Combined with mockAi and
 * stubTiles this makes a spec independent of the network, so it runs the same on a dev database
 * and on the offline CI seed.
 */
export async function mockExternal(page: Page) {
  await page.route("**/api/weather**", (route) => json(route, WEATHER));
  await page.route("**/api/trails/best-day/**", (route) => json(route, BEST_DAY));
  await page.route("**/api/trails/crowd/**", (route) => json(route, CROWD));
  await page.route("**/api/trails/seasonal/**", (route) => json(route, SEASONAL));
  await page.route("**/api/warmup", (route) => json(route, { status: "ok" }));
  await page.route(/api\.inaturalist\.org/, (route) => json(route, { results: [] }));
  await page.route(/nominatim\.openstreetmap\.org/, (route) => json(route, []));
}

/** Tiles, AI routes, elevation and every external service mocked. Use in specs that must not touch the network. */
export async function mockAll(page: Page): Promise<AiMocks> {
  await stubTiles(page);
  const ai = await mockAi(page);
  await mockExternal(page);
  return ai;
}
