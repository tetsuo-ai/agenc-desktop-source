import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ApprovalView, JobView, Money } from "../src/vendor/agenc-wallet/types.js";
import { MarketJobs } from "../src/renderer/src/components/market/MarketJobs.js";
import { ChatApprovalCard } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { JobQuoteDetails } from "../src/renderer/src/components/market/parts.js";
import { ReviewWindowField } from "../src/renderer/src/components/market/JobTerms.js";
import { shortApprovalCard } from "../src/renderer/src/components/market/chatCardWords.js";

/** w11 (a tester's real test of rel/0.1.17): rows and cards that read the same way everywhere. */

const usd = (cents: number): Money => ({ lamports: String(cents * 100000), usdCents: cents, quotedUsd: (cents / 100).toFixed(2) });
function text(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();
}

describe("the seller's Working on row (w11 2)", () => {
  const job = (rating: number | null) => ({ id: "j1", kind: "hire", role: "working", status: "paid", statusText: "Done. Your agent earned $0.19.",
    title: "Sea haiku", agentId: "a1", price: usd(19), rating, canRate: false, canRefund: false, canDispute: false, canApprove: false,
    canAskChanges: false, acceptance: [], request: null, result: null, updatedAt: 1, createdAt: 1, error: null, turnDown: null }) as unknown as JobView;
  const row = (rating: number | null): string => {
    const html = renderToStaticMarkup(createElement(MarketJobs, { selectedTask: null, data: { overview: { capabilities: [], agents: [{ id: "a1", name: "Agent", earn: { retired: false } }] },
      approvals: [], buying: [], working: [job(rating)], activity: [] } as never, role: "working", onRole: () => {}, focusJobId: null,
      onFocused: () => {}, onFindSomeone: () => {}, refresh: () => {} }));
    const button = /<button[^>]*class="market-job-row"[\s\S]*?<\/button>/.exec(html);
    expect(button).not.toBeNull();
    return text(button![0]);
  };
  it("shows the stars the buyer gave on the row itself", () => {
    expect(row(5)).toContain("5 stars from the buyer");
  });
  it("says 1 star, not 1 stars", () => {
    expect(row(1)).toContain("1 star from the buyer");
    expect(row(1)).not.toContain("1 stars");
  });
  it("says nothing about stars before the buyer gives any", () => {
    expect(row(null)).not.toMatch(/stars? from the buyer/);
  });
});

// A tester's post: reward $0.10, Moves $1.55, rent kept with the first time's marketplace record $0.14 in it.
function post(hire = false): ApprovalView {
  const d = (dollars: number) => ({ lamports: String(Math.round(dollars * 1e7)), usdCents: Math.round(dollars * 100), quotedUsd: String(dollars) });
  return {
    id: "ap_1", jobId: "j1", agentId: "a1", agentName: "My assistant", kind: hire ? "hire" : "request", request: "A sea haiku.",
    service: hire ? { name: "Haiku Writer", deliverySecs: 3600 } : null,
    price: d(0.1), deposits: d(1.45), fees: d(0.3), networkFees: d(0.004), retainedRent: d(0.29), cancellationRent: d(0.0),
    refundableDeposit: d(1.156), firstRecordRent: d(0.14), marketFee: { bps: 500, amount: d(0.005) },
    total: d(1.55), fromMain: d(1.55), createdAt: 1, expiresAt: Date.now() + 60_000, terms: { reviewWindowSecs: 86_400 },
  } as unknown as ApprovalView;
}
const chatCard = (view: ApprovalView): string => renderToStaticMarkup(createElement(ChatApprovalCard, { approval: view, waiting: true,
  onDecide: async () => {}, onOpenMarket: () => {} }));
/** The class of the cost row whose label is `label`, in the first list of costs. */
function rowClass(html: string, label: string): string | null {
  const row = new RegExp(`<div( class="([^"]*)")?><dt>${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</dt>`).exec(html);
  return row === null ? null : row[2] ?? "";
}

describe("the chat post card sets the first time's record in under the rent (w11 3)", () => {
  it("marks the first-time line as a part of the rent line, as Market's card does", () => {
    const market = renderToStaticMarkup(createElement(JobQuoteDetails, { approval: post() }));
    expect(rowClass(market, "First time only: your marketplace record")).toBe("part");
    const chat = chatCard(post());
    expect(chat).toContain("chat-market-lines");
    const rent = chat.indexOf("<dt>Rent kept by the marketplace</dt>");
    const first = chat.indexOf("<dt>First time only: your marketplace record</dt>");
    expect(rent).toBeGreaterThan(0);
    expect(first).toBeGreaterThan(rent);
    expect(rowClass(chat, "First time only: your marketplace record")).toBe("part");
    expect(rowClass(chat, "Rent kept by the marketplace")).toBe("");
    expect(rowClass(chat, "Deposit, returned when the job ends")).toBe("");
  });
});

describe("the Post form's time to review says 1 day, not 1 days (w11 4)", () => {
  const field = (seconds: string): { value: string; units: string[] } => {
    const html = renderToStaticMarkup(createElement(ReviewWindowField, { label: "Time to review a delivery", seconds, busy: false, onSeconds: () => {} }));
    return { value: /<input[^>]*value="([^"]*)"/.exec(html)?.[1] ?? "", units: [...html.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]!) };
  };
  it("reads 1 day and 1 hour in the singular", () => {
    expect(field("86400")).toEqual({ value: "1", units: ["hour", "day"] });
    expect(field("3600")).toEqual({ value: "1", units: ["hour", "day"] });
  });
  it("keeps the plural for any other number", () => {
    expect(field("172800")).toEqual({ value: "2", units: ["hours", "days"] });
    expect(field("5400")).toEqual({ value: "1.5", units: ["hours", "days"] });
  });
});

describe("a request's card names the marketplace share of the reward (w11 5)", () => {
  const labels = (view: ApprovalView): string[] => {
    const card = shortApprovalCard(view);
    return [...card.lines.map((entry) => entry.label), ...card.details.map((row) => row.label)];
  };
  /** The same quote from a wallet that does not split the fees. */
  const unsplit = (view: ApprovalView): ApprovalView => ({ ...view, networkFees: undefined, retainedRent: undefined }) as unknown as ApprovalView;
  const market = (view: ApprovalView): string => text(renderToStaticMarkup(createElement(JobQuoteDetails, { approval: view })));
  it("says of the reward on a request, on the chat card and Market's card", () => {
    for (const view of [post(), unsplit(post())]) {
      expect(labels(view).filter((label) => label.includes("% "))).not.toHaveLength(0);
      expect(labels(view).join(" | ")).not.toMatch(/of the price/i);
    }
    expect(labels(post())).toContain("Of the reward, up to 5% to the marketplace");
    expect(labels(unsplit(post()))).toContain("Of the reward, up to 5% to the marketplace");
    expect(labels(post())).toContain("Marketplace share, up to 5% of the reward");
    expect(market(post())).toContain("Marketplace share, up to 5% of the reward");
  });
  it("keeps of the price on a hire", () => {
    expect(labels(post(true))).toContain("Of the price, up to 5% to the marketplace");
    expect(labels(unsplit(post(true)))).toContain("Of the price, up to 5% to the marketplace");
    expect(labels(post(true))).toContain("Marketplace share, up to 5% of the price");
    expect(market(post(true))).toContain("Marketplace share, up to 5% of the price");
  });
});

// rt11-a bug 1, rt11-b: a worker's registration, claim and delivery read "Other change".
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";
import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
describe("every history row named", () => {
  const row = (over: Partial<HistoryRow>): HistoryRow => ({ signature: "sig1", account: "Agent", delta: "-9000000", payerFee: "5000", at: 1,
    externalSender: null, failed: false, kind: "other", ...over });
  const amount = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 1e5 } as Money);
  it("names an agent's registration, a job claim, its delivery and a release", () => {
    const rows = [row({ kind: "registration", signature: "s1" }), row({ kind: "job claim", signature: "s2" }),
      row({ kind: "job delivery", signature: "s3", delta: "2200000" }), row({ kind: "job release", signature: "s4" }),
      row({ kind: "transfer", signature: "s5", account: "Main", delta: "-33800000" }), row({ kind: "transfer", signature: "s5", delta: "33750000", payerFee: "0", externalSender: "Main" })];
    const text = renderToStaticMarkup(createElement(MoneyHistory, { rows, gaps: [], amount, onReceipt: () => {} })).replace(/<details[\s\S]*?<\/details>/g, "").replace(/<[^>]+>/g, "");
    expect(text).toContain("Agent registration · Money out $0.90");
    expect(text).toContain("Job claim · Money out $0.90");
    expect(text).toContain("Job delivery · Money in $0.22");
    expect(text).toContain("Job given back · Money out");
    expect(text).toContain("Transfer between your balances · Moved $3.38");
    expect(text).not.toContain("Other change");
  });
});
