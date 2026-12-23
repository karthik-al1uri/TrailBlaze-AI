import type { ReactNode } from "react";
import { cn } from "./cn";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  text: string;
  action?: ReactNode;
  /** Heading level of the title (default 3). */
  headingLevel?: 2 | 3;
  className?: string;
}

export function EmptyState({ icon, title, text, action, headingLevel = 3, className }: EmptyStateProps) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div className={cn("flex flex-col items-center gap-2 px-4 py-8 text-center", className)}>
      {icon && <div className="text-muted [&>svg]:size-8" aria-hidden="true">{icon}</div>}
      <Heading className="text-lg font-semibold text-text">{title}</Heading>
      <p className="max-w-xs text-sm text-muted">{text}</p>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
