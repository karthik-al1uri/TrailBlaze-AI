"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { reportApiError } from "./clientErrors";
import { getIdToken } from "./auth";
import { ERROR_COPY, FORBIDDEN_COPY, type ApiErrorKind } from "./copy";
import { noteRequestOutcome } from "./network";

export type { ApiErrorKind } from "./copy";

export type ApiOk<T> = { status: "ok"; data: T };
export type ApiEmpty<T> = { status: "empty"; data: T };
export type ApiFailure = {
  status: "error";
  kind: ApiErrorKind;
  message: string;
  retryAfterS?: number;
  /** The server's machine reason for a 403 or 429 (`ai_not_enabled`, `admin_only`, `user_quota`). */
  reason?: string;
};
export type ApiResult<T> = ApiOk<T> | ApiEmpty<T> | ApiFailure;

export interface ApiFetchInit<T> extends RequestInit {
  /** Treat a 200 response as `empty` when this returns true. */
  isEmpty?: (data: T) => boolean;
  /** Abort after this many ms (default 15000). Aborting reports `offline`. */
  timeoutMs?: number;
  /** When set, a 404 becomes `{status:"empty", data: emptyOn404}` instead of `not_found`. */
  emptyOn404?: T;
  /**
   * Send `Authorization: Bearer <ID token>`. "required" fails with `auth_required` (no request) when
   * signed out; "optional" sends the token when there is one.
   */
  auth?: "required" | "optional";
}

const DEFAULT_TIMEOUT_MS = 15000;

export function apiError(kind: ApiErrorKind, message?: string, retryAfterS?: number, reason?: string): ApiFailure {
  const out: ApiFailure = { status: "error", kind, message: message || ERROR_COPY[kind] };
  if (retryAfterS !== undefined) out.retryAfterS = retryAfterS;
  if (reason) out.reason = reason;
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

/** The parsed JSON body of an error response, or null when it has none. */
function jsonBodyOf(text: string, contentType: string): { detail?: unknown; reason?: unknown } | null {
  if (!/json/i.test(contentType) || !text) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}

/**
 * True when an error response came from the proxy or a gateway in front of the backend, not from
 * the backend itself. Next's rewrite proxy answers 500 with an empty content type and the text
 * "Internal Server Error" when the upstream is down; Vercel and Cloud Run answer 502/503/504 with
 * HTML or plain text. The backend always sends JSON for 502/503/504 (FastAPI HTTPException) and
 * `text/plain` for an unhandled 500 (Starlette), so those stay `server`.
 */
function isGatewayFailure(status: number, contentType: string, json: unknown): boolean {
  if (json) return false;
  if (status === 502 || status === 503 || status === 504) return !/json/i.test(contentType);
  if (status === 500) return contentType === "" || /html/i.test(contentType);
  return false;
}

/**
 * One fetch with timeout and classification. Never throws.
 * `path` is a same-origin path (proxied to the service) or an absolute URL.
 */
export async function apiFetch<T>(path: string, init: ApiFetchInit<T> = {}): Promise<ApiResult<T>> {
  const { isEmpty, timeoutMs = DEFAULT_TIMEOUT_MS, emptyOn404, signal: outer, auth, ...req } = init;
  const startedAt = Date.now();
  let token: string | null = null;
  if (auth) {
    token = await getIdToken();
    if (!token && auth === "required") return apiError("auth_required");
  }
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
    const send = (bearer: string | null) => {
      const headers = new Headers(req.headers);
      if (bearer) headers.set("Authorization", `Bearer ${bearer}`);
      return fetch(path, { ...req, headers, signal: controller.signal });
    };
    let res: Response;
    try {
      res = await send(token);
      if (res.status === 401 && token) {
        // The token may have just expired: refresh it once and retry.
        const fresh = await getIdToken(true);
        if (fresh && fresh !== token) res = await send(fresh);
      }
    } catch {
      // Network failure, timeout or abort: expected when offline, so stay quiet. An abort by the
      // caller (navigating away) says nothing about the connection.
      if (!outer?.aborted) noteRequestOutcome(true, startedAt);
      return apiError("offline");
    }

    if (res.ok) {
      noteRequestOutcome(false, startedAt);
      let data: T;
      try {
        const text = await res.text();
        data = (text ? JSON.parse(text) : null) as T;
      } catch {
        console.warn("apiFetch: unreadable response", path.split("?")[0]);
        reportApiError(path, res.status);
        return apiError("server");
      }
      return isEmpty && isEmpty(data) ? { status: "empty", data } : { status: "ok", data };
    }

    let text = "";
    try {
      text = await res.text();
    } catch {
      // body unreadable: classify on the status alone
    }
    const contentType = res.headers.get("Content-Type") ?? "";
    const json = jsonBodyOf(text, contentType);
    if (isGatewayFailure(res.status, contentType, json)) {
      noteRequestOutcome(true, startedAt);
      return apiError("offline");
    }
    noteRequestOutcome(false, startedAt);

    if (res.status === 404) {
      return emptyOn404 !== undefined
        ? { status: "empty", data: emptyOn404 }
        : apiError("not_found");
    }
    if (res.status === 401) return apiError("auth_required");
    if (res.status === 403) {
      const reason = typeof json?.reason === "string" ? json.reason : undefined;
      return apiError("forbidden", reason ? FORBIDDEN_COPY[reason] : undefined, undefined, reason);
    }
    if (res.status === 429) {
      const detail = typeof json?.detail === "string" && json.detail ? json.detail : undefined;
      const reason = typeof json?.reason === "string" ? json.reason : undefined;
      return apiError("rate_limited", detail, parseRetryAfter(res.headers.get("Retry-After")), reason);
    }
    if (res.status === 409 && json?.reason === "review_exists") return apiError("bad_request", undefined, undefined, "review_exists");
    if (res.status === 503 && json?.reason === "assistant_unavailable") return apiError("unavailable");
    if (res.status >= 500) {
      console.warn("apiFetch: server error", res.status, path.split("?")[0]);
      reportApiError(path, res.status);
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
