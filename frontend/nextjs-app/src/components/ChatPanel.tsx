"use client";

import { useEffect, useRef, useState } from "react";
import { Send, Bot, User, Mic, MicOff, Globe, CalendarDays, TriangleAlert, WifiOff } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { Button, Chip, IconButton } from "@/components/ui";
import { COPY } from "@/lib/copy";
import AnswerFeedback from "@/features/ask/AnswerFeedback";
import { AiGateCard, quotaLine, useAiAccess, useResetChatOnAccountChange } from "@/features/ask/AiGate";
import { useChatSend } from "@/features/ask/useChat";
import { useStreamStore } from "@/features/ask/streamStore";
import { useAppStore, type ChatNotice } from "@/store/app";

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface ChatPanelProps {
  /** Opens the itinerary builder ("Plan a 3-day trip"). */
  onPlanTrip: () => void;
}

/** Seconds left until `retryAt` (epoch ms), ticking once a second; 0 when there is no wait. */
function useCountdown(retryAt: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retryAt) return;
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [retryAt]);
  return retryAt ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : 0;
}

/**
 * A failed send: a system notice (not an assistant bubble) with Retry. A rate limit shows the
 * server's message in a warning notice and enables Retry when the Retry-After wait is over.
 */
function NoticeBar({ notice, onRetry }: { notice: ChatNotice; onRetry: () => void }) {
  const wait = useCountdown(notice.retryAt);
  const limited = notice.kind === "rate_limited";
  const Icon = notice.kind === "offline" ? WifiOff : TriangleAlert;
  return (
    <div
      role={limited ? "status" : "alert"}
      data-testid="chat-notice"
      data-kind={notice.kind}
      className={`flex items-start gap-3 rounded-lg border px-3 py-2 ${
        limited ? "border-warning bg-warning-subtle" : "border-border bg-surface-2"
      }`}
    >
      <Icon className={`mt-0.5 size-5 shrink-0 ${limited ? "text-warning" : "text-muted"}`} aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-sm text-text">{notice.message}</p>
        {limited && wait > 0 && (
          <p className="text-sm font-semibold text-text" data-testid="chat-countdown">
            Try again in {wait} s
          </p>
        )}
        <Button variant="secondary" size="sm" onClick={onRetry} disabled={wait > 0} data-testid="chat-retry">
          Retry
        </Button>
      </div>
    </div>
  );
}

/** The Ask AI tab: one header, the conversation, and the input pinned to the bottom. */
export default function ChatPanel({ onPlanTrip }: ChatPanelProps) {
  const messages = useAppStore((s) => s.chatMessages);
  const isLoading = useAppStore((s) => s.chatLoading);
  const waking = useAppStore((s) => s.chatWaking);
  const notice = useAppStore((s) => s.chatNotice);
  const openTrailRef = useAppStore((s) => s.openTrailRef);
  const streamText = useStreamStore((s) => s.text);
  const send = useChatSend();
  const gate = useAiAccess();
  useResetChatOnAccountChange();
  const [input, setInput] = useState("");
  const [isListening, setIsListening] = useState(false);
  const [chatLang, setChatLang] = useState<"en" | "es">("en");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: streamText ? "auto" : "smooth" });
  }, [messages, notice, streamText]);

  const handleSend = async () => {
    const query = input.trim();
    if (!query || isLoading) return;
    setInput("");
    await send(query, chatLang);
    inputRef.current?.focus();
  };

  const toggleVoice = () => {
    const speechWindow = window as unknown as {
      webkitSpeechRecognition?: SpeechRecognitionCtor;
      SpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechRecognition = speechWindow.webkitSpeechRecognition || speechWindow.SpeechRecognition;
    if (!SpeechRecognition) {
      alert("Speech recognition is not supported in this browser.");
      return;
    }
    if (isListening && recognitionRef.current) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setInput((prev) => (prev ? prev + " " + transcript : transcript));
      setIsListening(false);
    };
    recognition.onerror = () => setIsListening(false);
    recognition.onend = () => setIsListening(false);
    recognitionRef.current = recognition;
    recognition.start();
    setIsListening(true);
  };

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold text-text">Ask AI</h2>
        <Chip
          selected={false}
          onClick={() => setChatLang((prev) => (prev === "en" ? "es" : "en"))}
          aria-label={`${chatLang === "en" ? "EN" : "ES"} answer language, tap to switch`}
          className="gap-1"
        >
          <Globe className="size-4" aria-hidden="true" />
          {chatLang === "en" ? "EN" : "ES"}
        </Chip>
      </div>

      <div className="chat-messages min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="flex justify-start">
          <Button variant="secondary" size="sm" onClick={onPlanTrip} data-testid="plan-trip">
            <CalendarDays className="size-4" aria-hidden="true" />
            Plan a 3-day trip
          </Button>
        </div>
        {messages.map((msg, i) => (
          <div
            key={i}
            data-testid="chat-message"
            className={`flex gap-2 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            {msg.role === "assistant" && (
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent-subtle">
                <Bot className="size-4 text-accent" aria-hidden="true" />
              </div>
            )}
            <div className="max-w-[85%] min-w-0">
              <div
                className={`rounded-lg px-3 py-2 text-base ${
                  msg.role === "user" ? "bg-accent text-on-accent" : "bg-surface-2 text-text"
                }`}
              >
                <div className="prose-chat">
                  <ReactMarkdown>{msg.content}</ReactMarkdown>
                </div>
              </div>
              {msg.trails && msg.trails.length > 0 && (
                <div className="mt-2 flex flex-col gap-2" data-testid="chat-trail-cards">
                  {msg.trails.slice(0, 5).map((t, n) => (
                    <button
                      key={t.trail_id ?? t.name}
                      type="button"
                      aria-describedby={`chat-card-${i}-${n}`}
                      onClick={() => openTrailRef(t)}
                      className="flex min-h-11 w-full items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-left hover:bg-surface-2"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text">{t.name}</span>
                      <span id={`chat-card-${i}-${n}`} aria-hidden="true" className="shrink-0 text-xs text-muted">
                        {[t.difficulty, typeof t.length_miles === "number" ? `${Math.round(t.length_miles * 10) / 10} mi` : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {msg.role === "assistant" && msg.id && (
                <AnswerFeedback key={msg.id} messageId={msg.id} rating={msg.rating} />
              )}
            </div>
            {msg.role === "user" && (
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent">
                <User className="size-4 text-on-accent" aria-hidden="true" />
              </div>
            )}
          </div>
        ))}

        {notice && !isLoading && <NoticeBar notice={notice} onRetry={() => void send(notice.query, notice.language, true)} />}

        {isLoading && streamText && (
          <div className="flex justify-start gap-2" data-testid="chat-streaming" aria-busy="true">
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent-subtle">
              <Bot className="size-4 text-accent" aria-hidden="true" />
            </div>
            <div className="max-w-[85%] min-w-0 rounded-lg bg-surface-2 px-3 py-2 text-base text-text">
              <div className="prose-chat">
                <ReactMarkdown>{streamText}</ReactMarkdown>
              </div>
            </div>
          </div>
        )}

        {isLoading && !streamText && (
          <div role="status" data-testid="chat-typing" className="flex justify-start gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-accent-subtle">
              <Bot className="size-4 text-accent" aria-hidden="true" />
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-surface-2 px-4 py-3">
              {waking && <span className="mr-1 text-sm text-muted">{COPY.assistantWaking}</span>}
              <span className="typing-dot inline-block size-2 rounded-full bg-muted" />
              <span className="typing-dot inline-block size-2 rounded-full bg-muted" />
              <span className="typing-dot inline-block size-2 rounded-full bg-muted" />
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <div className="shrink-0 border-t border-border bg-surface p-3">
        {gate.access !== "enabled" ? (
          <AiGateCard access={gate.access} retry={gate.retry} />
        ) : (
          <>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleSend()}
                placeholder="Ask about Colorado trails..."
                aria-label="Ask about Colorado trails"
                data-testid="chat-input"
                className="h-11 min-w-0 flex-1 rounded-sm border border-border-strong bg-surface px-3 text-base text-text placeholder:text-muted"
                disabled={isLoading}
              />
              <IconButton
                aria-label={isListening ? "Stop listening" : "Voice input"}
                pressed={isListening}
                onClick={toggleVoice}
                className="bg-surface-2"
              >
                {isListening ? <MicOff className="size-5" aria-hidden="true" /> : <Mic className="size-5" aria-hidden="true" />}
              </IconButton>
              <IconButton
                aria-label="Send message"
                onClick={handleSend}
                disabled={isLoading || !input.trim()}
                data-testid="chat-send"
                className="bg-accent text-on-accent hover:bg-accent-hover"
              >
                <Send className="size-5" aria-hidden="true" />
              </IconButton>
            </div>
            {quotaLine(gate.quota) && (
              <p className="mt-2 text-xs text-muted" data-testid="ai-quota">
                {quotaLine(gate.quota)}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
