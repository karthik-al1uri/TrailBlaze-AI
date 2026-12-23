import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./fixtures";
import { mockAll } from "./mocks";

// Crawl test (Stage 3 phase 7): open 200 trails, picked with a fixed seed, and check each detail for
// the problems the audit found. Tagged @crawl and NOT part of @ci: it needs the full local trail
// database. Run it with `npm run e2e:crawl` (desktop project only, to keep the time sane).
// The AI routes, weather and every other external service are mocked; the trail data, geometry and
// GPX come from the real backend. All failures are collected into one summary and written to
// test-results/crawl-report.json; the test fails at the end if there is any.

const SEED = 20261223;
const SAMPLE = 200;
const UNRATED_SHARE = 30; // at least this many sampled trails have no difficulty rating
const ROUTE_EVERY = 10; // also open the Route tab for every 10th trail
const MAX_DETAIL_CALLS = 4;
// Similar, Nearby and Photos load only after the "Show similar and nearby trails" click, so none of
// them may appear among the calls on open (lazy_calls must be 0 for every trail).
const LAZY_CALL = /^(GET|POST) \/api\/(trails\/(similar|nearby)\/|photos)/;
const REPORT = path.join(__dirname, "..", "test-results", "crawl-report.json");

interface Listed {
  trail_id?: string;
  name: string;
  source?: string;
  difficulty?: string;
}

/** mulberry32: a small deterministic PRNG, so the same seed always picks the same trails. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: T[], rnd: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const isUnrated = (t: Listed) => !["easy", "moderate", "hard"].includes((t.difficulty ?? "").trim().toLowerCase());
const sourceOf = (t: Listed) => (t.source ?? "unknown").toLowerCase();

/** SAMPLE trails: UNRATED_SHARE unrated ones first, then an equal share per source (a small source gives its room to the others). */
function pickSample(all: Listed[], seed = SEED, n = SAMPLE): Listed[] {
  const rnd = prng(seed);
  const pool = all.filter((t) => t.trail_id).sort((a, b) => (a.trail_id as string).localeCompare(b.trail_id as string));
  const picked: Listed[] = shuffled(pool.filter(isUnrated), rnd).slice(0, Math.min(UNRATED_SHARE, n));
  const taken = new Set(picked.map((t) => t.trail_id));
  const bySource = new Map<string, Listed[]>();
  for (const t of pool) {
    if (taken.has(t.trail_id)) continue;
    const key = sourceOf(t);
    bySource.set(key, [...(bySource.get(key) ?? []), t]);
  }
  const lists = [...bySource.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, l]) => shuffled(l, rnd));
  // Round-robin across the sources until the sample is full.
  for (let round = 0; picked.length < n && lists.some((l) => l.length > round); round++) {
    for (const l of lists) {
      if (picked.length >= n) break;
      if (l[round]) picked.push(l[round]);
    }
  }
  return picked;
}

test.describe("crawl @crawl", () => {
  test.setTimeout(45 * 60_000);

  test(`${SAMPLE} trails (seed ${SEED}): detail renders cleanly`, async ({ page, request }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop", "the crawl runs on the desktop project only");
    await mockAll(page);

    const listRes = await request.get("/api/trails/featured");
    expect(listRes.ok()).toBe(true);
    const all = ((await listRes.json()) as { trails: Listed[] }).trails;
    const sample = pickSample(all);
    expect(sample.length).toBe(SAMPLE);
    expect(sample.map((t) => t.trail_id)).toContain(sample[0].trail_id);

    // What the page does while a trail is open. Reset for every trail.
    let errors: string[] = [];
    let calls: string[] = [];
    const origin = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3000").origin;
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text().slice(0, 200)}`);
    });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.origin !== origin || !u.pathname.startsWith("/api/")) return;
      // The Explore tab under the detail loads the list and recent conditions; they are not the detail's calls.
      if (/^\/api\/(warmup|client-errors|trails\/featured|conditions\/recent)$/.test(u.pathname)) return;
      calls.push(`${r.method()} ${u.pathname}`);
    });

    const report: {
      trail_id: string;
      name: string;
      source: string;
      difficulty: string;
      route_tab: boolean;
      detail_calls: number;
      lazy_calls: number;
      problems: string[];
    }[] = [];

    async function inspect(problems: string[], where: string) {
      const detail = page.getByTestId("trail-detail");
      const text = await detail.innerText();
      if (/out\s*(&|and)\s*back/i.test(text)) problems.push(`${where}: shows "Out & back"`);
      if (/(^|\s)-\d+\s*(min|hr)/.test(text)) problems.push(`${where}: negative duration in the text`);
      const est = await detail.getByText("Estimated time").locator("xpath=following-sibling::dd").allInnerTexts();
      for (const e of est) if (e.trim().startsWith("-")) problems.push(`${where}: estimated time "${e.trim()}" is negative`);
      const broken = await page.evaluate(() =>
        Array.from(document.images)
          .filter((i) => i.currentSrc && i.complete && i.naturalWidth === 0)
          .map((i) => i.currentSrc.slice(0, 120)),
      );
      for (const src of broken) problems.push(`${where}: broken image ${src}`);
    }

    for (const [i, t] of sample.entries()) {
      const id = t.trail_id as string;
      errors = [];
      calls = [];
      const problems: string[] = [];
      let routeTab = false;
      let onOpen = 0; // calls counted when the detail has settled, before any tab is touched
      let lazyOnOpen = 0;
      try {
        await page.goto(`/?trail=${encodeURIComponent(id)}`);
        await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
        const title = ((await page.getByTestId("detail-title").textContent()) ?? "").trim();
        if (!title) problems.push("no name heading");
        else if (title.toLowerCase() !== t.name.trim().toLowerCase()) problems.push(`heading "${title}" differs from the list name "${t.name}"`);
        // The summary card settles when narrate (mocked) has answered; then let the geometry and weather calls finish.
        await expect(page.getByTestId("ai-summary")).not.toHaveAttribute("aria-busy", "true", { timeout: 20_000 });
        await page.waitForLoadState("networkidle", { timeout: 20_000 });
        const opened = calls.filter((c) => !LAZY_CALL.test(c));
        onOpen = opened.length;
        lazyOnOpen = calls.length - opened.length;
        if (lazyOnOpen > 0) problems.push(`${lazyOnOpen} Similar/Nearby/Photos call(s) fired on open without a click`);
        if (opened.length > MAX_DETAIL_CALLS) problems.push(`${opened.length} detail API calls on open (max ${MAX_DETAIL_CALLS}): ${opened.join(", ")}`);
        await inspect(problems, "overview");

        if (i % ROUTE_EVERY === 0) {
          routeTab = true;
          await page.getByTestId("detail-tab-route").click();
          const panel = page.getByTestId("detail-panel-route");
          await expect(panel).toBeVisible();
          // Settled: the loading status is gone (profile, "No route yet", or an error with Retry).
          await expect(panel.getByRole("status").filter({ hasText: /^Loading/ })).toHaveCount(0, { timeout: 30_000 });
          await page.waitForLoadState("networkidle", { timeout: 20_000 });
          if (await panel.getByTestId("error-retry").count()) problems.push("route: the Route tab shows an error with Retry");
          await inspect(problems, "route");
        }
      } catch (e) {
        problems.push(`crawl error: ${(e as Error).message.split("\n")[0].slice(0, 200)}`);
      }
      for (const err of errors) problems.push(err);
      report.push({
        trail_id: id,
        name: t.name,
        source: sourceOf(t),
        difficulty: isUnrated(t) ? "unrated" : (t.difficulty as string).toLowerCase(),
        route_tab: routeTab,
        detail_calls: onOpen,
        lazy_calls: lazyOnOpen,
        problems,
      });
    }

    const tally = (values: string[]) => {
      const out: Record<string, number> = {};
      for (const v of values) out[v] = (out[v] ?? 0) + 1;
      return out;
    };
    const failures = report.filter((r) => r.problems.length > 0);
    const summary = {
      seed: SEED,
      sampled: report.length,
      route_tab_opened: report.filter((r) => r.route_tab).length,
      by_source: tally(report.map((r) => r.source)),
      by_difficulty: tally(report.map((r) => r.difficulty)),
      max_detail_calls: Math.max(...report.map((r) => r.detail_calls)),
      trails_with_lazy_calls_on_open: report.filter((r) => r.lazy_calls > 0).length,
      failed: failures.length,
      failures: failures.map((r) => ({ trail_id: r.trail_id, name: r.name, source: r.source, problems: r.problems })),
      trails: report.map((r) => r.trail_id),
    };
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, JSON.stringify(summary, null, 2));
    console.log(
      `crawl: ${summary.sampled} trails, ${summary.failed} with problems, by source ${JSON.stringify(summary.by_source)}, max detail calls ${summary.max_detail_calls}`,
    );

    const lines = failures.map((f) => `${f.trail_id} (${f.name}): ${f.problems.join("; ")}`);
    expect(lines, `${failures.length} of ${report.length} trails had problems; see test-results/crawl-report.json`).toEqual([]);
  });
});
