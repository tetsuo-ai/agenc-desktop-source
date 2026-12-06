/**
 * A tester's Mac real tests 8 to 10 of 0.1.16 (w10-money-words-3): a chat card answered in Market says
 * what happened, plain fields, one row per transfer, a confirmed transfer says so with its amount,
 * a warning before taking all of a selling agent's money back, and no address in a hire row's name.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ApprovalView, EarnFundingQuote } from "../src/vendor/agenc-wallet/types.js";
import type { HistoryRow, TransferQuote as Quote } from "../src/vendor/agenc-wallet/money-operations.js";
import { ChatApprovalCard } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { marketAnswerWords, noteMarketAnswer } from "../src/renderer/src/components/market/chatCardRecords.js";
import { JobRating } from "../src/renderer/src/components/market/JobRating.js";
import { ReviewWindowField, toSeconds } from "../src/renderer/src/components/market/JobTerms.js";
import { joinTransfers, MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";
import { TransferQuote } from "../src/renderer/src/components/market/TransferQuote.js";
import { confirmedNoteText, shownNeedsNotes, type NeedsMoneyNote } from "../src/renderer/src/components/market/ServiceNeedsMoney.js";
import { offerOnOffer, runningNeeds, takeBackWarningText } from "../src/renderer/src/components/market/TakeBackWarning.js";

const usd = (dollars: number) => ({ lamports: String(Math.round(dollars * 1e7)), usdCents: dollars * 100, quotedUsd: String(dollars) });
/** Visible text, with what sits behind a closed Details left out. */
const openText = (html: string) => html.replace(/<details[\s\S]*?<\/details>/g, " ").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

const approval = { id: "ap_9", jobId: "j9", agentId: "a1", agentName: "My assistant", kind: "hire", request: "One haiku.",
  service: { name: "Haiku Writer", deliverySecs: 3600 }, price: usd(0.2), deposits: usd(1.66), fees: usd(0.26),
  networkFees: usd(0.003), retainedRent: usd(0.257), refundableDeposit: usd(1.4), total: usd(1.86), fromMain: usd(1.86),
  createdAt: 1, expiresAt: Date.now() + 60_000 } as unknown as ApprovalView;

describe("a chat card answered in Market", () => {
  it("says it was approved there, with what moved", () => {
    noteMarketAnswer("ap_9", true);
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { approval, waiting: false, onDecide: async () => {}, onOpenMarket: () => {} }));
    expect(html).toContain("Haiku Writer: Approved in Market. $1.86 moved.");
    expect(html).not.toContain("no longer waiting");
  });
  it("says it was declined there, and that nothing was paid", () => {
    noteMarketAnswer("ap_10", false);
    const html = renderToStaticMarkup(createElement(ChatApprovalCard, { approval: { ...approval, id: "ap_10" }, waiting: false, onDecide: async () => {}, onOpenMarket: () => {} }));
    expect(html).toContain("Haiku Writer: Declined in Market. Nothing was paid.");
    expect(marketAnswerWords(true, null)).toBe("Approved in Market.");
  });
});

describe("plain fields", () => {
  it("says a reputation change in words, the numbers behind Details", () => {
    const html = renderToStaticMarkup(createElement(JobRating, { reputation: { before: 3000, after: 3002 } }));
    expect(openText(html)).not.toMatch(/3000|3002|Protocol reputation/);
    expect(openText(html)).toContain("This job raised the provider's reputation on the marketplace.");
    expect(html).toContain("Protocol reputation 3000 to 3002 at settlement.");
  });
  it("keeps the post form's reputation and abilities in an advanced fold", () => {
    const source = readFileSync("src/renderer/src/components/market/MarketHire.tsx", "utf8");
    expect(source).not.toContain("Minimum worker reputation (0 to 10000)");
    expect(source).not.toContain("Required abilities (advanced)");
    const at = source.indexOf("Lowest reputation a worker needs");
    const before = source.slice(0, at);
    expect(at).toBeGreaterThan(0);
    expect(before.lastIndexOf("<details")).toBeGreaterThan(before.lastIndexOf("</details>"));
  });
  it("asks the review window in hours or days and still sends seconds", () => {
    const html = renderToStaticMarkup(createElement(ReviewWindowField, { label: "Time to review a delivery", seconds: "86400", busy: false, onSeconds: () => {} }));
    expect(html).not.toContain("in seconds");
    expect(html).toContain('value="1"');
    expect(html).toContain(">day<"); // 1 day, not 1 days (w11 4)
    expect(toSeconds("1", "86400")).toBe("86400");
    expect(toSeconds("36", "3600")).toBe("129600");
    expect(toSeconds("1.5", "3600")).toBe("5400");
  });
});

describe("history and money moves", () => {
  const row = (over: Partial<HistoryRow>): HistoryRow => ({ signature: "sig1", account: "Main", delta: "-12000000", payerFee: "5000", at: 1,
    externalSender: null, failed: false, kind: "transfer", ...over });
  const amount = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 1e5 });
  it("shows a transfer between the person's balances as one row", () => {
    const rows = [row({}), row({ account: "Agent", delta: "12000000", payerFee: "0", externalSender: "Main" }), row({ signature: "sig2", kind: "service setup", account: "Agent" })];
    expect(joinTransfers(rows)).toHaveLength(2);
    const html = renderToStaticMarkup(createElement(MoneyHistory, { rows, gaps: [], amount, onReceipt: () => {} }));
    const text = openText(html);
    expect(text).toContain("Transfer between your balances · Moved $1.20");
    expect(text).not.toContain("Money in $1.20");
    expect(text).toContain("Service setup · Money out");
    expect(text).not.toContain("Other change");
  });
  const quote = { id: "q1", kind: "fund", payer: "Main", recipient: "Agent", credit: usd(1.2), fee: usd(0.0005), maximumDebit: usd(1.2005),
    retained: usd(40), expiresAt: Date.now() + 60_000 } as unknown as Quote;
  it("makes Confirm transfer a button and says a confirmed transfer with its amount", () => {
    expect(renderToStaticMarkup(createElement(TransferQuote, { quote, onConfirm: () => {}, agentName: "My assistant" }))).toMatch(/<button[^>]*class="market-button market-button-primary"[^>]*>Confirm transfer/);
    const done = renderToStaticMarkup(createElement(TransferQuote, { quote, agentName: "My assistant", outcome: { id: "q1", signature: "s", state: "confirmed" } }));
    expect(openText(done)).toContain("Transfer confirmed. $1.20 to My assistant.");
  });
  it("keeps the Add note after its transfer, saying it went", () => {
    const note: NeedsMoneyNote = { agentId: "a1", agentName: "My assistant", text: "Sea haiku cannot take jobs.", lamports: "12000000", dollars: "$1.20", cents: 120 };
    expect(shownNeedsNotes([], [note])).toEqual([note]);
    expect(shownNeedsNotes([note], [])).toEqual([note]);
    expect(confirmedNoteText(note)).toBe("$1.20 went to My assistant. Its service starts the job by itself.");
  });
});

describe("taking all of a selling agent's money back", () => {
  it("warns that its service stops taking jobs, with what it needs", () => {
    const agent = { earn: { enabled: true, offers: [{ id: "o1", name: "Sea haiku", status: "live" }] } } as never;
    expect(offerOnOffer(agent)?.name).toBe("Sea haiku");
    expect(offerOnOffer({ earn: { enabled: false, offers: [{ id: "o1", name: "Sea haiku", status: "live" }] } } as never)).toBeNull();
    const funding = { sellerFunding: { claimDeposits: usd(0.5), refundableClaimRent: usd(0.51), feeReserve: usd(0.1) }, networkReserve: usd(0.09) } as unknown as EarnFundingQuote;
    expect(takeBackWarningText("Sea haiku", runningNeeds(funding)))
      .toBe("Sea haiku is on offer. With all of its money taken back it stops taking jobs until money comes back: it needs $1.20 to take them.");
    const source = readFileSync("src/renderer/src/components/market/MarketHome.tsx", "utf8");
    expect(source).toMatch(/<summary>Take it all back<\/summary><TakeBackWarning agent=\{agent\}\/>/);
  });
});

describe("hire rows", () => {
  it("name the icon button without the service's full address", () => {
    const source = readFileSync("src/renderer/src/components/market/ServiceBrowser.tsx", "utf8");
    expect(source).not.toContain("aria-label={`Open service ID ${service.listing}`}");
  });
});
