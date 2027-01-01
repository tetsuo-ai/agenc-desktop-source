/** Exact time details for the Market "Lately" list. The relative time stays visible; the exact time is offered alongside it. */

export interface ExactActivityTime {
  readonly valid: boolean;
  /** Machine-readable UTC timestamp for the <time dateTime> attribute, or null when invalid. */
  readonly iso: string | null;
  /** Human readable exact time: local date, local time with zone, and the UTC timestamp. */
  readonly text: string;
}

export const UNKNOWN_ACTIVITY_TIME = "Exact time unavailable";

function isValidTimestamp(ts: unknown): ts is number {
  return typeof ts === "number" && Number.isFinite(ts) && !Number.isNaN(new Date(ts).getTime());
}

function zoneName(date: Date, locale?: string, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: "short" }).formatToParts(date);
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

/**
 * Formats the same entry timestamp as a local date and time (with its zone) plus the UTC timestamp.
 * Invalid, missing or out-of-range values return a safe fallback instead of throwing.
 */
export function exactActivityTime(ts: unknown, options: { locale?: string; timeZone?: string } = {}): ExactActivityTime {
  if (!isValidTimestamp(ts)) return { valid: false, iso: null, text: UNKNOWN_ACTIVITY_TIME };
  const date = new Date(ts);
  try {
    const local = new Intl.DateTimeFormat(options.locale, {
      timeZone: options.timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(date);
    const zone = zoneName(date, options.locale, options.timeZone);
    const utc = date.toISOString();
    return { valid: true, iso: utc, text: local + (zone ? " " + zone : "") + " (UTC " + utc + ")" };
  } catch {
    return { valid: false, iso: null, text: UNKNOWN_ACTIVITY_TIME };
  }
}

/** Accessible name for the time: the visible relative time followed by the exact time. */
export function activityTimeLabel(relative: string, exact: ExactActivityTime): string {
  return relative + ". " + exact.text;
}
