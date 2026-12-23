"use client";

import { useCallback } from "react";
import { isWarmupPending, sendChat, warmupAssistant } from "@/lib/api";
import { useAppStore } from "@/store/app";

/** Sends a chat message. All state lives in the store, so switching tabs keeps the conversation. */
export function useChatSend() {
  return useCallback(async (query: string, language: string) => {
    const s = useAppStore.getState();
    if (!query || s.chatLoading) return;
    s.addChatMessage({ role: "user", content: query });
    const waking = isWarmupPending();
    s.setChatLoading(true, waking);
    if (waking) {
      void warmupAssistant().then(() => {
        if (useAppStore.getState().chatLoading) useAppStore.getState().setChatLoading(true, false);
      });
    }
    try {
      const result = await sendChat(query, useAppStore.getState().chatSessionId, language);
      const st = useAppStore.getState();
      if (result.status === "error") {
        // Only a rate limit shows the server's own words; everything else uses fixed copy.
        st.addChatMessage({ role: "assistant", content: result.message });
        return;
      }
      const res = result.data;
      if (res.session_id) st.setChatSession(res.session_id);
      st.addChatMessage({
        role: "assistant",
        content: res.answer,
        trails: res.trails_referenced,
        weatherContext: res.weather_context || undefined,
        route: res.route,
      });
      st.setHighlighted(res.trails_referenced || [], res.weather_context || undefined);
    } finally {
      useAppStore.getState().setChatLoading(false, false);
    }
  }, []);
}
