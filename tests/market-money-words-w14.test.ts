// rt14-a bug 3: a dispute's bond and its deposit ($1.22) read "Other change" in wallet history.
// The wallet now names that row "dispute"; history says it in words a person knows.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";

const amount = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 100000 });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("a dispute's row in wallet history (w14)", () => {
  it("names the bond and its deposit, not Other change", () => {
    const row = { signature: "S".repeat(88), account: "A1", delta: "-12200000", payerFee: "5000", failed: false, at: 1,
      externalSender: null, kind: "dispute" } as HistoryRow;
    const shown = text(renderToStaticMarkup(createElement(MoneyHistory, { rows: [row], gaps: [], amount, onReceipt: () => {} })));
    expect(shown).toContain("Dispute bond and deposit · Money out $1.22");
    expect(shown).not.toContain("Other change");
  });
});
