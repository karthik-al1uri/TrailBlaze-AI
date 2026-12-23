import { AlertTriangle } from "lucide-react";
import { Button } from "./Button";
import { cn } from "./cn";

export interface ErrorStateProps {
  title: string;
  message: string;
  onRetry: () => void;
  /** Button label (default "Retry"). */
  retryLabel?: string;
  /** Use "alert" only after a user action; otherwise "status". */
  role?: "alert" | "status";
  /** Heading level of the title (default 3). */
  headingLevel?: 2 | 3;
  className?: string;
}

export function ErrorState({ title, message, onRetry, retryLabel = "Retry", role = "status", headingLevel = 3, className }: ErrorStateProps) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <div
      role={role}
      className={cn("flex flex-col items-center gap-2 px-4 py-8 text-center", className)}
    >
      <AlertTriangle className="size-8 text-danger" aria-hidden="true" />
      <Heading className="text-lg font-semibold text-text">{title}</Heading>
      <p className="max-w-xs text-sm text-muted">{message}</p>
      <Button variant="secondary" onClick={onRetry} data-testid="error-retry" className="mt-2">
        {retryLabel}
      </Button>
    </div>
  );
}
