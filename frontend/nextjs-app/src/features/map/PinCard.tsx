"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
import { Button, DifficultyBadge, ScoreRing } from "@/components/ui";
import { trailRef } from "@/lib/api";
import { useIsDesktop } from "@/features/shell/useMediaQuery";
import { useAppStore } from "@/store/app";
import { displayRegion, gainText, lengthText } from "@/features/trail/quality";
import RoutePreview from "./RoutePreview";
import { usePreviews } from "./previews";

/** Where the card sits on a phone: just above the sheet, whatever height the sheet has. */
const ABOVE_SHEET: Record<string, string> = {
  peek: "calc(var(--sheet-bottom, 0px) + 136px + 12px)",
  half: "calc(var(--sheet-bottom, 0px) + 50dvh + 12px)",
};

/**
 * The preview card over the map: name, length, difficulty, score, the route drawn small, and
 * "View trail". On a phone it is compact (the score ring takes the thumbnail's place): the card and the sheet take most of
 * the screen, and the route has to stay readable in what is left. Opens when a pin is tapped (or a specific trail was searched); the route is drawn
 * on the map at the same time.
 */
export default function PinCard() {
  const trail = useAppStore((s) => s.pinTrail);
  const hidden = useAppStore((s) => !!s.selectedTrail || !!s.detailPending || s.activeTab !== "explore");
  const snap = useAppStore((s) => s.sheetSnap);
  const setPinTrail = useAppStore((s) => s.setPinTrail);
  const selectTrail = useAppStore((s) => s.selectTrail);
  const isDesktop = useIsDesktop();
  const id = trail?.trail_id;
  const preview = usePreviews(id ? [id] : [], !!id && !hidden);
  const card = useRef<HTMLElement>(null);
  const shown = !!trail && !hidden && (isDesktop || snap !== "full");
  const name = trail?.name;

  // Desktop: the card opens from the pin (its animation origin is the pin's spot on the card). Phones slide it up.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el || !shown || !name) return;
    const pin = [...document.querySelectorAll<HTMLElement>(".pin")].find((p) => p.getAttribute("aria-label")?.startsWith(`${name},`));
    if (!pin) return;
    const a = pin.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    el.style.setProperty("--origin", `${Math.round(a.left + a.width / 2 - b.left)}px ${Math.round(a.top + a.height / 2 - b.top)}px`);
  }, [shown, name]);

  useEffect(() => {
    if (!trail || hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinTrail(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [trail, hidden, setPinTrail]);

  if (!trail || hidden || (!isDesktop && snap === "full")) return null;
  const meta = [
    lengthText(trail),
    gainText(trail),
  ].filter(Boolean);
  const region = displayRegion(trail);
  return (
    <aside
      ref={card}
      key={trailRef(trail)}
      aria-label={`${trail.name} preview`}
      data-testid="pin-card"
      data-ref={trailRef(trail)}
      style={{ bottom: ABOVE_SHEET[snap] ?? ABOVE_SHEET.half }}
      className="card-in absolute inset-x-3 z-map-controls rounded-lg border border-border bg-surface p-3 text-text shadow-2 md:inset-x-auto md:bottom-3! md:left-106 md:w-88"
    >
      <button
        type="button"
        onClick={() => setPinTrail(null)}
        aria-label="Close preview"
        data-testid="pin-card-close"
        className="absolute right-0 top-0 flex size-11 items-center justify-center text-muted hover:text-text"
      >
        <X className="size-5" aria-hidden="true" />
      </button>
      <div className="flex gap-3">
        {isDesktop ? (
          <div className="w-28 shrink-0">
            <RoutePreview preview={id ? preview(id) : { state: "none" }} name={trail.name} className="h-24 w-full" />
          </div>
        ) : (
          typeof trail.trailblaze_score === "number" && (
            <div className="shrink-0 self-center">
              <ScoreRing score={trail.trailblaze_score} size={44} />
            </div>
          )
        )}
        <div className="min-w-0 flex-1 pr-8">
          <h2 data-testid="pin-card-title" className="line-clamp-2 text-base font-semibold">{trail.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <DifficultyBadge difficulty={trail.difficulty} />
            {meta.length > 0 && <span className="text-sm text-muted">{meta.join(" · ")}</span>}
          </div>
          {region && <p data-testid="pin-card-region" className="mt-1 line-clamp-1 text-xs text-muted">{region}</p>}
          {isDesktop && typeof trail.trailblaze_score === "number" && (
            <div className="mt-1 flex items-center gap-2">
              <ScoreRing score={trail.trailblaze_score} size={40} />
              <span className="text-xs text-muted">TrailBlaze score</span>
            </div>
          )}
        </div>
      </div>
      <Button onClick={() => selectTrail(trail)} data-testid="pin-card-view" className="mt-3 w-full max-md:mt-2">
        View trail
      </Button>
    </aside>
  );
}
