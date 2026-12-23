"use client";

import type { ReactNode } from "react";
import { EmptyState, ErrorState, LoadingStatus, Skeleton } from "@/components/ui";
import type { UseApiReturn } from "@/lib/apiFetch";

interface SectionProps<T> {
  /** h3 heading of the section. */
  title: string;
  api: Pick<UseApiReturn<T>, "state" | "data" | "error" | "retry">;
  /** What is missing, for the empty state ("No reviews yet"). */
  emptyTitle: string;
  emptyText: string;
  emptyAction?: ReactNode;
  /** Tailwind height class of the loading skeleton. */
  skeleton?: string;
  /** Rendered for ok data (and for empty data when `showEmptyChildren` is set). */
  children: (data: T) => ReactNode;
  /** Right-aligned header content (for example a source label). */
  aside?: ReactNode;
  testId?: string;
  /** When the assistant is unavailable, show this quiet note (no Retry, no alert) instead of an error. */
  unavailableNote?: { title: string; text: string };
}

/** One section with its own loading, empty and error state, so one failure never blanks the tab. */
export function Section<T>({
  title,
  api,
  emptyTitle,
  emptyText,
  emptyAction,
  skeleton = "h-20",
  children,
  aside,
  testId,
  unavailableNote,
}: SectionProps<T>) {
  let body: ReactNode;
  if (api.state === "idle" || api.state === "loading") {
    body = (
      <div aria-busy="true">
        <LoadingStatus>{`Loading ${title.toLowerCase()}…`}</LoadingStatus>
        <Skeleton className={`w-full ${skeleton}`} />
      </div>
    );
  } else if (api.state === "error") {
    body =
      api.error?.kind === "not_found" ? (
        <EmptyState title={emptyTitle} text={emptyText} className="py-4" />
      ) : api.error?.kind === "unavailable" && unavailableNote ? (
        <EmptyState title={unavailableNote.title} text={unavailableNote.text} className="py-4" />
      ) : (
        <ErrorState
          title={`Couldn't load ${title.toLowerCase()}`}
          message={api.error?.message ?? ""}
          onRetry={api.retry}
          className="py-4"
        />
      );
  } else if (api.state === "empty" || api.data === undefined || api.data === null) {
    body = <EmptyState title={emptyTitle} text={emptyText} action={emptyAction} className="py-4" />;
  } else {
    body = children(api.data);
  }

  return (
    <section aria-label={title} data-testid={testId} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-text">{title}</h3>
        {aside}
      </div>
      {body}
    </section>
  );
}
