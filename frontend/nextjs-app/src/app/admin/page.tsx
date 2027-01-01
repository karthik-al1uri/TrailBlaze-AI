"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { EmptyState, SignInSheet, Skeleton, Tabs } from "@/components/ui";
import SignInPrompt from "@/components/SignInPrompt";
import ErrorBoundary from "@/components/ErrorBoundary";
import { useAuth } from "@/lib/auth";
import { COPY } from "@/lib/copy";
import { formatVersion } from "@/lib/version";

const loading = () => <Skeleton className="h-48 w-full" />;
const Overview = dynamic(() => import("@/features/admin/Overview"), { ssr: false, loading });
const AccessRequests = dynamic(() => import("@/features/admin/AccessRequests"), { ssr: false, loading });
const ExportBackup = dynamic(() => import("@/features/admin/ExportBackup"), { ssr: false });
const Users = dynamic(() => import("@/features/admin/Users"), { ssr: false, loading });
const Questions = dynamic(() => import("@/features/admin/Questions"), { ssr: false, loading });
const ReviewsAdmin = dynamic(() => import("@/features/admin/ReviewsAdmin"), { ssr: false, loading });
const ClientErrors = dynamic(() => import("@/features/admin/Lists").then((m) => m.ClientErrors), { ssr: false, loading });
const FeedbackList = dynamic(() => import("@/features/admin/Lists").then((m) => m.FeedbackList), { ssr: false, loading });
const Health = dynamic(() => import("@/features/admin/Health"), { ssr: false, loading });
const TopTrails = dynamic(() => import("@/features/admin/Lists").then((m) => m.TopTrails), { ssr: false, loading });

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "requests", label: "Access" },
  { id: "users", label: "Users" },
  { id: "questions", label: "Questions" },
  { id: "reviews", label: "Reviews" },
  { id: "errors", label: "Errors" },
  { id: "feedback", label: "Feedback" },
  { id: "trails", label: "Top trails" },
  { id: "health", label: "Health" },
];

function Section({ id }: { id: string }) {
  switch (id) {
    case "requests":
      return <AccessRequests />;
    case "users":
      return <Users />;
    case "questions":
      return <Questions />;
    case "reviews":
      return <ReviewsAdmin />;
    case "errors":
      return <ClientErrors />;
    case "feedback":
      return <FeedbackList />;
    case "trails":
      return <TopTrails />;
    case "health":
      return <Health />;
    default:
      return <Overview />;
  }
}

function Dashboard() {
  const auth = useAuth();
  const [tab, setTab] = useState("overview");

  if (auth.status === "loading" || (auth.status === "signed-in" && !auth.me && auth.meState !== "error")) {
    return <Skeleton className="h-48 w-full" />;
  }
  if (auth.status === "signed-out") {
    return (
      <SignInPrompt
        testId="admin-signin"
        headingLevel={2}
        title="Sign in to continue"
        text="This page is for the TrailBlaze admin. Sign in with your Google account to see it."
      />
    );
  }
  if (auth.me && !auth.me.is_admin) {
    return <EmptyState headingLevel={2} title="Not available" text={COPY.adminOnly} />;
  }
  return (
    <div data-testid="admin-dashboard">
      <p data-testid="admin-build" className="mb-2 text-xs text-muted">
        Build {formatVersion()}
      </p>
      <div className="mb-3">
        <ExportBackup />
      </div>
      <div className="overflow-x-auto" role="presentation">
        <Tabs
          tabs={TABS}
          value={tab}
          onValueChange={setTab}
          label="Admin sections"
          idPrefix="admin"
          testIdPrefix="admin-tab"
          className="min-w-200"
        />
      </div>
      <div
        role="tabpanel"
        id={`admin-panel-${tab}`}
        aria-labelledby={`admin-tab-${tab}`}
        tabIndex={0}
        className="pt-4"
        data-testid="admin-panel"
      >
        <ErrorBoundary action="reload">
          <Section id={tab} />
        </ErrorBoundary>
      </div>
    </div>
  );
}

export default function AdminPage() {
  return (
    <div className="min-h-dvh bg-bg text-text">
      <main className="mx-auto max-w-5xl px-4 py-6">
        <Link href="/" className="inline-flex min-h-11 items-center text-sm font-semibold text-accent underline">
          Back to TrailBlaze
        </Link>
        <h1 className="mb-4 text-xl font-semibold text-text">Admin</h1>
        <Dashboard />
      </main>
      <SignInSheet />
    </div>
  );
}
