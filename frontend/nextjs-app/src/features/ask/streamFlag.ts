/**
 * NEXT_PUBLIC_CHAT_STREAM: "1" (default) streams the answer, "0" uses the plain JSON POST /api/chat.
 * The value is inlined at build time (next.config.ts env block). No imports, so it is unit-testable.
 */
export function streamingEnabled(flag: string | undefined = process.env.NEXT_PUBLIC_CHAT_STREAM): boolean {
  return (flag ?? "1").trim() !== "0";
}

/** The Accept header of the chat request: the event stream asks the server to stream. */
export function chatAccept(enabled: boolean = streamingEnabled()): string {
  return enabled ? "text/event-stream" : "application/json";
}
