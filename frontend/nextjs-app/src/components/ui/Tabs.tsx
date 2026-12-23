import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "./cn";

export interface TabItem {
  id: string;
  label: string;
  icon?: ReactNode;
}

export interface TabsProps {
  tabs: TabItem[];
  value: string;
  onValueChange: (id: string) => void;
  /** Accessible name for the tablist. */
  label: string;
  /** Content of the active tab; rendered inside the tabpanel. */
  children?: ReactNode;
  className?: string;
  panelClassName?: string;
  /**
   * Fixed id prefix. With it, ids are `${idPrefix}-tab-<id>` / `${idPrefix}-panel-<id>`, so a
   * tabpanel rendered elsewhere can reference them. Omit `children` to render the tablist only.
   */
  idPrefix?: string;
  /** `data-testid` is `${testIdPrefix}-${id}` (default "tab"; the detail tabs use "detail-tab"). */
  testIdPrefix?: string;
}

export function Tabs({
  tabs,
  value,
  onValueChange,
  label,
  children,
  className,
  panelClassName,
  idPrefix,
  testIdPrefix = "tab",
}: TabsProps) {
  const generated = useId();
  const base = idPrefix ?? generated;
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabId = (id: string) => `${base}-tab-${id}`;
  const panelId = (id: string) => `${base}-panel-${id}`;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = tabs.findIndex((t) => t.id === value);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const id = tabs[next].id;
    onValueChange(id);
    refs.current[id]?.focus();
  }

  return (
    <div className={className}>
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex border-b border-border">
        {tabs.map((t) => {
          const selected = t.id === value;
          return (
            <button
              key={t.id}
              ref={(el) => {
                refs.current[t.id] = el;
              }}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={selected}
              aria-controls={panelId(t.id)}
              tabIndex={selected ? 0 : -1}
              data-testid={`${testIdPrefix}-${t.id}`}
              onClick={() => onValueChange(t.id)}
              className={cn(
                "inline-flex h-11 flex-1 items-center justify-center gap-1 border-b-2 px-3 text-sm transition-colors duration-200 ease-out",
                selected
                  ? "border-accent font-semibold text-accent"
                  : "border-transparent text-muted hover:text-text",
              )}
            >
              {t.icon}
              {t.label}
            </button>
          );
        })}
      </div>
      {children !== undefined && (
        <div
          role="tabpanel"
          id={panelId(value)}
          aria-labelledby={tabId(value)}
          tabIndex={0}
          className={panelClassName}
        >
          {children}
        </div>
      )}
    </div>
  );
}
