"use client";

import { useSyncExternalStore } from "react";
import { SKI_KEY } from "./skiInit";

const EVENT = "trailblaze-ski-style";

/**
 * "Ski-style difficulty": green circle, blue square, black diamond instead of the app's difficulty
 * colors. Off by default. The choice lives in this browser only (no account) and is mirrored as
 * data-ski="1" on <html>, so pins, badges and the legend switch with CSS alone and never flash.
 */
export function readSkiStyle(): boolean {
  return typeof document !== "undefined" && document.documentElement.getAttribute("data-ski") === "1";
}

export function setSkiStyle(on: boolean) {
  const root = document.documentElement;
  if (on) root.setAttribute("data-ski", "1");
  else root.removeAttribute("data-ski");
  try {
    if (on) localStorage.setItem(SKI_KEY, "1");
    else localStorage.removeItem(SKI_KEY);
  } catch {
    // Private mode or a full quota: the choice applies for this visit only.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}

export function useSkiStyle(): boolean {
  return useSyncExternalStore(subscribe, readSkiStyle, () => false);
}
