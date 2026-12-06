import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { marketWaitingCount } from "../src/renderer/src/market.js";
import { MarketApprovalToast } from "../src/renderer/src/components/market/MarketApprovalToast.js";
import { MarketWorkerJobs, WorkApproval } from "../src/renderer/src/components/market/MarketWorkerJobs.js";
import { workForChat, workQuoteForChat } from "../src/main/market/marketWork.js";

const money = (lamports: string, usdCents: number) => ({ lamports, usdCents });
const small = money("5000", 0.05);
const quote: WorkerQuote = {
  id: "work_1", agentId: "worker", action: "claim", charge: small, dailyRemaining: money("50000000", 500), expiresAt: 1800000000000,
  flows: [{ label: "Network fee", from: "worker-address", to: "Network", amount: small }],
  balances: [{ account: "worker-address", net: money("-5000", -0.05) }],
  job: { task: "task", title: "A contest", brief: "Complete verified payload", direct: false, selectionDeadline: 1800172800,
    buyer: "buyer-address", worker: "worker-address", treasury: "treasury-address", futureRent: small, contest: true,
    modelBudgetCents: 50, request: "Full description", criteria: ["Final criterion"], deadline: 1800000000, reward: money("50000000", 500),
    payout: money("49000000", 490), deposit: small, rent: small, recordRent: small, feeReserve: small, networkFee: small,
    depositReturns: null, reviewSeconds: 3600, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
    preview: null, canSubmit: false, canRelease: false },
};
it("shows a chosen quote in the sidebar and app-wide card and directs the owner to its terms", () => {
  expect(marketWaitingCount({ approvals: [], offerAsks: [], workAsks: [quote], deliveries: 2 })).toBe(3);
  const toast = renderToStaticMarkup(createElement(MarketApprovalToast, { approvals: [], workAsks: [quote], onDecide: async () => {}, onOpenMarket() {} }));
  expect(toast).toContain("A contest");
  expect(toast).toContain("Review all terms in Market");
});
it("shows the same contest recipients, deadline, contingent payout, cost threshold and full brief in both surfaces", () => {
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Agent", refresh() {}, onNotice() {} }));
  for (const words of ["treasury-address", "Winner selection ends", "Prize after fees if selected", "last call can cost more",
    "worker-address to Network", "Your agent to Network", 'data-lamports="-5000"', "Full description", "Final criterion", "Complete verified payload"]) expect(card).toContain(words);
  const chat = workForChat(quote.job);
  // The parties are named, never given as raw addresses (rt11-b).
  expect(JSON.stringify(chat)).not.toMatch(/treasury-address|worker-address|buyer-address/);
  expect(chat).toMatchObject({ verified_brief: "Complete verified payload", acceptance: ["Final criterion"],
    selection_deadline: new Date(1800172800000).toISOString() });
  // Agents get dollars only (real test 6 B 3).
  expect(JSON.stringify(chat)).not.toMatch(/lamports/);
  expect(chat.settlement).toMatch(/no-show pays the treasury/);
  expect(chat.model_cost_terms).toMatch(/can cost more/);
  expect(chat).not.toHaveProperty("release_deposit_goes_to");
  expect(card).not.toContain("Deposit return window ends");
});
it("explains when the connected service lacks the picker", () => {
  expect(renderToStaticMarkup(createElement(MarketWorkerJobs, { agents: [], supported: false, refresh() {} }))).toContain("updated wallet");
});

it("labels both sets of transfers on the release card and in chat", () => {
  const end = 1800000000;
  const notice = `If the release lands at or before ${new Date(end * 1000).toISOString()}, the worker (worker-address) gets the deposit. If it lands later, the buyer (buyer-address) gets it.`;
  const deposit = money("5000000", 50);
  const flow = { label: "Claim deposit returned or paid", from: "claim-address", to: "worker-address", amount: deposit };
  const release: WorkerQuote = { ...quote, action: "release", flows: [flow], balances: [{ account: flow.to, net: money("7298760", 72.99) }],
    job: { ...quote.job, contest: false, deposit, releaseBy: end, canRelease: true, releaseWindow: {
      phase: "early", pauseAt: end - 600, resumeAt: end + 1, lateRecipient: "buyer-address", notice,
    } }, afterWindow: { flows: [{ ...flow, to: "buyer-address" }], balances: [
      { account: "buyer-address", net: deposit }, { account: flow.to, net: money("2298760", 22.99) },
    ] } };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: release, name: "Worker", refresh() {}, onNotice() {} }));
  // Market says the window in local words and the parties as who they are (real test 3); the chat keeps the wallet's exact notice.
  expect(card).not.toContain("at or before");
  expect(card).not.toContain(new Date(end * 1000).toISOString());
  for (const words of ["If you give it back by ", "pays the deposit to the buyer", "Buyer: buyer-address", "If the release lands within the return window", "If the release lands after the return window",
    "claim-address to buyer-address", "claim-address to worker-address", "Job account to Buyer", "Job account to Your agent",
    'data-lamports="2298760"', 'data-lamports="7298760"']) expect(card).toContain(words);
  const chat = workQuoteForChat(release);
  expect(chat.job).not.toHaveProperty("release_deposit_goes_to");
  expect(chat).toMatchObject({ job: { release_terms: `If the release lands at or before ${new Date(end * 1000).toISOString()}, the worker gets the deposit. If it lands later, the buyer gets it.` },
    landing_within_return_window: { transfers: [expect.objectContaining({ from: "a job account", to: "your agent" })] },
    landing_after_return_window: { transfers: [expect.objectContaining({ to: "the buyer" })] },
  });
  expect(JSON.stringify(chat)).not.toMatch(/-address/);
});

it("names the expired claim, deposit recipient and rent recipient in Market and chat", () => {
  const cleanup: WorkerQuote = { ...quote, action: "release", job: { ...quote.job,
    cleanup: true, cleanupRecipient: quote.job.treasury, canRelease: true } };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: cleanup, name: "Worker", refresh() {}, onNotice() {} }));
  for (const words of ["Close expired claim", "Treasury<details><summary>Details</summary>treasury-address</details>", "returns the claim rent to the worker"]) expect(card).toContain(words);
  expect(workForChat(cleanup.job)).toMatchObject({ claim_expired: true, cleanup_action: "release",
    cleanup_rent_goes_to: "your agent", cleanup_deposit_goes_to: "the marketplace treasury" });
});

it("names the network fee and the claim rent once on the Market work card (rt14-a, rt14-c bug 3)", () => {
  const claim: WorkerQuote = { ...quote, flows: [...quote.flows, { label: "Claim rent", from: "worker-address", to: "claim-address", amount: small }] };
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: claim, name: "Agent", refresh() {}, onNotice() {} }));
  expect(card.match(/network fee(?!s)/gi)).toHaveLength(1);
  expect(card.match(/Claim rent/g)).toHaveLength(1);
});
