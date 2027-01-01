/** Calls `onStall` when `arm()` was not called again within `ms`. Every received byte re-arms it. */
export function createStallTimer(ms: number, onStall: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    arm() {
      clearTimeout(timer);
      timer = setTimeout(onStall, ms);
    },
    stop() {
      clearTimeout(timer);
    },
  };
}
