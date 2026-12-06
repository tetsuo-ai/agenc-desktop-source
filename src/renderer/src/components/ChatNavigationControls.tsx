import type { ReactNode } from "react";
import { motionEnabled } from "../motion.js";
import { HeaderIcon } from "./HeaderIcons.js";
import "./ui-icon.css";

function ArrowIcon({
  direction,
}: {
  readonly direction: "back" | "forward";
}): ReactNode {
  // The chat look (timeline switch) draws the header's own set.
  if (motionEnabled()) return <HeaderIcon name={direction} />;
  const transform =
    direction === "forward" ? "translate(16 0) scale(-1 1)" : undefined;

  return (
    <svg
      className="ui-icon-svg"
      data-ui-icon={`arrow-${direction}`}
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M9.75 3.5 5.25 8l4.5 4.5M5.5 8h6"
        transform={transform}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ChatNavigationControls({
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  className,
}: {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly onGoBack: () => void;
  readonly onGoForward: () => void;
  readonly className?: string;
}): ReactNode {
  return (
    <div
      className={`chat-navigation${className === undefined ? "" : ` ${className}`}`}
      role="group"
      aria-label="Chat navigation"
    >
      <button
        className="chat-navigation-button"
        type="button"
        title="Go back"
        aria-label="Go back"
        disabled={!canGoBack}
        onClick={onGoBack}
      >
        <ArrowIcon direction="back" />
      </button>
      <button
        className="chat-navigation-button"
        type="button"
        title="Go forward"
        aria-label="Go forward"
        disabled={!canGoForward}
        onClick={onGoForward}
      >
        <ArrowIcon direction="forward" />
      </button>
    </div>
  );
}
