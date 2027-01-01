"use client";

import { create } from "zustand";

/** The assistant answer while it is being written. Cleared when the answer is saved or fails. */
interface StreamState {
  /** Text received so far (empty until the first chunk). */
  text: string;
  /** What the server is doing now: routing, searching, weather, writing. */
  step: string;
  setStep: (step: string) => void;
  append: (chunk: string) => void;
  /** Swap in the server's checked text for what was streamed. */
  replace: (text: string) => void;
  reset: () => void;
}

export const useStreamStore = create<StreamState>((set) => ({
  text: "",
  step: "",
  setStep: (step) => set({ step }),
  append: (chunk) => set((s) => ({ text: s.text + chunk })),
  replace: (text) => set({ text }),
  reset: () => set({ text: "", step: "" }),
}));
