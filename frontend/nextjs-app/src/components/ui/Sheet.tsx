"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { cn } from "./cn";

export type SheetSnap = "peek" | "half" | "full";

const ORDER: SheetSnap[] = ["peek", "half", "full"];
const PEEK_PX = 136;
const FULL_MARGIN_PX = 48;
const TAP_SLOP_PX = 4;
const CONTENT_DRAG_SLOP_PX = 8;
/** A click that follows a drag arrives right after pointerup; after this long it is a real tap. */
const DRAG_CLICK_WINDOW_MS = 400;

const SNAP_HEIGHT: Record<SheetSnap, string> = {
  peek: "136px",
  half: "50dvh",
  // Leaves a 48px strip of map above the sheet. --sheet-bottom is the height of the nav under it.
  full: "calc(100dvh - 48px - var(--sheet-bottom, 0px))",
};

/** bottomPx = space reserved under the sheet (the mobile nav). */
function snapPixels(viewportH: number, bottomPx: number): Record<SheetSnap, number> {
  return { peek: PEEK_PX, half: viewportH / 2, full: viewportH - FULL_MARGIN_PX - bottomPx };
}

export interface SheetProps {
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  /** Accessible name of the panel (for example the active tab). */
  label: string;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/**
 * Mobile: bottom sheet with peek / half / full snap points. It sits above the bottom
 * nav (set --sheet-bottom on an ancestor to the nav height).
 * md and up: the floating left panel, 400px wide, 12px inset.
 */
export function Sheet({ snap, onSnapChange, label, children, className, "data-testid": testId }: SheetProps) {
  const ref = useRef<HTMLElement>(null);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const drag = useRef<{
    startY: number;
    startH: number;
    moved: boolean;
    fromHandle: boolean;
    active: boolean;
  } | null>(null);
  const justDragged = useRef(false);
  const dragClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearJustDragged() {
    justDragged.current = false;
    if (dragClearTimer.current) {
      clearTimeout(dragClearTimer.current);
      dragClearTimer.current = null;
    }
  }

  const cycle = () => onSnapChange(ORDER[(ORDER.indexOf(snap) + 1) % ORDER.length]);

  const bottomPx = () => {
    const r = ref.current?.getBoundingClientRect();
    return r ? Math.max(0, window.innerHeight - r.bottom) : 0;
  };

  function begin(e: PointerEvent<HTMLElement>, fromHandle: boolean) {
    if (!ref.current) return;
    drag.current = {
      startY: e.clientY,
      startH: ref.current.getBoundingClientRect().height,
      moved: false,
      fromHandle,
      active: fromHandle,
    };
    if (fromHandle) e.currentTarget.setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.startY;
    if (!d.active) {
      if (Math.abs(dy) < CONTENT_DRAG_SLOP_PX) return;
      d.active = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (Math.abs(dy) >= TAP_SLOP_PX) d.moved = true;
    const px = snapPixels(window.innerHeight, bottomPx());
    setDragHeight(Math.min(px.full, Math.max(px.peek, d.startH - dy)));
  }

  function end(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) {
      // Swallow the click that follows this drag. If none follows (the pointer moved off the
      // element), the flag must not eat the next real tap: it clears on the next pointerdown or after a short window.
      justDragged.current = true;
      if (dragClearTimer.current) clearTimeout(dragClearTimer.current);
      dragClearTimer.current = setTimeout(clearJustDragged, DRAG_CLICK_WINDOW_MS);
      const px = snapPixels(window.innerHeight, bottomPx());
      const h = Math.min(px.full, Math.max(px.peek, d.startH - (e.clientY - d.startY)));
      const nearest = ORDER.reduce((a, b) => (Math.abs(px[b] - h) < Math.abs(px[a] - h) ? b : a));
      setDragHeight(null);
      onSnapChange(nearest);
    } else if (d.fromHandle) {
      cycle();
    }
    setDragHeight(null);
  }

  const style = {
    "--sheet-h": dragHeight !== null ? `${dragHeight}px` : SNAP_HEIGHT[snap],
  } as React.CSSProperties;
  const scrollable = snap === "full";

  return (
    <section
      ref={ref}
      aria-label={label}
      data-snap={snap}
      data-testid={testId}
      style={style}
      className={cn(
        "fixed inset-x-0 bottom-[var(--sheet-bottom,0px)] z-sheet flex h-(--sheet-h) flex-col rounded-t-lg border border-border bg-surface text-text shadow-2",
        dragHeight === null && "transition-[height] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]",
        "md:inset-x-auto md:bottom-3 md:left-3 md:top-3 md:h-auto md:w-100 md:rounded-lg md:transition-none",
        className,
      )}
    >
      <button
        type="button"
        aria-label={snap === "full" ? "Collapse panel" : "Expand panel"}
        data-testid="sheet-handle"
        onPointerDown={(e) => begin(e, true)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onClick={(e) => {
          // Keyboard activation only; pointer taps are handled in end().
          if (e.detail === 0) cycle();
        }}
        className="flex h-11 w-full shrink-0 touch-none items-center justify-center md:hidden"
      >
        <span aria-hidden="true" className="h-1 w-10 rounded-full bg-border-strong" />
      </button>
      <div
        onPointerDownCapture={clearJustDragged}
        onPointerDown={(e) => {
          if (!scrollable) begin(e, false);
        }}
        onPointerMove={(e) => {
          if (!scrollable) move(e);
        }}
        onPointerUp={(e) => {
          if (!scrollable) end(e);
        }}
        onPointerCancel={(e) => {
          if (!scrollable) end(e);
        }}
        onClickCapture={(e) => {
          // Swallow the click that follows a content drag.
          if (justDragged.current) {
            clearJustDragged();
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        className={cn(
          "min-h-0 flex-1 md:touch-auto md:overflow-y-auto",
          scrollable ? "overflow-y-auto" : "touch-pan-x overflow-hidden",
        )}
      >
        {children}
      </div>
    </section>
  );
}
