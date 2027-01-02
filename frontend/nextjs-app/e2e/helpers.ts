import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

// Shared helpers for the flow, a11y and crawl specs.

/** Mesa Trail: in the dev database and in the CI seed (every seeded trail with a location has stored geometry: make_ci_geometry.py, so e2e never fetches routes live). */
export const MESA = "cotrex:28996873";

export const isMobile = (testInfo: { project: { name: string } }) => testInfo.project.name === "mobile";

export async function waitForList(page: Page) {
  await expect(page.getByTestId("trail-card").first()).toBeAttached({ timeout: 30_000 });
}

/** Run a search from the Explore box (Enter), as a user would. */
export async function search(page: Page, text: string) {
  const box = page.getByTestId("explore-search");
  await box.fill(text);
  await box.press("Enter");
}

/** Search and wait until the result has arrived (the count line stops saying "Searching"). */
export async function searchAndWait(page: Page, text: string) {
  await search(page, text);
  // Visible first: `not.toHaveText` also passes while the element is still absent (before the search starts).
  await expect(page.getByTestId("results-count")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("results-count")).not.toHaveText("Searching…", { timeout: 20_000 });
}

/** Great-circle distance in miles. */
export function miles(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 3959 * Math.asin(Math.sqrt(h));
}

export interface ApiTrail {
  trail_id?: string;
  name: string;
  difficulty?: string;
  length_miles?: number;
  dogs?: string;
  lat: number;
  lng: number;
  trailblaze_score?: number;
}

/** Every trail, as the app gets it. Only trails with a real point (inside Colorado, not a shared fallback point) are drawn. */
export async function realTrails(page: Page): Promise<ApiTrail[]> {
  const all = ((await (await page.request.get("/api/trails/featured")).json()).trails ?? []) as ApiTrail[];
  const shared = new Map<string, number>();
  const key = (t: ApiTrail) => `${t.lat.toFixed(4)},${t.lng.toFixed(4)}`;
  const inCo = (t: ApiTrail) => t.lat >= 36.9 && t.lat <= 41.1 && t.lng >= -109.2 && t.lng <= -101.9;
  for (const t of all) if (inCo(t)) shared.set(key(t), (shared.get(key(t)) ?? 0) + 1);
  return all.filter((t) => inCo(t) && (shared.get(key(t)) ?? 0) < 6);
}

export const BOULDER = { lat: 40.0244, lng: -105.2513 };

/** On mobile Explore opens at peek; raise the sheet to half so the list is on screen. No-op on desktop. */
export async function raiseSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  if ((await panel.getAttribute("data-snap")) === "peek" && (await page.getByTestId("sheet-handle").isVisible())) {
    await page.getByTestId("sheet-handle").click();
    await expect(panel).toHaveAttribute("data-snap", "half");
  }
}

/** Raise the mobile sheet to full (it scrolls only at full). No-op on desktop. */
export async function fullSheet(page: Page) {
  const panel = page.getByTestId("app-panel");
  const handle = page.getByTestId("sheet-handle");
  if (!(await handle.isVisible())) return;
  for (let i = 0; i < 3 && (await panel.getAttribute("data-snap")) !== "full"; i++) {
    const before = await panel.getAttribute("data-snap");
    await handle.click();
    await expect(panel).not.toHaveAttribute("data-snap", before ?? "");
  }
  await expect(panel).toHaveAttribute("data-snap", "full");
}

/** Open a trail by its shared link and wait for the detail. */
export async function openTrail(page: Page, id: string = MESA) {
  await page.goto(`/?trail=${encodeURIComponent(id)}`);
  await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("detail-title")).toBeVisible();
}

export const detailTab = (page: Page, name: "overview" | "route" | "conditions" | "reviews") =>
  page.getByTestId(`detail-tab-${name}`);

/** The first run of digits in an element's text ("1,234" -> 1234). */
export const num = (text: string | null) => Number((text ?? "").replace(/[^0-9]/g, ""));
// The app never shows how many trails there are, so tests read two invisible hooks: the result list's
// data-total and the map's data-pin-total (every trail the pin layer holds, in view or not).
const hook = (page: Page, testId: string, attr: string) =>
  page.evaluate(([id, a]) => Number(document.querySelector(`[data-testid="${id}"]`)?.getAttribute(a) ?? 0), [testId, attr]);
export const listCount = (page: Page) => hook(page, "trail-list", "data-total");
export const mapCount = (page: Page) => hook(page, "trail-map", "data-pin-total");
/** Every trail in the pin layer (not drawn as text anywhere). */
export const pinTotal = mapCount;

/** The list and the map hold the same trails (and as many as `expected` when given); returns that number. */
export async function expectSameCount(page: Page, expected?: number) {
  await expect
    .poll(
      async () => {
        const [l, m] = [await listCount(page), await mapCount(page)];
        return l === m && (expected === undefined || l === expected);
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  return listCount(page);
}

/**
 * The card whose heading is exactly `name`. The list is virtualized, so scroll the results pane in
 * page-sized steps from the top until the card is rendered (bounded; never a fixed sleep).
 */
export async function findCard(page: Page, name: string): Promise<Locator> {
  const card = page.getByTestId("trail-card").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const pane = page.locator("#results");
  await pane.evaluate((el) => (el.scrollTop = 0));
  for (let i = 0; i < 400; i++) {
    if ((await card.count()) > 0) return card.first();
    const more = await pane.evaluate((el) => {
      const before = el.scrollTop;
      el.scrollTop += el.clientHeight;
      return el.scrollTop > before;
    });
    // Let the virtualizer render the new rows before looking again.
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    if (!more && (await card.count()) === 0) break;
  }
  await expect(card.first()).toBeVisible();
  return card.first();
}

/** Let every finite animation and transition on the page finish (a card sliding in, a sheet gliding). */
export async function settle(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

/** Axe on the current screen: fails on any critical or serious violation, listing the rule and nodes. */
export async function expectNoSeriousA11y(page: Page, scope?: string, anyImpact = false) {
  // Axe reads colors, so let finite transitions (sheets sliding in, fades) finish first.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  const builder = new AxeBuilder({ page });
  if (scope) builder.include(scope);
  const results = await builder.analyze();
  const bad = results.violations.filter((v) => anyImpact || v.impact === "critical" || v.impact === "serious");
  expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
}

/** Click "Show similar and nearby trails" (Similar, Nearby and Photos load only after this click). */
export async function showMoreTrails(page: Page) {
  await fullSheet(page);
  const button = page.getByTestId("show-more-trails");
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await expect(button).toHaveCount(0);
}
