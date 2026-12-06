/**
 * Compact context meter. The quiet track stays stable while its accent arc
 * follows the session's context fraction. Click for the accounting panel.
 */

import { type ReactNode } from "react";

import type { TranscriptItem } from "../store.js";
import "./context-polish.css";

export { contextWindowFor, sessionContextWindow } from "../contextInspection.js";

/** The usual English approximation, good enough for a gauge. */
const CHARS_PER_TOKEN = 4;

/**
 * System prompt plus tool schemas, which the daemon prepends to every
 * call. Measured against a fresh session: a single trivial turn already
 * reports ~17k input tokens.
 */
const CONTEXT_BASELINE_TOKENS = 17_000;

/**
 * Context is the conversation the next call will carry, so it is measured
 * from the transcript and grows as the turn streams.
 *
 * A turn's reported `inputTokens` cannot be used for this: it is the SUM
 * over every model call the turn made, and a turn that runs fifteen tools
 * re-sends the conversation fifteen times. Reading that as "context used"
 * put a two-turn session at 656k of a 500k window — a full red gauge on a
 * conversation that had barely started.
 *
 * The blind spot is the other direction: tool RESULTS enter the real
 * context but never reach the app (the stream carries calls only), so a
 * browsing-heavy session sits above this estimate.
 */
export function estimateContextTokens(
  items: readonly TranscriptItem[],
): number {
  let chars = 0;
  for (const item of items) {
    if (item.kind === "user" || item.kind === "assistant") {
      chars += item.text.length;
    } else if (item.kind === "tool") {
      chars += item.toolName.length;
      if (item.input !== undefined) {
        try {
          chars += JSON.stringify(item.input).length;
        } catch {
          // Unserializable input: its name alone is already counted.
        }
      }
    }
  }
  if (chars === 0) return 0;
  return CONTEXT_BASELINE_TOKENS + Math.round(chars / CHARS_PER_TOKEN);
}

export function contextFraction(
  contextUsed: number,
  contextWindow: number | null,
): number {
  if (contextWindow === null || contextWindow <= 0) return 0;
  return Math.min(1, Math.max(0, contextUsed / contextWindow));
}

/** Context capacity, without gradients, shadows or a second activity spinner. */
export function ContextOrb({
  contextUsed,
  contextWindow,
  running,
  size = 30,
  title,
  onClick,
}: {
  readonly contextUsed: number;
  /** Null until anything knows this model's window; the orb then reads as
   *  untouched rather than claiming a share of a window it invented. */
  readonly contextWindow: number | null;
  readonly running: boolean;
  readonly size?: number;
  readonly title?: string;
  readonly onClick?: () => void;
}): ReactNode {
  const fraction = contextFraction(contextUsed, contextWindow);
  const percent = fraction * 100;
  // Keep the existing warning/critical thresholds and unknown-window behavior.
  const level = percent >= 90 ? "critical" : percent >= 75 ? "warning" : "";
  const label = title ?? (contextWindow === null
    ? "Context limit not available: click for details"
    : `Context est. ${Math.round(percent)}% used: click for details`);

  const gauge = (
    <svg
      className={`context-gauge context-gauge-polished ${level} ${running ? "running" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
    >
      <circle className="ctx-meter-track" cx="32" cy="32" r="24" />
      <circle className="ctx-meter-value" cx="32" cy="32" r="24" pathLength="100"
        strokeDasharray="100" strokeDashoffset={100 - percent}
        style={{ opacity: percent === 0 ? 0 : 1 }} />
      <path className="ctx-meter-symbol" d="M24 25h16M24 32h16M24 39h10" />
    </svg>
  );
  if (onClick === undefined) return gauge;
  return (
    <button
      type="button"
      className="context-orb-btn context-meter-button"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      {gauge}
    </button>
  );
}

export { TokenCorePanel } from "./SessionContextPanel.js";
