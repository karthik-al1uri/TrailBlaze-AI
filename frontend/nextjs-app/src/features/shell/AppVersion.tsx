import { formatVersion } from "@/lib/version";
import { cn } from "@/components/ui/cn";

/** The app version, "v0.1.0 · a1b2c3d". Quiet text; it helps the owner match a report to a build. */
export default function AppVersion({ className }: { className?: string }) {
  return (
    <p data-testid="app-version" className={cn("text-xs text-muted", className)}>
      {formatVersion()}
    </p>
  );
}
