"use client";

import { useEffect, useReducer } from "react";
import { fetchPreviews } from "@/lib/api";

type Paths = [number, number][][];

/** trail_id -> simplified route, or null when the server has no route for it. */
const cache = new Map<string, Paths | null>();
const failed = new Set<string>();
const inflight = new Map<string, Promise<void>>();

export type PreviewState = { state: "loading" } | { state: "ok"; paths: Paths } | { state: "none" } | { state: "error" };

export function previewOf(id: string): PreviewState {
  if (cache.has(id)) {
    const p = cache.get(id);
    return p ? { state: "ok", paths: p } : { state: "none" };
  }
  return failed.has(id) ? { state: "error" } : { state: "loading" };
}

/** One request for every id not known yet (at most 12 per request). */
export function loadPreviews(ids: string[]): Promise<void> {
  const need = [...new Set(ids)].filter((id) => !cache.has(id) && !inflight.has(id));
  const waiting = ids.map((id) => inflight.get(id)).filter((p): p is Promise<void> => !!p);
  const jobs: Promise<void>[] = [...waiting];
  for (let i = 0; i < need.length; i += 12) {
    const chunk = need.slice(i, i + 12);
    const job = fetchPreviews(chunk).then((res) => {
      if (res.status === "error") {
        chunk.forEach((id) => failed.add(id));
        return;
      }
      const got = new Map((res.data?.previews ?? []).map((p) => [p.trail_id, p.paths] as const));
      for (const id of chunk) {
        failed.delete(id);
        cache.set(id, got.get(id) ?? null);
      }
    });
    chunk.forEach((id) => inflight.set(id, job));
    jobs.push(job.finally(() => chunk.forEach((id) => inflight.delete(id))));
  }
  return Promise.all(jobs).then(() => undefined);
}

/** Route previews for these trails: one batch request for whatever is not cached; rerenders when it lands. */
export function usePreviews(ids: string[], enabled = true): (id: string) => PreviewState {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const key = ids.join(",");
  useEffect(() => {
    if (!enabled || ids.length === 0) return;
    if (ids.every((id) => cache.has(id))) return;
    let live = true;
    void loadPreviews(ids).then(() => live && bump());
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return previewOf;
}
