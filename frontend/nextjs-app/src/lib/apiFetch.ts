"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ERROR_COPY, type ApiErrorKind } from "./copy";

export type { ApiErrorKind } from "./copy";

export type ApiOk<T> = { status: "ok"; data: T };
export type ApiEmpty<T> = { status: "empty"; data: T };
export type ApiFailure = {
  status: "error";
  kind: ApiErrorKind;
  message: string;
  retryAfterS?: number;
};
export type ApiResult<T> = ApiOk<T> | ApiEmpty<T> | ApiFailure;

export interface ApiFetchInit<T> extends RequestInit {
  /** Treat a 200 response as `empty` when this returns true. */
  isEmpty?: (data: T) => boolean;
  /** Abort after this many ms (default 15000). Aborting reports `offline`. */
  timeoutMs?: number;
  /** When set, a 404 becomes `{status:"empty", data: emptyOn404}` instead of `not_found`. */
  emptyOn404?: T;
}

const DEFAULT_TIMEOUT_MS = 15000;

export function apiError(kind: ApiErrorKind, message?: string, retryAfterS?: number): ApiFailure {
  const out: ApiFailure = { status: "error", kind, message: message || ERROR_COPY[kind] };
  if (retryAfterS !== undefined) out.retryAfterS = retryAfterS;
  return out;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const when = Date.parse(value);
  if (!Number.isNaN(when)) return Math.max(0, Math.ceil((when - Date.now()) / 1000));
  return undefined;
}

async function detailOf(res: Response): Promise<string | undefined> {
  try {
    const body = await res.json();
    if (typeof body?.detail === "string" && body.detail) return body.detail;
  } catch {
    // no readable body
  }
  return undefined;
}

/**
 * One fetch with timeout and classification. Never throws.
 * `path` is a same-origin path (proxied to the service) or an absolute URL.
 */
export async function apiFetch<T>(path: string, init: ApiFetchInit<T> = {}): Promise<ApiResult<T>> {
  const { isEmpty, timeoutMs = DEFAULT_TIMEOUT_MS, emptyOn404, signal: outer, ...req } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onOuterAbort, { once: true });
  }

  try {
    let res: Response;
    try {
      res = await fetch(path, { ...req, signal: controller.signal });
    } catch {
      // Network failure, timeout or abort: expected when offline, so stay quiet.
      return apiError("offline");
    }

    if (res.ok) {
      let data: T;
      try {
        const text = await res.text();
        data = (text ? JSON.parse(text) : null) as T;
      } catch {
        console.warn("apiFetch: unreadable response", path.split("?")[0]);
        return apiError("server");
      }
      return isEmpty && isEmpty(data) ? { status: "empty", data } : { status: "ok", data };
    }

    if (res.status === 404) {
      return emptyOn404 !== undefined
        ? { status: "empty", data: emptyOn404 }
        : apiError("not_found");
    }
    if (res.status === 429) {
      return apiError("rate_limited", await detailOf(res), parseRetryAfter(res.headers.get("Retry-After")));
    }
    if (res.status === 503) return apiError("unavailable");
    if (res.status >= 500) {
      console.warn("apiFetch: server error", res.status, path.split("?")[0]);
      return apiError("server");
    }
    return apiError("bad_request");
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuterAbort);
  }
}

/** Transform the data of a successful result; errors pass through. Empty stays empty unless `isEmpty` says otherwise. */
export function mapResult<T, U>(
  r: ApiResult<T>,
  fn: (data: T) => U,
  isEmpty?: (data: U) => boolean,
): ApiResult<U> {
  if (r.status === "error") return r;
  const data = fn(r.data);
  if (r.status === "empty" || (isEmpty && isEmpty(data))) return { status: "empty", data };
  return { status: "ok", data };
}

/** Data of an ok or empty result, or the fallback for errors. */
export function dataOr<T, F>(r: ApiResult<T>, fallback: F): T | F {
  return r.status === "error" ? fallback : r.data;
}

// --- useApi ---

const inflight = new Map<string, Promise<ApiResult<unknown>>>();

export type UseApiState = "idle" | "loading" | ApiResult<unknown>["status"];

export interface UseApiReturn<T> {
  state: UseApiState;
  data?: T;
  error?: ApiFailure;
  retry(): void;
}

/**
 * Run `fn` whenever `key` changes. `key === null` means idle. Identical keys
 * in flight share one promise (so strict-mode double effects fire once), and
 * a response for a key that is no longer current is ignored.
 */
export function useApi<T>(key: string | null, fn: () => Promise<ApiResult<T>>): UseApiReturn<T> {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; attempt: number; result: ApiResult<T> } | null>(null);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    if (key === null) return;
    let current = true;
    const flightKey = `${key}#${attempt}`;
    let p = inflight.get(flightKey) as Promise<ApiResult<T>> | undefined;
    if (!p) {
      p = fnRef.current();
      inflight.set(flightKey, p);
      const clear = () => {
        if (inflight.get(flightKey) === p) inflight.delete(flightKey);
      };
      p.then(clear, clear);
    }
    p.then((result) => {
      if (current) setSettled({ key, attempt, result });
    });
    return () => {
      current = false;
    };
  }, [key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (key === null) return { state: "idle", retry };
  if (!settled || settled.key !== key || settled.attempt !== attempt) return { state: "loading", retry };
  const r = settled.result;
  if (r.status === "error") return { state: "error", error: r, retry };
  return { state: r.status, data: r.data, retry };
}
