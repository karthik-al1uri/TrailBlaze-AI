"use client";

import { useId, useState } from "react";
import { cn } from "@/components/ui/cn";
import { applyTheme, readTheme, THEME_CHOICES, type ThemeChoice } from "@/lib/theme";

const LABEL: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };

/** System / Light / Dark. Native radios, so the arrow keys work without code. MeTab is client-only, so reading storage here is safe. */
export default function ThemeControl() {
  const name = useId();
  const [choice, setChoice] = useState<ThemeChoice>(readTheme);

  function choose(next: ThemeChoice) {
    setChoice(next);
    applyTheme(next);
  }

  return (
    <div>
      <div
        role="radiogroup"
        aria-label="Theme"
        data-testid="theme-switch"
        className="flex w-full rounded-sm border border-border bg-surface-2 p-0.5"
      >
        {THEME_CHOICES.map((id) => {
          const checked = choice === id;
          return (
            <label
              key={id}
              data-testid={`theme-${id}`}
              className={cn(
                "relative inline-flex h-11 min-w-11 flex-1 cursor-pointer items-center justify-center rounded-sm px-3 text-sm transition-colors duration-200 ease-out",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                checked ? "bg-accent font-semibold text-on-accent" : "text-text hover:bg-surface",
              )}
            >
              <input
                type="radio"
                name={name}
                value={id}
                checked={checked}
                onChange={() => choose(id)}
                className="sr-only"
              />
              {LABEL[id]}
            </label>
          );
        })}
      </div>
      <p className="mt-2 text-sm text-muted">System follows your device setting.</p>
    </div>
  );
}
