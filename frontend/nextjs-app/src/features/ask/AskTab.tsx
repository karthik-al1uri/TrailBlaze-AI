"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import ChatPanel from "@/components/ChatPanel";
import { useAppStore } from "@/store/app";

const ItineraryBuilder = dynamic(() => import("@/components/ItineraryBuilder"), { ssr: false });

export default function AskTab() {
  const [planOpen, setPlanOpen] = useState(false);
  const region = useAppStore((s) => s.region);
  return (
    <>
      <ChatPanel onPlanTrip={() => setPlanOpen(true)} />
      {planOpen && (
        <ItineraryBuilder open onClose={() => setPlanOpen(false)} defaultRegion={region || undefined} defaultDays={3} />
      )}
    </>
  );
}
