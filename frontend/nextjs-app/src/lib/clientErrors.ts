/**
 * Client error reporting: POST /api/client-errors with a small, anonymous payload.
 *
 * Rules:
 * - Only unexpected failures: window errors, unhandled rejections, React render errors and API
 *   `server`-kind failures. Expected outcomes (empty, not found, offline, rate limited,
 *   unavailable) are never reported.
 * - Identical reports are sent once; at most MAX_REPORTS per page load.
 * - `page` keeps the path and only the `trail` / `tab` query params. Nothing the user typed
 *   (chat, reviews, search) is ever read here: only error messages and stacks from our own code.
 * - Errors in the reporter itself are swallowed; it can never throw or loop.
 */

export type ClientErrorKind = "js_error" | "unhandled_rejection" | "render_error" | "api_error";

export interface ClientErrorReport {
  kind: ClientErrorKind;
  message: string;
  stack?: string;
  page: string;
  trail_id?: string;
  viewport: string;
  app_version: string;
  api_path?: string;
  status?: number;
}

export const MAX_REPORTS = 10;
const ENDPOINT = "/api/client-errors";
export const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || "dev";

const sent = new Set<string>();
let count = 0;
let installed = false;

/** Messages that carry no information or come from the browser itself, not from our code. */
const IGNORED = [/^Script error\.?$/i, /ResizeObserver loop/i];

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

/** The page (path plus only the trail and tab params) and the trail id, as every report sends them. */
export function pageInfo(): { page: string; trail_id?: string } {
  const url = new URL(window.location.href);
  const keep = new URLSearchParams();
  for (const k of ["trail", "tab"]) {
    const v = url.searchParams.get(k);
    if (v) keep.set(k, v);
  }
  const qs = keep.toString();
  const trail = keep.get("trail") ?? undefined;
  return {
    page: clip(`${url.pathname}${qs ? `?${qs}` : ""}`, 300),
    ...(trail ? { trail_id: clip(trail, 100) } : {}),
  };
}

function send(report: ClientErrorReport): void {
  const body = JSON.stringify(report);
  try {
    if (typeof navigator.sendBeacon === "function") {
      if (navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }))) return;
    }
    void fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Reporting must never throw.
  }
}

/** Build, dedupe, cap and send. Returns true when a report went out. */
export function report(
  kind: ClientErrorKind,
  message: string,
  extra: { stack?: string; api_path?: string; status?: number } = {},
): boolean {
  if (typeof window === "undefined") return false;
  try {
    const msg = clip(message || "Unknown error", 500);
    if (IGNORED.some((re) => re.test(msg))) return false;
    const key = `${kind}|${msg}|${extra.api_path ?? ""}|${extra.status ?? ""}`;
    if (sent.has(key) || count >= MAX_REPORTS) return false;
    sent.add(key);
    count += 1;
    const out: ClientErrorReport = {
      kind,
      message: msg,
      ...pageInfo(),
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      app_version: clip(APP_VERSION, 40),
    };
    if (extra.stack) out.stack = clip(extra.stack, 4000);
    if (extra.api_path) out.api_path = clip(extra.api_path.split("?")[0], 200);
    if (typeof extra.status === "number") out.status = extra.status;
    send(out);
    return true;
  } catch {
    return false;
  }
}

function describe(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) return { message: `${reason.name}: ${reason.message}`, stack: reason.stack };
  if (typeof reason === "string") return { message: reason };
  return { message: "Non-error rejection" };
}

export function reportRenderError(error: unknown, componentStack?: string | null): void {
  const d = describe(error);
  report("render_error", d.message, { stack: [d.stack, componentStack].filter(Boolean).join("\n") || undefined });
}

/** An API call that failed with a server error (5xx with a backend body, or an unreadable 200). */
export function reportApiError(apiPath: string, status: number): void {
  // Same-origin paths only, query dropped; absolute URLs are third parties, not ours.
  if (!apiPath.startsWith("/")) return;
  const path = apiPath.split("?")[0];
  report("api_error", `API ${path} failed with status ${status}`, { api_path: path, status });
}

/** Install the window-level handlers once. */
export function installClientErrorHandlers(): void {
  if (typeof window === "undefined" || installed) return;
  installed = true;
  window.addEventListener("error", (e) => {
    const err = e.error as unknown;
    const d = err ? describe(err) : { message: e.message };
    report("js_error", d.message, { stack: d.stack });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const d = describe(e.reason);
    report("unhandled_rejection", d.message, { stack: d.stack });
  });
}

/** Test seam. */
export function resetClientErrors(): void {
  sent.clear();
  count = 0;
}
