import type { Bounds } from "@/lib/search/geo";

export interface RegionCard {
  id: string;
  name: string;
  /** One short line of what is there. */
  blurb: string;
  bounds: Bounds;
}

/**
 * The region cards on the Explore home. Each is a box on the map; its trails are the ones with a
 * real point inside it, so the count on the card always equals what opens.
 */
export const REGIONS: RegionCard[] = [
  { id: "front-range", name: "Front Range", blurb: "Boulder, Denver, Golden", bounds: [[39.45, -105.5], [40.2, -104.95]] },
  { id: "rocky-mountain", name: "Rocky Mountain National Park", blurb: "Estes Park and the Divide", bounds: [[40.1, -105.95], [40.6, -105.45]] },
  { id: "colorado-springs", name: "Colorado Springs", blurb: "Pikes Peak, Garden of the Gods", bounds: [[38.6, -105.2], [39.1, -104.6]] },
  { id: "central", name: "Central Mountains", blurb: "Aspen, Vail, Summit County", bounds: [[38.9, -107.2], [39.8, -106.0]] },
  { id: "southwest", name: "Southwest", blurb: "Durango, Telluride, Ouray", bounds: [[37.0, -108.6], [38.2, -107.2]] },
  { id: "western-slope", name: "Western Slope", blurb: "Grand Junction, the canyons", bounds: [[38.6, -109.05], [39.6, -107.8]] },
  { id: "northwest", name: "Steamboat and the Northwest", blurb: "Routt National Forest", bounds: [[40.2, -107.4], [41.0, -106.4]] },
  { id: "san-luis", name: "San Luis Valley", blurb: "Great Sand Dunes, Sangre de Cristo", bounds: [[37.0, -106.5], [38.3, -105.2]] },
];
