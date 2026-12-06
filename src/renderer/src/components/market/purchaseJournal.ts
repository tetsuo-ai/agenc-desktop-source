import { useState } from "react";
import { MarketError, marketCall } from "../../market.js";

/** Only the quote ID is stored. The wallet remains the authority on its outcome. */
export function purchaseJournal(scope: string, storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined = globalThis.localStorage) {
  const key = "market.purchase.v1:" + scope;
  return {
    pending: () => storage?.getItem(key) ?? null,
    outcome: (id: string) => marketCall("approvals.outcome", { approvalId: id }),
    async confirm(id: string) {
      if (!storage) throw new Error("Market cannot save this quote for recovery.");
      const pending = storage.getItem(key);
      if (pending && pending !== id) throw new Error("Check the previous purchase first.");
      storage.setItem(key, id);
      try {
        return (await marketCall("approvals.decide", { approvalId: id, approve: true })).job;
      } catch (error) {
        // These replies leave the draft unfunded. The form can show the
        // wallet's reason and keep this quote or request fresh terms.
        if (error instanceof MarketError && ["NOT_ENOUGH_MONEY", "NOT_AVAILABLE", "PRICE_CHANGED"].includes(error.code) &&
            storage.getItem(key) === id) storage.removeItem(key);
        throw error;
      }
    },
    clear(id: string) {
      if (storage?.getItem(key) === id) storage.removeItem(key);
    },
  };
}

export function usePurchaseJournal(scope: string) {
  const journal = purchaseJournal(scope);
  const [pending, setPending] = useState(() => journal.pending());
  return {
    pending,
    async confirm(id: string) {
      try {
        const job = await journal.confirm(id);
        journal.clear(id);
        return job;
      } finally {
        setPending(journal.pending());
      }
    },
    clear(id: string) {
      journal.clear(id);
      setPending(journal.pending());
    },
  };
}
