import { useFocusBack } from "./marketFocus.js";
import { formatWait } from "../../../../vendor/agenc-wallet/format.js";
import { DELIVERY_LACK_WORDS, DELIVERY_UNREAD_WORDS, type DeliveryLack, type JobView } from "../../../../vendor/agenc-wallet/types.js";
import { decidedUnread, deliveryReadWarning, outsideFile, tooLarge, UNREADABLE_ASKS_NOTE, UNREADABLE_AUTO_NOTE, UNREAD_DECISION, unreadDecisionWords } from "../../../../shared/deliveryUnread.js";

export { decidedUnread, UNREAD_DECISION };

/**
 * What "Why are you turning this down?" begins with when the wallet read the delivery and found that it lacks what was
 * asked for (`JobView.deliveryLack`). It goes to the provider in the person's name, so they see it and can write their own.
 */
export const LACK_REASONS: Readonly<Record<DeliveryLack, string>> = {
  declined: DELIVERY_LACK_WORDS.declined,
  no_pull_request: "I asked for a GitHub pull request. This delivery has no link to one.",
};

/** When a delivered job is paid if nobody reviews it, as one sentence, or nothing. */
function paidByLine(job: Pick<JobView, "autoApproveAt">, now: number): string[] {
  return job.autoApproveAt !== null ? [`If nobody reviews it, it is paid ${formatWait(job.autoApproveAt, now)}.`] : [];
}

/**
 * A delivery that is there but cannot be shown, for its buyer: why, what they can do, and when it is paid if nobody
 * reviews it (0.1.23: on a tester's Mac, outside workers' deliveries showed nothing but a fingerprint while their
 * review time ran out). Those workers recorded only the delivery's fingerprint and published it nowhere Market reads
 * deliveries from (`JobView.deliveryUnread`). The ways named are only the buttons the job offers. A private delivery
 * is read with its own buttons on the job, never from the delivery store (`privateDelivery`).
 */
export function deliveryUnreadLines(
  job: Pick<JobView, "deliveryUnread" | "canAskChanges" | "canRefund" | "autoApproveAt">,
  now: number = Date.now(),
  privateDelivery = false,
): string[] {
  const paidBy = paidByLine(job, now);
  if (privateDelivery) return ["This delivery is private, so it is not shown here. Read it with Inspect verified delivery, or Collect private delivery.", ...paidBy];
  const why = job.deliveryUnread;
  // Not looked for yet (it was delivered a moment ago), or by a Market from before 0.1.23 that does not say why.
  if (why === undefined) return ["This delivery has not been read here yet. Market looks for it again by itself.", ...paidBy];
  // Maybe later: it is read first, as any delivery (the job offers Try again).
  if (why === "unreachable") return [DELIVERY_UNREAD_WORDS[why], ...paidBy];
  return [...(tooLarge(why) || outsideFile(why) ? [] : [DELIVERY_UNREAD_WORDS[why]]),
    unreadDecisionWords({ turnDown: job.canRefund, askChanges: job.canAskChanges, why }), ...paidBy];
}

/**
 * Said in an open "Turn it down" or "Ask for changes" of a delivery that is still read first (not fetched yet, or not
 * reachable just now): why it cannot be sent yet, and when it is paid if nobody reviews it.
 */
export function unreadWaitLines(job: Pick<JobView, "autoApproveAt">, now: number = Date.now()): string[] {
  return ["The delivery could not be read yet, so this cannot be sent. Try again in a moment.", ...paidByLine(job, now)];
}

/**
 * Said where the delivery would be: it cannot be approved from here (the job shows no Approve and pay for it). One
 * that could not be fetched just now offers Try again, which looks for it again at once.
 */
export function DeliveryUnread({ job, privateDelivery = false, onTryAgain, busy = false }: {
  readonly job: JobView;
  readonly privateDelivery?: boolean;
  readonly onTryAgain?: (source?: string) => void;
  readonly busy?: boolean;
}) {
  const keep = useFocusBack(!!busy);
  const source = (job as JobView & { externalDelivery?: string }).externalDelivery;
  const again = !privateDelivery && (source || !decidedUnread(job)) && onTryAgain !== undefined;
  return (
    <>
      <h4>Delivery</h4>
      <p className="market-warn" role="status">
        {deliveryUnreadLines(job, Date.now(), privateDelivery).join(" ")}
        {again && <> <button type="button" className="market-link" disabled={busy} onClickCapture={keep} onClick={() => onTryAgain(source)}>{source ? "Open from the worker’s server" : "Try again"}</button></>}
      </p>
    </>
  );
}

/**
 * The wallet looked at this delivery and it cannot be read (404 or 410, empty, or not its fingerprint): said on the
 * job's card with when it is paid by itself, and that Market turns it down shortly before when the setting is on.
 * Shown beside a delivery that was read, too: it may be that a copy was read while another place is gone, and one that
 * was read can say itself that nothing was done. Market turns none of those down.
 */
export function DeliveryReadWarning({ job }: { readonly job: JobView }) {
  const words = deliveryReadWarning(job);
  if (words === null) return null;
  const unread = job.deliveryLack === undefined;
  return (
    <p className="market-warn" role="alert">
      {words}
      {unread && job.deliveryRead?.autoTurnDown === true && <> {UNREADABLE_AUTO_NOTE}</>}
      {unread && job.deliveryRead?.asksChanges === true && <> {UNREADABLE_ASKS_NOTE}</>}
    </p>
  );
}
