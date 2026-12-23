"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiFailure, ApiResult, UseApiReturn } from "@/lib/apiFetch";

/**
 * Per-session cache for trail detail data. Successful (ok or empty) results are kept for the
 * life of the page, keyed by "<kind>:<trail ref>". A request already in flight is shared, so
 * React strict mode (effects run twice), re-renders and tab switches never repeat a call.
 * Errors are not cached: Retry runs the call again.
 */
const results = new Map<string, ApiResult<unknown>>();
const flights = new Map<string, Promise<ApiResult<unknown>>>();

/** Run `fn` once per key: cached result, else the in-flight promise, else a new call. */
export function sessionFetch<T>(key: string, fn: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  const hit = results.get(key);
  if (hit) return Promise.resolve(hit as ApiResult<T>);
  const flying = flights.get(key);
  if (flying) return flying as Promise<ApiResult<T>>;
  const p = fn().then(
    (r) => {
      if (r.status !== "error") results.set(key, r);
      return r;
    },
    () => {
      // fn never rejects by contract; treat a throw as a failed call.
      const failure: ApiFailure = { status: "error", kind: "server", message: "" };
      return failure as ApiResult<T>;
    },
  );
  flights.set(key, p);
  const clear = () => {
    if (flights.get(key) === p) flights.delete(key);
  };
  p.then(clear, clear);
  return p;
}

export function peekSession<T>(key: string): ApiResult<T> | undefined {
  return results.get(key) as ApiResult<T> | undefined;
}

export function dropSession(key: string): void {
  results.delete(key);
}

/** Test seam. */
export function resetSessionCache(): void {
  results.clear();
  flights.clear();
}

/**
 * Load `fn` when `key` is non-null (null = idle, nothing fetched), cached for the session.
 * `reload()` drops the cached value and fetches again (after a successful submit);
 * `retry()` is the same for the Retry button.
 */
export function useSessionApi<T>(key: string | null, fn: () => Promise<ApiResult<T>>): UseApiReturn<T> & { reload(): void } {
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ key: string; attempt: number; result: ApiResult<T> } | null>(null);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    if (key === null) return;
    let current = true;
    sessionFetch(key, () => fnRef.current()).then((result) => {
      if (current) setSettled({ key, attempt, result });
    });
    return () => {
      current = false;
    };
  }, [key, attempt]);

  const reload = useCallback(() => {
    if (key !== null) dropSession(key);
    setAttempt((n) => n + 1);
  }, [key]);

  if (key === null) return { state: "idle", retry: reload, reload };
  const cached = peekSession<T>(key);
  const r = cached ?? (settled && settled.key === key && settled.attempt === attempt ? settled.result : undefined);
  if (!r) return { state: "loading", retry: reload, reload };
  if (r.status === "error") return { state: "error", error: r, retry: reload, reload };
  return { state: r.status, data: r.data, retry: reload, reload };
}
