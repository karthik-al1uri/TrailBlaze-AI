"use client";

import { useCallback } from "react";
import { noteAiBlocked, noteAiCall } from "@/lib/auth";
import { isWarmupPending, sendChat, warmupAssistant } from "@/lib/api";
import { useAppStore } from "@/store/app";

/** Sends a chat message. All state lives in the store, so switching tabs keeps the conversation. */
export function useChatSend() {
  /** `retry` resends the question of a failed send: it is already in the conversation, so it is not added again. */
  return useCallback(async (query: string, language: string, retry = false) => {
    const s = useAppStore.getState();
    if (!query || s.chatLoading) return;
    s.setChatNotice(null);
    if (!retry) s.addChatMessage({ role: "user", content: query });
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
        if (result.kind === "forbidden" && result.reason === "ai_not_enabled") {
          noteAiBlocked("ai_not_enabled");
          return;
        }
        if (result.kind === "rate_limited" && result.reason === "user_quota") noteAiBlocked("user_quota");
        // A failure is a system notice with Retry, never an assistant answer. Only a rate limit
        // carries the server's own words; everything else is fixed copy (apiFetch).
        st.setChatNotice({
          kind: result.kind,
          message: result.message,
          query,
          language,
          retryAt: result.retryAfterS ? Date.now() + result.retryAfterS * 1000 : 0,
        });
        return;
      }
      const res = result.data;
      if (res.session_id) st.setChatSession(res.session_id);
      noteAiCall();
      st.addChatMessage({
        role: "assistant",
        id: res.message_id,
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
