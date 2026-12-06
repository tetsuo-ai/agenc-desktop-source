import { useEffect, useState } from "react";
import type { MethodParams } from "../../../../vendor/agenc-wallet/protocol.js";
import type { EarnFundingQuote } from "../../../../vendor/agenc-wallet/types.js";
import { marketCall } from "../../market.js";

/** Show the wallet's costs for the edit still in the seller's fields. */
export function useOfferEditQuote(params: MethodParams<"earn.quote"> | null) {
  const key = params === null ? null : JSON.stringify(params);
  const [result, setResult] = useState<{ key: string; quote?: EarnFundingQuote; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    let expiry: ReturnType<typeof setTimeout>;
    const read = setTimeout(async () => {
      try {
        const quote = await marketCall("earn.quote", JSON.parse(key));
        if (!live) return;
        setResult({ key, quote });
        expiry = setTimeout(() => {
          setResult(null);
          setAttempt(value => value + 1);
        }, Math.max(1, quote.expiresAt - Date.now()));
      } catch (error) {
        if (live) setResult({ key, error: error instanceof Error ? error.message : "The cost could not be read." });
      }
    }, 200);
    return () => { live = false; clearTimeout(read); clearTimeout(expiry); };
  }, [key, attempt]);
  const current = result?.key === key ? result : null;
  return { quote: current?.quote, error: current?.error, retry: () => setAttempt(value => value + 1) };
}
