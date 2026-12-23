"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "./useIsClient";

const DISMISS_MS = 5000;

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
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null);

  const show = useCallback((message: string) => {
    setToast({ id: Date.now() + Math.random(), message });
  }, []);
  const api = useMemo(() => ({ show }), [show]);

  const id = toast?.id;
  useEffect(() => {
    if (id === undefined) return;
    const t = setTimeout(() => setToast(null), DISMISS_MS);
    return () => clearTimeout(t);
  }, [id]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {isClient &&
        createPortal(
          <div
            role="status"
            className="pointer-events-none fixed inset-x-0 bottom-20 z-toast flex justify-center px-4"
          >
            {toast && (
              <div className="rounded-lg bg-text px-4 py-2 text-sm text-bg shadow-2">
                {toast.message}
              </div>
            )}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  );
}
