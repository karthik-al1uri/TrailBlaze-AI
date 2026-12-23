"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { reportRenderError } from "@/lib/clientErrors";
import { ErrorState } from "./ui";

interface Props {
  children: ReactNode;
  /** "reload" reloads the page (app shell); "retry" re-renders the children (a tab). */
  action?: "reload" | "retry";
  className?: string;
}

/**
 * Catches render errors below it, reports them once (clientErrors) and shows a calm
 * "Something went wrong" instead of a white screen.
 */
export default class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportRenderError(error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const reload = this.props.action === "reload";
    return (
      <ErrorState
        role="alert"
        title="Something went wrong"
        message={reload ? "Reload the page to continue." : "This section couldn't be shown. Try again."}
        retryLabel={reload ? "Reload" : "Retry"}
        onRetry={() => (reload ? window.location.reload() : this.setState({ failed: false }))}
        className={this.props.className}
      />
    );
  }
}
