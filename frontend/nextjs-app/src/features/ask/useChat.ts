"use client";

import { useCallback } from "react";
import { noteAiBlocked, noteAiCall } from "@/lib/auth";
import { isWarmupPending, warmupAssistant } from "@/lib/api";
import { CUT_OFF_COPY, streamChat } from "@/features/ask/streamChat";
import { useStreamStore } from "@/features/ask/streamStore";
import { buildAppContext } from "@/features/ask/appContext";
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
    const stream = useStreamStore.getState();
    stream.reset();
    try {
      // The answer is shown as it is written (streamStore); only the finished answer joins the conversation.
      const result = await streamChat(
        query,
        useAppStore.getState().chatSessionId,
        language,
        {
          onSession: (id) => useAppStore.getState().setChatSession(id),
          onStep: (step) => useStreamStore.getState().setStep(step),
          onDelta: (text) => useStreamStore.getState().append(text),
          onReplace: (text) => useStreamStore.getState().replace(text),
        },
        buildAppContext(useAppStore.getState()), // what the app shows now (map area, filters, open trail)
      );
      useStreamStore.getState().reset(); // a partial answer is never kept
      const st = useAppStore.getState();
      if (result.status === "error") {
        if (result.kind === "forbidden" && result.reason === "ai_not_enabled") {
          noteAiBlocked("ai_not_enabled");
          return;
        }
        if (result.kind === "rate_limited" && result.reason === "user_quota") noteAiBlocked("user_quota");
        // A failure is a system notice with Retry, never an assistant answer. Only a rate limit
        // carries the server's own words; everything else is fixed copy (apiFetch).
        // The server spent the question unless it says it refunded it (a model call had run).
        if (result.kind === "unavailable" && result.refunded === false) noteAiCall();
        st.setChatNotice({
          kind: result.kind,
          message: result.midStream && result.kind !== "rate_limited" ? CUT_OFF_COPY : result.message,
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
      useStreamStore.getState().reset();
      useAppStore.getState().setChatLoading(false, false);
    }
  }, []);
}
