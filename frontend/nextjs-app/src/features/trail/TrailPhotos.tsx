"use client";

import { useEffect, useRef, useState } from "react";
import type { MapTrail, TrailPhoto } from "@/lib/api";
import { usePhotos } from "./useOverviewData";

export const PHOTO_LABEL = "Photo near this trail";
const MAX_PHOTOS = 3;
/** Photos are secondary: they wait this long after the Overview opens so the opening calls stay at four. */
const PHOTO_DELAY_MS = 5000;

/**
 * Mapillary image URLs are signed CDN links with an expiry (`oe`, a hex Unix time). An expired one is
 * never shown. The API drops them too; this covers a page left open past the expiry.
 */
export function isExpiredPhoto(p: Pick<TrailPhoto, "url" | "thumb_url" | "source">, nowMs: number = Date.now()): boolean {
  if (p.source !== "mapillary") return false;
  for (const raw of [p.thumb_url, p.url]) {
    try {
      const oe = new URL(raw).searchParams.get("oe");
      if (oe && /^[0-9a-f]+$/i.test(oe) && parseInt(oe, 16) * 1000 < nowMs) return true;
    } catch {
      /* not a URL: the image will fail to load and be dropped */
    }
  }
  return false;
}

/** Only photos with a credit and a licence are shown: reusable licences are the only ones stored. */
export function shownPhotos(photos: TrailPhoto[], failed: Set<string>, nowMs: number = Date.now()): TrailPhoto[] {
  return photos
    .filter((p) => !!(p.thumb_url || p.url) && !!p.credit && !!p.license)
    .filter((p) => !isExpiredPhoto(p, nowMs) && !failed.has(p.thumb_url || p.url))
    .slice(0, MAX_PHOTOS);
}

function Caption({ photo }: { photo: TrailPhoto }) {
  const link = "inline-flex min-h-11 items-center text-accent underline underline-offset-2 hover:text-accent-hover";
  return (
    <figcaption className="px-3 py-1 text-xs text-muted">
      <span>{photo.credit}</span>
      <span aria-hidden="true"> · </span>
      {photo.license_url ? (
        <a href={photo.license_url} target="_blank" rel="noopener noreferrer" className={link}>
          {photo.license}
        </a>
      ) : (
        <span>{photo.license}</span>
      )}
      {photo.source_page_url && (
        <>
          <span aria-hidden="true"> · </span>
          <a href={photo.source_page_url} target="_blank" rel="noopener noreferrer" className={link}>
            Source page
          </a>
        </>
      )}
    </figcaption>
  );
}

/**
 * Real photos near the trail, beside the mini-map (never instead of it). Fetched once the slot is near
 * the screen and PHOTO_DELAY_MS after opening. A photo whose image fails to load is dropped, and with
 * none left the section disappears: never a broken image.
 */
export default function TrailPhotos({ trail, ready }: { trail: MapTrail; ready: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [waited, setWaited] = useState(false);
  const [failed, setFailed] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const t = setTimeout(() => setWaited(true), PHOTO_DELAY_MS);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const photos = usePhotos(trail, ready && waited && near);
  const shown = shownPhotos(photos.data?.photos ?? [], failed);
  return (
    <div ref={slot} data-testid="trail-photos-slot">
      {shown.length > 0 && (
        <section aria-label={PHOTO_LABEL} data-testid="trail-photos" className="space-y-2">
          <h3 className="text-base font-semibold text-text">{photos.data?.label || PHOTO_LABEL}</h3>
          {shown.map((photo) => {
            const src = photo.thumb_url || photo.url;
            return (
              <figure key={src} data-testid="trail-photo" className="overflow-hidden rounded-lg border border-border bg-surface-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- third-party photo URLs, not optimizable here */}
                <img
                  src={src}
                  alt={photo.description || photo.title || `Photo near ${trail.name}`}
                  width={photo.width && photo.height ? 400 : undefined}
                  height={photo.width && photo.height ? Math.round((400 * photo.height) / photo.width) : undefined}
                  loading="lazy"
                  decoding="async"
                  onError={() => setFailed((f) => new Set(f).add(src))}
                  className="h-44 w-full object-cover"
                />
                <Caption photo={photo} />
              </figure>
            );
          })}
        </section>
      )}
    </div>
  );
}
