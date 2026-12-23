import type { ComponentProps } from "react";
import { cn } from "./cn";

export interface ChipProps extends Omit<ComponentProps<"button">, "aria-pressed"> {
  selected: boolean;
}

export function Chip({ selected, type = "button", className, ...rest }: ChipProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-pressed={selected}
      className={cn(
        "inline-flex h-11 min-w-11 items-center justify-center rounded-sm border px-3 text-sm transition-colors duration-200 ease-out md:h-9",
        selected
          ? "border-accent bg-accent-subtle font-semibold text-accent"
          : "border-border bg-surface-2 text-text hover:border-border-strong",
        className,
      )}
    />
  );
}
