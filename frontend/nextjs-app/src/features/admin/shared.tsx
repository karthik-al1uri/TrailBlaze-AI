"use client";

import type { ReactNode } from "react";
import { EmptyState, ErrorState, LoadingStatus, Skeleton } from "@/components/ui";
import { adminGet } from "@/lib/adminApi";
import { useApi } from "@/lib/apiFetch";
import { useAuth } from "@/lib/auth";
import { COPY } from "@/lib/copy";

export const dateTime = (iso: string | null | undefined): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "Never";
};

export const dateOnly = (iso: string | null | undefined): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
    : "Never";
};

/** "2026-12-05" as "Dec 5", without a time zone shift. */
export const dayLabel = (day: string): string => {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};

/** A table that scrolls sideways inside its own box, so the page never scrolls sideways. */
export function TableScroll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto rounded-lg border border-border bg-surface"
    >
      {children}
    </div>
  );
}

export const TH = "whitespace-nowrap px-3 py-2 text-left text-sm font-semibold text-muted";
export const TD = "px-3 py-2 text-sm text-text align-top";

interface AdminDataProps<T> {
  /** Path after /api/admin/, including the query string. */
  path: string;
  title: string;
  isEmpty?: (data: T) => boolean;
  emptyTitle: string;
  emptyText: string;
  children: (data: T) => ReactNode;
}

/** One admin section's data with its own loading, empty, forbidden and error states. */
export function AdminData<T>({ path, title, isEmpty, emptyTitle, emptyText, children }: AdminDataProps<T>) {
  const auth = useAuth();
  const uid = auth.user?.uid ?? "anon";
  const api = useApi<T>(`admin:${uid}:${path}`, () => adminGet<T>(path));
  if (api.state === "idle" || api.state === "loading") {
    return (
      <div aria-busy="true">
        <LoadingStatus>{`Loading ${title.toLowerCase()}…`}</LoadingStatus>
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }
  if (api.state === "error") {
    if (api.error?.kind === "forbidden") return <EmptyState title="Not available" text={COPY.adminOnly} />;
    return (
      <ErrorState
        title={`Couldn't load ${title.toLowerCase()}`}
        message={api.error?.message ?? ""}
        onRetry={api.retry}
      />
    );
  }
  if (api.state === "empty" || api.data === undefined || api.data === null || (isEmpty && isEmpty(api.data))) {
    return <EmptyState title={emptyTitle} text={emptyText} />;
  }
  return <>{children(api.data)}</>;
}
