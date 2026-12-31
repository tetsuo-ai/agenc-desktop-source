/** Less than an hour to look at a delivery stands on the card itself, not only behind Details. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApprovalView } from "../../../../vendor/agenc-wallet/types.js";
import { ChatApprovalCard } from "./ChatMarketCard.js";
import { ApprovalCard } from "./parts.js";

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const approval = (terms: object): ApprovalView => ({ id: "ok_1", jobId: "job_1", agentId: "agent_1", agentName: "Ada", kind: "hire", service: { name: "Sea haiku" },
  request: "One haiku about a lighthouse.", acceptance: [], price: money("2000000", 20), deposits: money("14000000", 140), fees: money("2600000", 26), fromMain: money("0", 0),
  total: money("16000000", 160), createdAt: 1, expiresAt: Date.now() + 60_000, terms: { deadline: 1_900_000_000, eligibility: null, listingDurationSecs: 3_600, ...terms } } as unknown as ApprovalView);
const cards = (terms: object, more: Partial<ApprovalView> = {}) => [
  createElement(ApprovalCard, { approval: { ...approval(terms), ...more }, onDecide: async () => {} }),
  createElement(ChatApprovalCard, { approval: { ...approval(terms), ...more }, waiting: true, onDecide: async () => {}, onOpenMarket: () => {} }),
].map(card => renderToStaticMarkup(card));

beforeEach(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }));
afterEach(() => vi.unstubAllGlobals());

it.each([[1, "less than a minute"], [600, "10 minutes"], [3_599, "3599 seconds"]])("says it on both cards for %s seconds", (reviewWindowSecs, words) => {
  for (const html of cards({ reviewWindowSecs })) {
    const open = html.replace(/<details.*?<\/details>/gs, "");
    expect(open).toContain(`<p class="market-warn">You have ${words} to look at the delivery. After that the provider is paid automatically.</p>`);
    expect(open.match(/paid automatically/g)).toHaveLength(1);
  }
});

it("keeps the cards as they were from an hour on, and for a contest", () => {
  for (const terms of [{ reviewWindowSecs: 3_600 }, { reviewWindowSecs: 86_400 }]) {
    const [market, chat] = cards(terms) as [string, string];
    for (const html of [market, chat]) expect(html).not.toContain("to look at the delivery");
    expect(market).toContain(`If you do nothing for ${terms.reviewWindowSecs === 3_600 ? "1 hour" : "24 hours"}, the provider can be paid.`);
    expect(chat).toContain("Paid automatically if left unreviewed for");
  }
  const contest = { maxEntries: 2, entryDepositLamports: "1", releaseAt: 1_900_100_000 };
  for (const html of cards({ reviewWindowSecs: 60, contest })) expect(html).not.toContain("to look at the delivery");
});

it("says why a hire inside the agent's limit asks, only when the wallet names that reason", () => {
  const words = "Ada&#x27;s limit covers this hire. It asks because it named no price.";
  for (const html of cards({ reviewWindowSecs: 86_400 }, { unpriced: true })) expect(html.replace(/<details.*?<\/details>/gs, "")).toContain(words);
  for (const html of cards({ reviewWindowSecs: 86_400 })) expect(html).not.toContain("named no price");
});
