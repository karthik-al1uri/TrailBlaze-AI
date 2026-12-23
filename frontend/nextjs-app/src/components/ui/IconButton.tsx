import type { ComponentProps } from "react";
import { cn } from "./cn";

export interface IconButtonProps extends Omit<ComponentProps<"button">, "aria-label"> {
  /** Required: an icon-only control must have an accessible name. */
  "aria-label": string;
  /** Toggle state (for example the save heart). Maps to aria-pressed. */
  pressed?: boolean;
}

/** 44x44 hit area. Pass a 20px (size-5) lucide icon as children. */
export function IconButton({
  pressed,
  type = "button",
  className,
  children,
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-pressed={pressed}
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center rounded-sm transition-[color,background-color,transform] duration-200 ease-out hover:bg-surface-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60",
        pressed ? "text-accent" : "text-text",
        className,
      )}
    >
      {children}
    </button>
  );
}
