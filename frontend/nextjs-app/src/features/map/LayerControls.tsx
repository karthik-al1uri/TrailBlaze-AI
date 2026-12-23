"use client";

import { useId } from "react";
import { Chip } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { useAppStore } from "@/store/app";
import { BASE_LAYERS, BASE_ORDER, OVERLAY_LABEL, OVERLAY_ORDER } from "./layers";

/**
 * The base-map switch (a radiogroup of native radios, so arrow keys work without code) and the
 * overlay chips. Used inline on desktop and inside the Layers sheet on mobile.
 */
export default function LayerControls({ stacked = false }: { stacked?: boolean }) {
  const name = useId();
  const layers = useAppStore((s) => s.mapLayers);
  const setMapBase = useAppStore((s) => s.setMapBase);
  const toggle = useAppStore((s) => s.toggleMapOverlay);

  return (
    <div className={cn("flex gap-2", stacked ? "flex-col" : "flex-wrap items-center justify-end")}>
      <div
        role="radiogroup"
        aria-label="Base map"
        data-testid="base-switch"
        className={cn("flex rounded-sm border border-border bg-surface-2 p-0.5", stacked ? "w-full" : "w-fit")}
      >
        {BASE_ORDER.map((id) => {
          const checked = layers.base === id;
          return (
            <label
              key={id}
              data-testid={`base-${id}`}
              className={cn(
                "relative inline-flex h-11 cursor-pointer items-center justify-center rounded-sm px-3 text-sm md:h-8",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent",
                stacked && "flex-1",
                checked ? "bg-accent font-semibold text-on-accent" : "text-text hover:bg-surface",
              )}
            >
              <input
                type="radio"
                name={name}
                value={id}
                checked={checked}
                onChange={() => setMapBase(id)}
                className="sr-only"
              />
              {BASE_LAYERS[id].label}
            </label>
          );
        })}
      </div>
      <div role="group" aria-label="Overlays" className={cn("flex gap-2", stacked && "[&>*]:flex-1")}>
        {OVERLAY_ORDER.map((id) => (
          <Chip key={id} selected={layers[id]} onClick={() => toggle(id)} data-testid={`overlay-${id}`}>
            {OVERLAY_LABEL[id]}
          </Chip>
        ))}
      </div>
    </div>
  );
}
