"use client";

import ErrorBoundary from "@/components/ErrorBoundary";
import AppShell from "@/features/shell/AppShell";

export default function Home() {
  return (
    <ErrorBoundary action="reload" className="h-dvh justify-center">
      <AppShell />
    </ErrorBoundary>
  );
}
