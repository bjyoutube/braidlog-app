/**
 * The last resort for a screen that cannot be drawn.
 *
 * Every secondary screen — stats, the graph, a note, the viewer test, the sign-in form — is a
 * lazy chunk. On a phone at the edge of a network, or right after a deploy replaced the hashed
 * file, that chunk can fail to arrive; without a boundary React unmounted the whole app and left
 * a blank page with no way back. This shows the sentence and a retry button instead.
 *
 * The retry reloads the document on purpose: a rejected dynamic import is cached by `React.lazy`
 * for the life of the page, so resetting state alone would only throw the same error again.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  t: (key: string) => string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  failed: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The reader gets one sentence; the reason stays in the console for whoever looks.
    console.error("braidlog: this screen failed to load", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-16 text-center text-[13px]"
        style={{ color: "var(--muted)" }}
      >
        <span>{this.props.t("error.loadFailed")}</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="stitch-btn h-9 px-3 text-xs text-white"
          style={{ backgroundColor: "var(--accent)" }}
        >
          {this.props.t("common.retry")}
        </button>
      </div>
    );
  }
}
