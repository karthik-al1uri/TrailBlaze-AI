import { apiError, type ApiFailure } from "@/lib/apiFetch";
import { FORBIDDEN_COPY } from "@/lib/copy";
import { getIdToken } from "@/lib/auth";
import type { ChatResponse } from "@/lib/api";
import type { AppContextPayload } from "@/features/ask/appContext";
import { chatAccept } from "@/features/ask/streamFlag";

/**
 * POST /api/chat with `Accept: text/event-stream` (same-origin, through the Next rewrite proxy): the
 * answer as server-sent events. A server that answers plain JSON (an older backend, a test mock) is
 * handled too: the whole answer arrives at once. With NEXT_PUBLIC_CHAT_STREAM=0 the request asks for
 * plain JSON instead (same path, same handling of the JSON answer and of every failure).
 */
const ENDPOINT = "/api/chat";
const TOTAL_TIMEOUT_MS = 90000;
/** No bytes at all for this long means the stream is stuck. */
const STALL_TIMEOUT_MS = 30000;

/** Shown when the answer stopped part-way: the partial text is dropped, never saved. */
export const CUT_OFF_COPY = "The answer was cut off before it was finished. Try asking again.";

export interface StreamHandlers {
  onSession?: (sessionId: string) => void;
  onStep?: (step: string) => void;
  onDelta?: (text: string) => void;
  /** The server checked the answer and corrected it: show this text instead of what was streamed. */
  onReplace?: (text: string) => void;
}

/** A failure; `refunded` is false when the server already spent the question (a model call ran). */
export type StreamFailure = ApiFailure & { refunded?: boolean; midStream?: boolean };
export type StreamResult = { status: "ok"; data: ChatResponse } | StreamFailure;

/** Splits an SSE byte stream into {event, data} frames. Exported for tests. */
export function parseFrames(buffer: string): { frames: { event: string; data: string }[]; rest: string } {
  const frames: { event: string; data: string }[] = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  let i: number;
  while ((i = rest.indexOf("\n\n")) >= 0) {
    const block = rest.slice(0, i);
    rest = rest.slice(i + 2);
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) frames.push({ event, data: data.join("\n") });
  }
  return { frames, rest };
}

function parseRetryAfter(value: string | null): number | undefined {
  const n = Number(value);
  return value && Number.isFinite(n) && n >= 0 ? Math.ceil(n) : undefined;
}

/** The same classification as apiFetch for the statuses this route can answer before the stream starts. */
async function failureFor(res: Response): Promise<StreamFailure> {
  let json: { detail?: unknown; reason?: unknown } | null = null;
  try {
    const body = await res.json();
    json = body && typeof body === "object" ? body : null;
  } catch {
    json = null;
  }
  const reason = typeof json?.reason === "string" ? json.reason : undefined;
  if (res.status === 401) return apiError("auth_required");
  if (res.status === 403) return apiError("forbidden", reason ? FORBIDDEN_COPY[reason] : undefined, undefined, reason);
  if (res.status === 429) {
    const detail = typeof json?.detail === "string" && json.detail ? json.detail : undefined;
    return apiError("rate_limited", detail, parseRetryAfter(res.headers.get("Retry-After")), reason);
  }
  if (res.status === 503 && reason === "assistant_unavailable") return apiError("unavailable");
  if (res.status >= 500 && !json) return apiError("offline"); // a proxy or gateway answered, not the backend
  if (res.status >= 500) return apiError("server");
  return apiError("bad_request");
}

/**
 * Sends one question and reports the answer as it is written. Never throws. Resolves with the
 * finished answer (the `done` event) or a failure; nothing partial is ever returned as an answer.
 */
export async function streamChat(
  query: string,
  sessionId: string | undefined,
  language: string,
  handlers: StreamHandlers = {},
  appContext?: AppContextPayload,
): Promise<StreamResult> {
  let token = await getIdToken();
  if (!token) return apiError("auth_required");

  const controller = new AbortController();
  let stall: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(stall);
    stall = setTimeout(() => controller.abort(), STALL_TIMEOUT_MS);
  };
  const total = setTimeout(() => controller.abort(), TOTAL_TIMEOUT_MS);
  let started = false;

  const post = (bearer: string) =>
    fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: chatAccept(), Authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ query, session_id: sessionId, language, app_context: appContext }),
      signal: controller.signal,
    });

  try {
    arm();
    let res = await post(token);
    if (res.status === 401) {
      const fresh = await getIdToken(true);
      if (fresh && fresh !== token) {
        token = fresh;
        res = await post(token);
      }
    }
    if (!res.ok) return await failureFor(res);
    if (/json/i.test(res.headers.get("Content-Type") ?? "")) {
      try {
        return { status: "ok", data: (await res.json()) as ChatResponse };
      } catch {
        return apiError("server");
      }
    }
    if (!res.body) return apiError("offline");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      arm();
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseFrames(buffer);
      buffer = parsed.rest;
      for (const f of parsed.frames) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(f.data);
        } catch {
          continue;
        }
        if (f.event === "meta" && typeof data.session_id === "string") handlers.onSession?.(data.session_id);
        else if (f.event === "status" && typeof data.step === "string") handlers.onStep?.(data.step);
        else if (f.event === "delta" && typeof data.text === "string") {
          started = true;
          handlers.onDelta?.(data.text);
        } else if (f.event === "replace" && typeof data.text === "string") {
          handlers.onReplace?.(data.text);
        } else if (f.event === "done") return { status: "ok", data: data as unknown as ChatResponse };
        else if (f.event === "error") {
          const failure: StreamFailure = apiError("unavailable");
          failure.refunded = data.refunded === true;
          failure.midStream = started;
          return failure;
        }
      }
    }
    // The connection ended without `done`: the answer is incomplete and was not saved.
    const broken: StreamFailure = apiError("offline");
    broken.midStream = started;
    return broken;
  } catch {
    const broken: StreamFailure = apiError("offline");
    broken.midStream = started;
    return broken;
  } finally {
    clearTimeout(stall);
    clearTimeout(total);
  }
}

