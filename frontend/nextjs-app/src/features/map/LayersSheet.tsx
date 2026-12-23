"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { IconButton } from "@/components/ui";
import LayerControls from "./LayerControls";

const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Mobile only: a small bottom sheet over everything (z-modal, so it never fights the main
 * sheet) holding the same controls as the desktop bar.
 */
export default function LayersSheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const dialog = ref.current;
    dialog?.querySelector<HTMLElement>("input:checked")?.focus();
    function onKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function trap(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "Tab" || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div
      className="scrim-fade fixed inset-0 z-modal flex items-end bg-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Map layers"
        data-testid="layers-sheet"
        onKeyDown={trap}
        className="sheet-up w-full rounded-t-lg bg-surface p-4 pb-6 text-text shadow-2"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Map layers</h2>
          <IconButton aria-label="Close" onClick={onClose} data-testid="layers-close">
            <X className="size-5" aria-hidden="true" />
          </IconButton>
        </div>
        <LayerControls stacked />
      </div>
    </div>,
    document.body,
  );
}
