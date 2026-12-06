import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TransferQuote as Terms } from "../src/vendor/agenc-wallet/money-operations";
import { TransferQuote } from "../src/renderer/src/components/market/TransferQuote";

describe("pending transfer actions", () => {
  const amount = { lamports: "1000000000", usdCents: null };
  const quote: Terms = { kind: "fund", network: "sandbox", id: "original", payer: "payer", recipient: "recipient",
    credit: amount, maximumDebit: amount, retained: amount, fee: amount, expiresAt: 1 };
  it.each([true, false])("offers status and gates retry on the saved wire lifetime (%s)", canRetry => {
    const outcome = { id: quote.id, signature: "saved", state: "pending" as const, canRetry };
    const html = renderToStaticMarkup(createElement(TransferQuote, { quote, outcome, onConfirm() {} }));
    expect(html).toContain("Check status");
    expect(html.includes("Retry signed transfer")).toBe(canRetry);
    expect(html).not.toContain("Confirm transfer");
  });
});
