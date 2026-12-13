/**
 * Warnings before a delivery's review time ends. A delivery nobody answers is
 * accepted and paid by itself when its review time ends, so the buyer is told
 * twice before that happens: with 12 hours left and with 1 hour left. Nothing
 * here accepts, sends or pays anything; it only says how long is left.
 */

export const REVIEW_WARN_EARLY_MS = 12 * 3_600_000;
export const REVIEW_WARN_LATE_MS = 3_600_000;

export type ReviewWarningMark = "12h" | "1h";

/** Which warning is due now for a review that ends at `dueAt`, or null when none is. */
export function reviewWarningMark(dueAt: number, nowMs: number): ReviewWarningMark | null {
  const left = dueAt - nowMs;
  if (left <= 0) return null;
  if (left <= REVIEW_WARN_LATE_MS) return "1h";
  if (left <= REVIEW_WARN_EARLY_MS) return "12h";
  return null;
}

/** "2 days 3 hours", "11 hours 20 minutes", "40 minutes", "less than a minute". */
export function plainDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (days > 0) return hours > 0 ? `${unit(days, "day")} ${unit(hours, "hour")}` : unit(days, "day");
  if (hours > 0) return mins > 0 ? `${unit(hours, "hour")} ${unit(mins, "minute")}` : unit(hours, "hour");
  return unit(mins, "minute");
}

/**
 * The line on a delivered job in the Jobs list: how long is left to review it,
 * and whether that is short enough to stand out (under 12 hours).
 */
export function reviewTimeLeft(dueAt: number, nowMs: number): { readonly text: string; readonly warn: boolean } {
  const left = dueAt - nowMs;
  if (left <= 0) return { text: "Review time has ended. It is paid by itself.", warn: true };
  return { text: `Review time left: ${plainDuration(left)}`, warn: left < REVIEW_WARN_EARLY_MS };
}

/** The desktop notification for a warning. The job's title is left out: a notification is no place for it. */
export function reviewWarningNotice(mark: ReviewWarningMark, dueAt: number, nowMs: number): { readonly title: string; readonly body: string } {
  return {
    title: mark === "1h" ? "1 hour left to review a delivery" : "12 hours left to review a delivery",
    body: `If nobody answers, it is accepted and paid by itself in ${plainDuration(Math.max(0, dueAt - nowMs))}. Open the job in Market.`,
  };
}
