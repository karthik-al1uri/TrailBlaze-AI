"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { MapLayers } from "./layers";

function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
      {children}
    </a>
  );
}

const OSM = <A href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</A>;

/** The one-line credit for the active base map. Each provider's own wording; the full list is behind "Credits". */
function CompactCredit({ base }: { base: MapLayers["base"] }) {
  if (base === "satellite") {
    return (
      <>
        © <A href="https://www.esri.com">Esri</A>, Maxar · © {OSM}
      </>
    );
  }
  if (base === "topo") {
    return (
      <>
        © {OSM} · © <A href="https://opentopomap.org">OpenTopoMap</A>
      </>
    );
  }
  return <>© {OSM}</>;
}

/** The full licence credits: base map or imagery, overlays in use, and the trail data sources. */
function FullCredits({ layers }: { layers: MapLayers }) {
  return (
    <ul className="space-y-1">
      {layers.base === "map" && (
        <li>
          Map tiles © {OSM}
        </li>
      )}
      {layers.base === "topo" && (
        <li>
          Map data © {OSM}, SRTM · Style © <A href="https://opentopomap.org">OpenTopoMap</A> (CC-BY-SA)
        </li>
      )}
      {layers.base === "satellite" && (
        <li>
          Imagery © <A href="https://www.esri.com">Esri</A>, Maxar, Earthstar Geographics
        </li>
      )}
      {layers.routes && (
        <li>
          Routes © <A href="https://hiking.waymarkedtrails.org">Waymarked Trails</A>
        </li>
      )}
      <li>Trail data: COTREX, USFS, OpenStreetMap, NPS</li>
    </ul>
  );
}

/**
 * Credits for the active base map: one compact line (always one line; on a phone it has the top row) and a small "Credits" button that opens the full
 * licence list (imagery, Waymarked Trails when on, and the trail data sources). The popover floats, so
 * opening it never moves the map or the controls. `className` positions the wrapper; `placement` says
 * which way the list opens (give a positioned class such as "absolute"; the default is "relative") (up from the bottom-right on desktop, down from the top-left on a phone).
 */
export default function MapAttribution({
  layers,
  className,
  placement = "up",
}: {
  layers: MapLayers;
  className?: string;
  placement?: "up" | "down";
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const onPointer = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div
      ref={wrap}
      className={className ?? "relative"}
      onBlur={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className="flex items-center gap-1 rounded-sm bg-surface px-2 py-0.5 text-xs text-muted shadow-1">
        <p data-testid="map-attribution" className="whitespace-nowrap">
          <CompactCredit base={layers.base} />
        </p>
        {/* 44 px hit area, a small visible label: the negative margins keep the strip one line tall. */}
        <button
          ref={button}
          type="button"
          data-testid="map-credits-button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          className="-my-3 inline-flex min-h-11 min-w-11 items-center justify-center font-semibold text-accent underline"
        >
          Credits
        </button>
      </div>
      {open && (
        <div
          id={listId}
          role="group"
          aria-label="Map credits"
          data-testid="map-credits-list"
          className={`absolute z-map-controls w-72 max-w-[calc(100vw-5.5rem)] whitespace-normal rounded-sm bg-surface p-3 text-xs text-muted shadow-2 ${
            placement === "up" ? "bottom-full right-0 mb-1" : "left-0 top-full mt-1"
          }`}
        >
          <FullCredits layers={layers} />
        </div>
      )}
    </div>
  );
}
