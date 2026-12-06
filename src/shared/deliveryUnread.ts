/**
 * A delivery nothing can be read for, decided on without reading it (0.1.23). On a tester's Mac two outside workers
 * recorded only their delivery's fingerprint and published it nowhere Market reads deliveries from; the job's
 * "Yes, turn it down" stayed disabled, since the panel decided only on a delivery it had read, and the review
 * deadline would have paid them for nothing. The wallet never needed the delivery to send a turn-down or a change
 * request: the lock was the panel's. The job's card and a chat say the same words, from here.
 */
import type { JobView } from "../vendor/agenc-wallet/types.js";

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
