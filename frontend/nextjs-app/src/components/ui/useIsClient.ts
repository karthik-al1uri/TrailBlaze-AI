import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/** True after hydration; lets portals render without a hydration mismatch. */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
