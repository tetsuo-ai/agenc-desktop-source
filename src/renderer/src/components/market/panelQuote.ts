import { useEffect, useState } from "react";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { ApprovalView } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall } from "../../market.js";

type Draft =
  | { method: "wallet.quoteHire"; params: MethodParams<"wallet.quoteHire"> }
  | { method: "wallet.quotePost"; params: MethodParams<"wallet.quotePost"> };

/** Keep the quote tied to the current inputs, even when an earlier read finishes last. */
export function usePanelQuote(draft: Draft | null) {
  const input = draft === null ? null : JSON.stringify(draft);
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<{ input: string; generation: number; quote?: ApprovalView; error?: string } | null>(null);
  useEffect(() => {
    if (!input) return;
    let live = true;
    const timer = setTimeout(async () => {
      const draft: Draft = JSON.parse(input);
      try {
        const idempotencyKey = crypto.randomUUID();
        const { approval } = draft.method === "wallet.quoteHire"
          ? await marketCall("wallet.quoteHire", { ...draft.params, idempotencyKey })
          : await marketCall("wallet.quotePost", { ...draft.params, idempotencyKey });
        if (draft.method === "wallet.quotePost" && draft.params.contestEntries !== undefined &&
            (approval?.terms?.contest?.maxEntries !== draft.params.contestEntries || !approval.contestCosts)) {
          throw new Error("Restart Market with the contest wallet to post this contest.");
        }
        if (!approval?.terms) throw new Error("Get a new quote to continue.");
        if (live) setResult({ input, generation, quote: approval });
      } catch (error) {
        if (live) setResult({ input, generation, error: error instanceof Error ? error.message : "The quote could not be read." });
      }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [input, generation]);
  const current = result?.input === input && result.generation === generation ? result : null;
  // `ready`: the inputs can be quoted, so a quote can be read again at any time (rt12-a 4).
  return { quote: current?.quote, error: current?.error, ready: input !== null, refresh: () => setGeneration(value => value + 1) };
}
