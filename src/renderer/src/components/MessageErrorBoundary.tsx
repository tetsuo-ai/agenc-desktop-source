import { Component, type ErrorInfo, type ReactNode } from "react";

/** Keep failures local to one message; a new message identity mounts afresh. */
export class MessageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } { return { failed: true }; }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[transcript] Message rendering failed", error, info.componentStack);
  }

  render(): ReactNode {
    return this.state.failed
      ? <div className="notice-line err" role="note">This message could not be displayed.</div>
      : this.props.children;
  }
}
