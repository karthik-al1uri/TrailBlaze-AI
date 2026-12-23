"use client";

import { useRef, useState } from "react";
import { Layers } from "lucide-react";
import { IconButton } from "@/components/ui";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import LayerControls from "./LayerControls";
import LayersSheet from "./LayersSheet";

/**
 * Rendered inside Leaflet's top-right control corner. Desktop: a compact bar that stays clear of
 * the 400px panel. Mobile: one 44px Layers button that opens the Layers sheet.
 */
export default function MapControls() {
  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  if (isDesktop) {
    return (
      <div
        data-testid="layer-bar"
        className="max-w-[calc(100vw-27rem)] rounded-sm bg-surface p-1.5 shadow-1"
      >
        <LayerControls />
      </div>
    );
  }
  return (
    <>
      <IconButton
        ref={button}
        aria-label="Layers"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="layers-button"
        onClick={() => setOpen(true)}
        className="border border-border bg-surface shadow-1"
      >
        <Layers className="size-5" aria-hidden="true" />
      </IconButton>
      {open && <LayersSheet onClose={close} />}
    </>
  );
}
