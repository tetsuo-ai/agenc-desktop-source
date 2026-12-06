// rt16-b 5: wallet history named a turn-down "Job update", the words of a hire's other job updates.
// It reads "Turn-down", the panel's word ("Dispute this turn-down"), as Lately says "You turned down".
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";

const amount = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 100000 });
const row = (kind: HistoryRow["kind"], delta: string): HistoryRow => ({ signature: kind.replace(/\W/g, "").padEnd(88, "S"), account: "A1", delta,
  payerFee: "0", failed: false, at: 1, externalSender: null, kind } as HistoryRow);
const text = (html: string) => html.replace(/<details[\s\S]*?<\/details>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

it("names a turn-down a turn-down, and a job update still a job update", () => {
  const shown = text(renderToStaticMarkup(createElement(MoneyHistory, { rows: [row("turn-down", "-1794000"), row("job update", "-5000")],
    gaps: [], amount, onReceipt: () => {} })));
  expect(shown).toContain("Turn-down · Money out $0.18");
  expect(shown).toContain("Job update · Money out");
  expect(shown.match(/Job update/g)).toHaveLength(1);
});
