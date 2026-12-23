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
  className?: string;
}

export function ErrorState({ title, message, onRetry, retryLabel = "Retry", role = "status", className }: ErrorStateProps) {
  return (
    <div
      role={role}
      className={cn("flex flex-col items-center gap-2 px-4 py-8 text-center", className)}
    >
      <AlertTriangle className="size-8 text-danger" aria-hidden="true" />
      <h3 className="text-lg font-semibold text-text">{title}</h3>
      <p className="max-w-xs text-sm text-muted">{message}</p>
      <Button variant="secondary" onClick={onRetry} data-testid="error-retry" className="mt-2">
        {retryLabel}
      </Button>
    </div>
  );
}
