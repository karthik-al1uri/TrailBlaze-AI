import type { ComponentProps } from "react";
import { cn } from "./cn";
import { VisuallyHidden } from "./VisuallyHidden";

/** Decorative placeholder block. Pair with LoadingStatus in the container. */
export function Skeleton({ className, ...rest }: ComponentProps<"div">) {
  return (
    <div
      {...rest}
      aria-hidden="true"
      className={cn("animate-pulse rounded-sm bg-surface-2", className)}
    />
  );
}

/** Visually hidden live region that announces loading, for example "Loading trails...". */
export function LoadingStatus({ children }: { children: string }) {
  return <VisuallyHidden role="status">{children}</VisuallyHidden>;
}
