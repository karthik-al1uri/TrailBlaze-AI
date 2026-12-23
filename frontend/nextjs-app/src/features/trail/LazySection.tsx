"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Renders `children(true)` once the block has scrolled into view (IntersectionObserver), and keeps
 * it that way. Until then `children(false)` renders a reserved-height placeholder, so nothing is
 * fetched for content nobody has reached.
 */
export function LazySection({ children, minHeight = "min-h-24" }: { children: (inView: boolean) => ReactNode; minHeight?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || inView) return;
    if (typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setInView(true);
          io.disconnect();
        }
      },
      { rootMargin: "0px 0px 120px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [inView]);

  return (
    <div ref={ref} className={inView ? undefined : minHeight}>
      {children(inView)}
    </div>
  );
}
