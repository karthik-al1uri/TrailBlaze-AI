"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "./useIsClient";

const DISMISS_MS = 5000;
/** Matches the .toast-out animation (200ms); the toast leaves the DOM after it. */
const EXIT_MS = 200;

interface ToastApi {
  /** Show a message. Only one toast is visible at a time; a new one replaces it. */
  show: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const isClient = useIsClient();
  const [toast, setToast] = useState<{ id: number; message: string; leaving: boolean } | null>(null);

  const show = useCallback((message: string) => {
    setToast({ id: Date.now() + Math.random(), message, leaving: false });
  }, []);
  const api = useMemo(() => ({ show }), [show]);

  const id = toast?.id;
  useEffect(() => {
    if (id === undefined) return;
    // Timers rather than animationend, so the toast leaves even when motion is off.
    const t1 = setTimeout(() => setToast((c) => (c && c.id === id ? { ...c, leaving: true } : c)), DISMISS_MS);
    const t2 = setTimeout(() => setToast((c) => (c && c.id === id ? null : c)), DISMISS_MS + EXIT_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [id]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {isClient &&
        createPortal(
          <div
            role="status"
            className="pointer-events-none fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom,0px))] z-toast flex justify-center px-4"
          >
            {toast && (
              <div
                key={toast.id}
                data-testid="toast"
                className={`rounded-lg bg-text px-4 py-2 text-sm text-bg shadow-2 ${toast.leaving ? "toast-out" : "toast-in"}`}
              >
                {toast.message}
              </div>
            )}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  );
}
