"use client";

import { useState } from "react";
import { Sparkles, Copy, Check } from "lucide-react";
import { noteAiBlocked } from "@/lib/auth";
import { generateItinerary } from "@/lib/api";
import { COPY } from "@/lib/copy";
import { AiGateCard, useAiAccess } from "@/features/ask/AiGate";
import { Button, Chip, ErrorState, Modal } from "@/components/ui";

interface ItineraryBuilderProps {
  open: boolean;
  onClose: () => void;
  defaultRegion?: string;
  defaultDays?: number;
}

const REGIONS = ["Rocky Mountains", "Boulder", "Denver Foothills", "Colorado Springs", "Aspen", "Telluride", "Steamboat Springs"];
const LABEL = "text-sm font-semibold text-muted";
const FIELD = "mt-1 h-11 w-full rounded-sm border border-border-strong bg-surface px-3 text-base text-text";

export default function ItineraryBuilder({ open, onClose, defaultRegion, defaultDays = 3 }: ItineraryBuilderProps) {
  const [days, setDays] = useState(defaultDays);
  const [difficulty, setDifficulty] = useState("");
  const [region, setRegion] = useState(defaultRegion || "");
  const [interests, setInterests] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useAiAccess();

  const handleGenerate = async () => {
    setLoading(true);
    setResult(null);
    setError(null);
    const data = await generateItinerary(days, difficulty || undefined, region || undefined, interests || undefined);
    if (data.status === "error") {
      // Rate limit, unavailable assistant and offline have their own fixed copy; other failures get the generic line.
      if (data.kind === "forbidden" && data.reason === "ai_not_enabled") noteAiBlocked("ai_not_enabled");
      const own = data.kind === "rate_limited" || data.kind === "auth_required" || data.kind === "forbidden" || data.kind === "unavailable" || data.kind === "offline";
      setError(own ? data.message : COPY.itineraryFailedDetail);
    } else {
      setResult(data.data.itinerary);
    }
    setLoading(false);
  };

  const handleCopy = () => {
    if (result) {
      navigator.clipboard.writeText(result).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Plan a trip">
      <div className="space-y-4">
        {gate.access !== "enabled" ? (
          <AiGateCard access={gate.access} retry={gate.retry} />
        ) : !result ? (
          <>
            <div>
              <span className={LABEL}>Trip length</span>
              <div className="mt-1 flex flex-wrap gap-2">
                {[1, 2, 3, 5, 7].map((d) => (
                  <Chip key={d} selected={days === d} onClick={() => setDays(d)}>
                    {d} {d === 1 ? "day" : "days"}
                  </Chip>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="itin-region" className={LABEL}>Region (optional)</label>
              <select id="itin-region" value={region} onChange={(e) => setRegion(e.target.value)} className={FIELD}>
                <option value="">Any region in Colorado</option>
                {REGIONS.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>

            <div>
              <span className={LABEL}>Difficulty (optional)</span>
              <div className="mt-1 flex flex-wrap gap-2">
                {[["", "Any"], ["easy", "Easy"], ["moderate", "Moderate"], ["hard", "Hard"]].map(([val, label]) => (
                  <Chip key={val} selected={difficulty === val} onClick={() => setDifficulty(val)}>
                    {label}
                  </Chip>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="itin-interests" className={LABEL}>Interests (optional)</label>
              <input
                id="itin-interests"
                type="text"
                value={interests}
                onChange={(e) => setInterests(e.target.value)}
                placeholder="e.g. waterfalls, wildlife, summit views"
                className={FIELD}
              />
            </div>

            {error && (
              <ErrorState role="alert" title={COPY.itineraryFailedTitle} message={error} onRetry={handleGenerate} />
            )}

            <Button onClick={handleGenerate} loading={loading} className="w-full" data-testid="itinerary-generate">
              <Sparkles className="size-4" aria-hidden="true" />
              {loading ? "Generating your itinerary…" : "Generate itinerary"}
            </Button>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-text">Your {days}-day Colorado hike plan</h3>
              <Button variant="secondary" size="sm" onClick={handleCopy}>
                {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            <div className="whitespace-pre-wrap rounded-lg border border-border bg-surface-2 p-4 text-base text-text">
              {result}
            </div>
            <Button variant="secondary" onClick={() => setResult(null)} className="w-full">
              Adjust preferences
            </Button>
          </>
        )}
      </div>
    </Modal>
  );
}
