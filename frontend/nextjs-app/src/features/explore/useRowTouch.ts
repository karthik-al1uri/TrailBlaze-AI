import type { CSSProperties } from "react";
import { useAppStore } from "@/store/app";

/**
 * Style for a sideways-scrolling row inside the sheet. Below full the sheet owns vertical drags
 * (they move the sheet), so the row only pans sideways; at full a drag on it scrolls the page.
 */
export function useRowTouch(): CSSProperties {
  const full = useAppStore((s) => s.sheetSnap === "full");
  return { touchAction: full ? "auto" : "pan-x" };
}
