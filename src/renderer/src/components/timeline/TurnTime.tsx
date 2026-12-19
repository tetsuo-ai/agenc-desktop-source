/**
 * The chat look (timeline switch): a quiet centred line with the time above a
 * person's message that starts the chat, or that comes 30 minutes or more
 * after the turn before it ended. With Show message times on (Settings >
 * Appearance), every message the person sent gets one. Only times the app
 * was told; never a guess.
 */
import type { ReactNode } from "react";

import type { ChatTurn } from "../../turnModel.js";

/** A pause this long between turns earns the next message a time line. */
export const TURN_TIME_PAUSE = 30 * 60_000;

const timeOfDay = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayThisYear = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dayOtherYear = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

const dayStart = (at: Date): number => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** "Today 12:17 PM", "Yesterday 9:05 AM", "Nov 16, 9:31 PM" (with the year when it is not this one). */
export function turnTimeLabel(at: number, now: number = Date.now()): string {
  const when = new Date(at);
  const today = new Date(now);
  const days = Math.round((dayStart(today) - dayStart(when)) / 86_400_000);
  const time = timeOfDay.format(when);
  if (days <= 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  const day = (when.getFullYear() === today.getFullYear() ? dayThisYear : dayOtherYear).format(when);
  return `${day}, ${time}`;
}

/**
 * The person's messages that get a time line, by item id, with their time.
 * A message's time is when its turn started; `live` is when the person sent
 * the running turn's message, for the moment before the turn reports its
 * start. `continued`: earlier segments of the chat sit above, so the first
 * message here is not the first of the chat. `every`: each message gets its
 * own turn's time, wherever it sits, so a chat loaded in parts dates every
 * part the same way.
 */
export function turnTimes(
  turns: readonly ChatTurn[],
  options: { readonly live?: number | undefined; readonly continued?: boolean; readonly every?: boolean } = {},
): ReadonlyMap<string, number> {
  const times = new Map<string, number>();
  let first = options.continued !== true;
  let previousEnd: number | undefined;
  turns.forEach((turn, index) => {
    if (turn.user !== undefined) {
      const at = turn.startedAt ?? (turn.running && index === turns.length - 1 ? options.live : undefined);
      if (at !== undefined && Number.isFinite(at) && at > 0 &&
        (options.every === true || first || (previousEnd !== undefined && at - previousEnd >= TURN_TIME_PAUSE))) {
        times.set(turn.user.id, at);
      }
      first = false;
    }
    previousEnd = turn.endedAt;
  });
  return times;
}

export function TurnTime({ at }: { readonly at: number }): ReactNode {
  return <time className="tl-turn-time" dateTime={new Date(at).toISOString()}>{turnTimeLabel(at)}</time>;
}
