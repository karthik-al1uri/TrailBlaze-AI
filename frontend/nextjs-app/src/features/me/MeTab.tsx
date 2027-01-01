"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { Button, Card, Skeleton } from "@/components/ui";
import ReportProblem from "@/features/feedback/ReportProblem";
import AppVersion from "@/features/shell/AppVersion";
import { feedbackUrl } from "@/lib/feedback";
import AccountCard from "./AccountCard";
import SkiStyleControl from "./SkiStyleControl";
import ThemeControl from "./ThemeControl";

const FitnessPanel = dynamic(() => import("./FitnessPanel"), {
  ssr: false,
  loading: () => <Skeleton className="h-40 w-full" />,
});

export default function MeTab() {
  const feedback = feedbackUrl(process.env.NEXT_PUBLIC_FEEDBACK_FORM_URL);
  const [reporting, setReporting] = useState(false);
  return (
    <div className="h-full space-y-3 overflow-y-auto px-3 pb-4">
      <h2 className="px-1 pt-3 text-lg font-semibold text-text">Me</h2>

      <AccountCard />

      <Card>
        <h3 className="mb-2 text-base font-semibold text-text">Fitness profile</h3>
        <FitnessPanel />
      </Card>

      <Card data-testid="settings">
        <h3 className="mb-3 text-base font-semibold text-text">Settings</h3>
        <h4 className="mb-2 text-sm font-semibold text-muted">Theme</h4>
        <ThemeControl />
        <h4 className="mb-1 mt-4 text-sm font-semibold text-muted">Map</h4>
        <SkiStyleControl />
      </Card>

      <Card>
        <h3 className="text-base font-semibold text-text">Something not working?</h3>
        <p className="mt-1 text-sm text-muted">Tell us what went wrong.</p>
        <Button variant="secondary" onClick={() => setReporting(true)} data-testid="report-problem" className="mt-3">
          Report a problem
        </Button>
      </Card>

      <Card>
        <h3 className="mb-2 text-base font-semibold text-text">About</h3>
        <AppVersion />
        <h4 className="mt-3 text-sm font-semibold text-text">Credits</h4>
        <p data-testid="about-credits" className="mt-1 text-sm text-muted">
          Trail data from COTREX (Colorado Parks and Wildlife), the US Forest Service (USFS), the National Park
          Service (NPS) and © OpenStreetMap contributors (ODbL). Map tiles from OpenStreetMap, OpenTopoMap, Esri,
          USGS and Waymarked Trails.
        </p>
        <h4 className="mt-3 text-sm font-semibold text-text">Install on your phone</h4>
        <p data-testid="about-install" className="mt-1 text-sm text-muted">
          iPhone: open TrailBlaze in Safari, tap the Share button, then choose Add to Home Screen.
        </p>
        <p className="mt-1 text-sm text-muted">
          Android: open TrailBlaze in Chrome, tap the menu, then choose Install app.
        </p>
        {feedback && (
          <p className="mt-3 text-sm">
            <a
              href={feedback}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="give-feedback"
              className="inline-flex min-h-11 items-center font-semibold text-accent underline"
            >
              Give feedback
            </a>
          </p>
        )}
        <p className="mt-3 text-sm">
          <Link href="/privacy" className="font-semibold text-accent underline">
            Privacy notice
          </Link>
        </p>
      </Card>
      <ReportProblem open={reporting} onClose={() => setReporting(false)} />
    </div>
  );
}
