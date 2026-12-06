/**
 * Bounded numeric settings typed as text.
 *
 * A number input hands React whatever has been typed so far, and a half
 * typed value is not a setting: "1" on the way to "16" is below the UI size
 * floor, an emptied field reads as 0, and 0 means "no limit" for the goal
 * caps. So typing edits a draft. A draft already inside the bounds may apply
 * at once; anything else waits for blur or Enter, when it is clamped or, for
 * empty and non-numeric text, dropped in favour of the current value.
 */
export interface NumberBounds {
  readonly min: number;
  readonly max: number;
  /** Round to a whole number (font sizes). */
  readonly integer?: boolean;
}

export interface BoundedNumberResult {
  /** The value to store and show. */
  readonly value: number;
  /** What to tell the person, or null when the draft was taken as typed. */
  readonly message: string | null;
}

/** The draft as a number when it already sits inside the bounds, else null. */
export function boundedNumberInRange(draft: string, bounds: NumberBounds): number | null {
  const text = draft.trim();
  if (text.length === 0) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < bounds.min || value > bounds.max) return null;
  if (bounds.integer === true && !Number.isInteger(value)) return null;
  return value;
}

/** Settle a finished draft against the bounds and the value it started from. */
export function resolveBoundedNumber(draft: string, current: number, bounds: NumberBounds): BoundedNumberResult {
  const text = draft.trim();
  const parsed = text.length === 0 ? Number.NaN : Number(text);
  if (!Number.isFinite(parsed)) {
    return { value: current, message: `Enter a number from ${bounds.min} to ${bounds.max}.` };
  }
  const value = bounds.integer === true ? Math.round(parsed) : parsed;
  if (value < bounds.min) return { value: bounds.min, message: `The lowest value is ${bounds.min}.` };
  if (value > bounds.max) return { value: bounds.max, message: `The highest value is ${bounds.max}.` };
  return { value, message: null };
}
