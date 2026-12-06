import { useEffect, useRef } from "react";
import { rereadMs } from "./readPace.js";

/** Said on a delivered job whose payment terms the wallet could not read yet. */
export const TERMS_UNREAD = "The payment terms could not be read yet. Market reads them again soon.";

interface ReviewTerms {
  readonly termsAvailable: boolean;
  readonly quote: { readonly canPay: boolean; readonly deliveryHash: string } | null;
}

/**
 * Why "Approve and pay" cannot pay right now, in a sentence for the card, or
 * null when it can. `reread` asks for the terms again. A press never ends in
 * silence, and nothing is paid without a payable quote for the delivery shown.
 */
export function approveBlocked(
  complete: boolean,
  record: ReviewTerms | null | undefined,
  shownHash: string | null,
): { readonly text: string; readonly reread: boolean } | null {
  if (!complete) return { text: "The whole delivery is still being read. Try again once it shows.", reread: false };
  // 0.1.23: nothing shown is never "changed since it was shown"; what cannot be read here is not paid from here.
  if (shownHash === null) return { text: "This delivery is not shown here, so it cannot be paid from here.", reread: false };
  if (record === undefined) return { text: "The payment terms are still being read. Try again in a moment.", reread: false };
  if (record === null || record.quote === null) {
    return { text: "The payment terms could not be read. Market is reading them again. Try again in a moment.", reread: true };
  }
  if (!record.quote.canPay) return { text: "This delivery cannot be paid from here right now. Open the job again to see why.", reread: true };
  if (shownHash !== record.quote.deliveryHash) {
    return { text: "The delivery changed since it was shown. Read it again, then approve.", reread: true };
  }
  return null;
}

/**
 * Reads unread payment terms again after each read that came back without them: 10 s after the first,
 * then longer each time, up to 2 minutes (`rereadMs`), back to the start once they are read (0.1.20 D4).
 * Once every 5 s, two wallet requests each, was the largest share of the request storm of 2026-11-30.
 */
export function useTermsReread(on: boolean, read: unknown, retry: () => void): void {
  const tries = useRef(0);
  useEffect(() => {
    if (!on) {
      tries.current = 0;
      return;
    }
    const timer = setTimeout(() => {
      tries.current++;
      retry();
    }, rereadMs(0, tries.current + 1));
    return () => clearTimeout(timer);
  // retry is a new function every render; the timer follows each read.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, read]);
}
