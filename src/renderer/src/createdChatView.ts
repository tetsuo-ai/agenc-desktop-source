/** Where the person is: the open chat (null = New session) and how many times they have navigated. */
export interface ViewMark {
  readonly sessionId: string | null;
  readonly epoch: number;
}

/**
 * A chat Core makes a second or two after the first message takes the view
 * only while the person is still where they sent it from. A click on another
 * chat, or on New session, in that time wins (rt5-c bug 5).
 */
export function personStayed(atStart: ViewMark, now: ViewMark): boolean {
  return atStart.sessionId === now.sessionId && atStart.epoch === now.epoch;
}
