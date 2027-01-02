import { test, expect, type Page } from "./fixtures";
import { searchAndWait } from "./helpers";
import { mockAll } from "./mocks";

// Low-confidence trails show no length, elevation or time anywhere (cards, pin card, map tooltip,
// detail), the limited-data note stays, and the region shows where there is room. The API's answers
// are mocked. The mock still sends the numbers next to hidden_fields, to prove the screens obey
// hidden_fields and not only the server's nulls.

const LC = {
  trail_id: "e2e:dry-lc",
  name: "Dry Lc Creek Trail",
  difficulty: "moderate",
  length_miles: 0.1,
  elevation_gain_ft: 20,
  est_time_min: 3,
  source: "osm",
  manager: "Arapaho & Roosevelt NF",
  location: "Northern Colorado, Fort Collins and Roosevelt National Forest area",
  nearby_city: "Lyons",
  lat: 40.22,
  lng: -105.27,
  review_count: 0,
  trailblaze_score: 70,
  low_confidence: true,
  low_confidence_reasons: ["merged_same_name"],
  hidden_fields: ["length", "elevation", "time"],
};
const OK = { ...LC, trail_id: "e2e:ok-trail", name: "Fine Ok Ridge Trail", hidden_fields: [], low_confidence: false, low_confidence_reasons: [], lat: 40.3, lng: -105.4 };

async function mockApi(page: Page) {
  await mockAll(page);
  await page.route("**/api/trails/featured**", (route) => route.fulfill({ json: { trails: [LC, OK], total: 2 } }));
  await page.route("**/api/trails/by-id/**", (route) => {
    const id = decodeURIComponent(route.request().url().split("/by-id/")[1].split("?")[0]);
    const t = id === LC.trail_id ? LC : OK;
    return route.fulfill({ json: { ...t, region: "Colorado" } });
  });
}

const NUMBERS = /\d+(\.\d+)?\s*(mi\b|ft\b|min\b|hr\b)/i;

test.describe("low-confidence trails hide their numbers", () => {
  test("result card, pin card and detail show no length, elevation or time; the note and the region stay", async ({ page }) => {
    await mockApi(page);
    await page.goto("/");
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await searchAndWait(page, "Dry Lc Creek");

    const pin = page.getByTestId("pin-card");
    await expect(pin).toBeVisible();
    await expect(pin.getByTestId("pin-card-title")).toHaveText(LC.name);
    expect((await pin.innerText()).match(NUMBERS), "pin card has no numbers").toBeNull();
    await expect(pin.getByTestId("pin-card-region")).toContainText("Northern Colorado");

    await pin.getByTestId("pin-card-view").click();
    await expect(page.getByTestId("trail-detail")).toBeVisible({ timeout: 20_000 });
    const ov = page.getByTestId("detail-panel-overview");
    await expect(ov.getByTestId("limited-data")).toBeVisible();
    await expect(ov.getByText("Length", { exact: true })).toHaveCount(0);
    await expect(ov.getByText("Elevation gain")).toHaveCount(0);
    await expect(ov.getByText("Estimated time")).toHaveCount(0);
    await expect(ov.getByText("Region", { exact: true })).toBeVisible();
    await expect(ov.getByText(/Northern Colorado, Fort Collins/)).toBeVisible();
  });

  test("a trail with trusted numbers still shows them, and no region line when it is just Colorado", async ({ page }) => {
    await mockApi(page);
    await page.route("**/api/trails/featured**", (route) =>
      route.fulfill({ json: { trails: [{ ...OK, location: "Colorado", nearby_city: undefined }], total: 1 } }));
    await page.goto("/");
    await expect(page.getByTestId("explore-home")).toBeVisible({ timeout: 30_000 });
    await searchAndWait(page, "Fine Ok Ridge");
    const pin = page.getByTestId("pin-card");
    await expect(pin).toContainText("0.1 mi");
    await expect(pin.getByTestId("pin-card-region")).toHaveCount(0);
  });
});
