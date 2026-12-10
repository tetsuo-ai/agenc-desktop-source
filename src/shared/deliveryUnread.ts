/**
 * A delivery nothing can be read for, decided on without reading it (0.1.23). On a tester's Mac two outside workers
 * recorded only their delivery's fingerprint and published it nowhere Market reads deliveries from; the job's
 * "Yes, turn it down" stayed disabled, since the panel decided only on a delivery it had read, and the review
 * deadline would have paid them for nothing. The wallet never needed the delivery to send a turn-down or a change
 * request: the lock was the panel's. The job's card and a chat say the same words, from here.
 */
import { unreadableDeliveryWords, type JobView } from "../vendor/agenc-wallet/types.js";

/** What a buyer decides on when nothing can be read for a delivery (the owner's brief, word for word). */
export const UNREAD_DECISION = "Nothing can be read for this delivery: only its fingerprint was recorded.";

/**
 * Whether a delivery is decided on without reading it: one the provider never published where Market reads
 * deliveries from, or whose published copy is not what was recorded (`JobView.deliveryUnread`). It can be turned down
 * or sent back with a reason, never approved and paid. One that could not be fetched just now (`unreachable`), or was
 * not looked for yet, is still read first, and a private delivery is read with its own buttons (it has no reason).
 */
export function decidedUnread(job: Pick<JobView, "role" | "status" | "result" | "deliveryUnread" | "terms">): boolean {
  return job.role === "buying" && job.status === "delivered" && job.result === null && !job.terms?.contest &&
    (job.deliveryUnread === "unpublished" || job.deliveryUnread === "mismatch");
}

/** What the person is deciding on for such a delivery, naming only the ways there are. */
export function unreadDecisionWords(ways: { readonly turnDown: boolean; readonly askChanges: boolean }): string {
  const named = ways.turnDown && ways.askChanges ? "turn it down or ask for changes"
    : ways.turnDown ? "turn it down" : ways.askChanges ? "ask for changes" : null;
  return named === null ? UNREAD_DECISION : `${UNREAD_DECISION} You can ${named} without reading it.`;
}

/**
 * The same words for a chat's `market_status` and `market_review`, from the ways the tool offers (`can`), and how the
 * person decides: a chat only saves a draft, and the person says yes on the job's card in Market, as the wallet
 * requires for a turn-down.
 */
export function unreadChatWords(can: readonly unknown[]): string {
  const askChanges = can.includes("ask_changes");
  const turnDown = can.includes("draft_rejection");
  const words = unreadDecisionWords({ turnDown, askChanges });
  const tools = [askChanges ? "ask_changes" : null, turnDown ? "draft_rejection" : null].filter((tool): tool is string => tool !== null);
  return tools.length === 0 ? words
    : `${words} market_review with ${tools.join(" or ")} and a note saves it for the person, who says yes on the job's card in Market.`;
}

/**
 * 0.1.29: the warning for a delivery the wallet looked at and could not read (a 404 or 410, an empty body, or not what
 * its fingerprint records), while it is still waiting for its buyer. Null for any other delivery: one the wallet could
 * only not reach (unknown) is never called unreadable, and one it read is fine. The same words go to the job card, the
 * chat and the notification.
 */
export function deliveryReadWarning(job: Pick<JobView, "role" | "status" | "deliveryRead" | "autoApproveAt" | "terms">): string | null {
  if (job.role !== "buying" || job.status !== "delivered" || job.terms?.contest || job.deliveryRead?.state !== "unreadable" ||
      job.autoApproveAt === null) return null;
  return unreadableDeliveryWords(job.autoApproveAt);
}

/** What Market does about it by itself, when the setting is on. */
export const UNREADABLE_AUTO_NOTE =
  "If it still can't be read shortly before then, Market turns it down for you. You can turn that off in Settings > Market.";

/** What Market does by itself when the review time is too short for the turn-down to open first. */
export const UNREADABLE_ASKS_NOTE =
  "The review time is short, so if it still can't be read, Desktop asks for changes before the time is up.";

/** How a job Market turned down by itself for this reason says so. */
export const UNREADABLE_TURNED_DOWN = "This delivery could not be read, so Market turned it down for you before it was paid.";

const YOU_TURNED_DOWN = "You turned this down.";

/**
 * The wallet words a turn-down as the buyer's. When it was Market that turned the job down by itself
 * (`deliveryRead.turnedDown`), the first sentence says so and the rest of the line stays.
 */
export function autoTurnedDownText(job: Pick<JobView, "deliveryRead">, text: string): string {
  if (job.deliveryRead?.turnedDown !== true || !text.startsWith(YOU_TURNED_DOWN)) return text;
  return UNREADABLE_TURNED_DOWN + text.slice(YOU_TURNED_DOWN.length);
}

/** A wallet answer to jobs.list or jobs.get, with that sentence fixed on each job. */
export function withAutoTurnedDownWords(result: unknown): unknown {
  const fix = (job: unknown): unknown => {
    const view = job as { statusText?: unknown; deliveryRead?: JobView["deliveryRead"] } | null;
    if (view === null || typeof view !== "object" || typeof view.statusText !== "string") return job;
    const text = autoTurnedDownText(view as Pick<JobView, "deliveryRead">, view.statusText);
    return text === view.statusText ? job : { ...(view as object), statusText: text };
  };
  if (Array.isArray(result)) return result.map(fix);
  if (result !== null && typeof result === "object" && Array.isArray((result as { jobs?: unknown }).jobs)) {
    return { ...(result as object), jobs: (result as { jobs: unknown[] }).jobs.map(fix) };
  }
  if (result !== null && typeof result === "object" && "job" in result) return { ...(result as object), job: fix((result as { job: unknown }).job) };
  return fix(result);
}
