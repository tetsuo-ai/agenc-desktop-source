/**
 * Normal no-session home. First-launch setup is owned by FirstRunFlow so
 * returning users never re-enter onboarding after a daemon reconnect.
 */

import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { useEffect, useState, type ReactNode } from "react";

import { AgencLogo } from "./AgencLogo.js";

/**
 * What AgenC's agents do, on the marketplace and off it, one short phrase at a
 * time. Kept short: the slot is as wide as the longest phrase.
 */
const CYCLE_WORDS = [
  "build for you",
  "hire help",
  "sell their work",
  "earn for you",
  "research for you",
] as const;

const CYCLE_MS = 3200;

/**
 * One word at a time, using the same accent and motion as the rest of the app.
 * Every word stays mounted and stacked in one grid cell, so the slot is as
 * wide as the longest of them and the sentence in front never shifts as
 * they swap.
 */
function WordCycle(): ReactNode {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = (): void => {
      clearInterval(timer);
      timer = undefined;
      if (!reduced.matches && isWindowVisible()) {
        timer = setInterval(() => setIndex(current => (current + 1) % CYCLE_WORDS.length), CYCLE_MS);
      }
    };
    sync();
    reduced.addEventListener("change", sync);
    const unsubscribeVisibility = onWindowVisibility(sync);
    return () => {
      clearInterval(timer);
      reduced.removeEventListener("change", sync);
      unsubscribeVisibility();
    };
  }, []);
  return (
    <span className="word-cycle" aria-hidden="true">
      {CYCLE_WORDS.map((word, position) => (
        <span
          key={word}
          className={`word-cycle-word ${position === index ? "on" : ""}`}
        >
          {word}
        </span>
      ))}
    </span>
  );
}

export function EmptyState({
  below,
  tagline,
  personName = "",
}: {
  readonly below?: ReactNode;
  /** The name from Settings > Profile: a quiet "Welcome back" over the product line. */
  readonly personName?: string;
  /**
   * Stands in for the product line under the logo.
   *
   * Used by the first-run choice, where the line that belongs there is the one
   * describing the card being offered. Two lines saying different things, one
   * about the product and one about the choice below it, read as two competing
   * headlines rather than one screen.
   */
  readonly tagline?: ReactNode;
} = {}): ReactNode {
  return (
    // The hero keeps its own centring; anything passed in sits under it and
    // shares the same column, so the screen stays one centred stack.
    <div className={`welcome ${below === undefined ? "" : "has-choices"}`}>
      <div className="welcome-hero">
        <AgencLogo className="welcome-logo" />
        {tagline === undefined ? (
          <>
            <p className="welcome-title" aria-label="Agents that build for you, hire help, sell their work, earn for you and research for you.">
              agents that <WordCycle />
            </p>
          </>
        ) : (
          tagline
        )}
      </div>
      {below}
    </div>
  );
}
