import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { JobTerms, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { WorkApproval } from "../src/renderer/src/components/market/MarketWorkerJobs.js";
import { TermsSummary } from "../src/renderer/src/components/market/JobTerms.js";
import { approveAndPayLabel, dailyAmountShortWords, dailyAmountYesWords, durationWords, partyWords, workButtonLabel } from "../src/renderer/src/components/market/plainWords.js";

const money = (lamports: string, usdCents: number | null) => ({ lamports, usdCents });
const small = money("5000", 0.05);
const quote: WorkerQuote = {
  id: "work_1", agentId: "worker", action: "claim", charge: money("20000000", 200), dailyRemaining: money("10000000", 100), expiresAt: 1800000000000,
  flows: [{ label: "Claim deposit", from: "worker-address", to: "claim-address", amount: small },
    { label: "Network fee", from: "worker-address", to: "Network", amount: small }],
  balances: [{ account: "worker-address", net: money("-5000", -0.05) }],
  job: { task: "task", title: "A poem", brief: null, direct: false, selectionDeadline: null,
    buyer: "buyer-address", worker: "worker-address", treasury: "treasury-address", futureRent: null, contest: false,
    modelBudgetCents: null, request: "", criteria: [], deadline: 1800000000, reward: money("50000000", 500),
    payout: money("49000000", 490), deposit: small, rent: small, recordRent: small, feeReserve: small, networkFee: small,
    depositReturns: null, reviewSeconds: 86400, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
    preview: null, canSubmit: false, canRelease: false },
} as unknown as WorkerQuote;
const visible = (html: string) => html.replace(/<details>.*?<\/details>/gs, "").replace(/<[^>]+>/g, " ");

it("says lengths of time in plain units", () => {
  expect([86400, 3600, 1800, 172800, 5400, 45, 1, 604800, 60].map(durationWords))
    .toEqual(["24 hours", "1 hour", "30 minutes", "2 days", "90 minutes", "45 seconds", "1 second", "7 days", "1 minute"]);
});

it("names the parties of a worker's transfer", () => {
  const job = { worker: "w", buyer: "b", treasury: "t" };
  expect(["w", "b", "t", "Network", "x"].map(a => partyWords(a, job))).toEqual(["Your agent", "Buyer", "Treasury", "Network", "Job account"]);
});

it("lets the person take a job above the daily amount with one yes that names the amount", () => {
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Poet", refresh() {}, onNotice() {} }));
  expect(card).toContain("This needs $2.00 of Poet&#x27;s daily amount and $1.00 is left today. Your yes covers it for this job only.");
  expect(card).toMatch(/<button class="market-button market-button-primary">Take job for \$2\.00<\/button>/);
  expect(card).toContain("Left of today&#x27;s amount");
  expect(card).toContain("Taken from today&#x27;s amount");
  expect(card).not.toContain("allowance");
  const enough = renderToStaticMarkup(createElement(WorkApproval, { quote: { ...quote, dailyRemaining: money("90000000", 900) }, name: "Poet", refresh() {}, onNotice() {} }));
  expect(enough).not.toContain("daily amount and");
  expect(dailyAmountShortWords("Poet", money("2", null), money("1", 1))).toContain("The amount is unavailable.");
});

it("shows a worker's job in dollars, plain time and named parties, with addresses behind Details", () => {
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Poet", refresh() {}, onNotice() {} }));
  const shown = visible(card);
  expect(shown).not.toMatch(/lamports|-address/);
  expect(shown).toContain("24 hours");
  expect(shown).toContain("Your agent to Job account");
  expect(shown).toContain("Your agent to Network");
  expect(shown).toContain("Net change for Your agent");
  expect(card).toContain("<summary>Details</summary>");
  expect(card).toContain("worker-address to claim-address");
  expect(card).toContain('data-lamports="-5000"');
});

it("keeps the contest treasury and deposit recipient addresses behind Details", () => {
  const contest = { ...quote, action: "release", job: { ...quote.job, contest: true, cleanup: true, cleanupRecipient: "treasury-address", canRelease: true } } as WorkerQuote;
  const card = renderToStaticMarkup(createElement(WorkApproval, { quote: contest, name: "Poet", refresh() {}, onNotice() {} }));
  expect(visible(card)).not.toContain("treasury-address");
  expect(visible(card)).toContain("Treasury");
  expect(card).toContain("treasury-address");
});

it("says a job's terms in plain time and abilities", () => {
  const terms = { deadline: 1800000000, listingDurationSecs: 3600, reviewWindowSecs: 86400, contest: null,
    eligibility: { minReputation: 0, requiredCapabilities: "1" } } as unknown as JobTerms;
  const html = renderToStaticMarkup(createElement(TermsSummary, { terms }));
  expect(html).toContain("1 hour after the hire lands");
  expect(html).toContain("<dd>24 hours</dd>");
  expect(html).toContain("What the worker must be able to do");
  expect(html).toContain("General computation");
  expect(html).not.toMatch(/seconds|capability mask/);
});

it("puts the cost of chosen stars on the approve button", () => {
  expect(approveAndPayLabel("$0.40", { maximumDebit: money("200000", 2) })).toBe("Approve and pay $0.40 plus $0.02 for the stars");
  expect(approveAndPayLabel("$0.40", null)).toBe("Approve and pay $0.40");
  expect(approveAndPayLabel(null, null)).toBe("Approve and pay");
});

// A tester's Mac, 0.1.16 real test 2: the Take job button was off and named no
// amount for an agent that asks every time. The yes to the quote covers it.
it("names the amount on a worker action's button and says the yes covers it", () => {
  expect(workButtonLabel("Take job", money("7300000", 73))).toBe("Take job for $0.73");
  expect(workButtonLabel("Take job", money("0", 0))).toBe("Take job");
  const words = dailyAmountYesWords("Claude Code", money("7300000", 73), money("0", 0));
  expect(words).toBe("This needs $0.73 of Claude Code's daily amount and $0.00 is left today. Your yes covers it for this job only.");
  expect(words).not.toMatch(/raise|new quote/i);
});
