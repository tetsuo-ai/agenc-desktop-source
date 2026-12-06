/**
 * The figures a Market card shows, said in the tool answer that raised it:
 * rt7 (Claude Code: "I didn't get those amounts back" after market_work
 * setup), rt10 (the AgenC agent: "plus ~$0.13 network fee" where $1.86 moved
 * and network fees were under $0.01) and rt8-b (Claude Code: fees "about
 * $0.13" against the card's $0.27).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import type { WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import type { ApprovalView, EarnFundingQuote, JobView, Money } from "../src/vendor/agenc-wallet/types.js";
import { MarketCallBook } from "../src/main/market/marketCalls.js";
import { registerMarketTools, type MarketToolHost } from "../src/main/market/marketTools.js";
import { WorkAnswers, workAnswers } from "../src/main/market/workAnswers.js";
import { approvalFigures, setupFigures } from "../src/main/market/answerFigures.js";
import { sellerLines } from "../src/renderer/src/components/market/chatCardWords.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

const usd = (cents: number): Money => ({ lamports: String(Math.round(cents * 100_000)), usdCents: Math.round(cents), quotedUsd: (cents / 100).toFixed(6) });
const none = usd(0);

/** rt10's hire of Haiku Writer: $1.86 moved, $1.40 came back, $0.18 set aside for a cancellation only if needed. */
const HIRE: ApprovalView = {
  id: "ap_1", jobId: "job_1", agentId: "agent_1", agentName: "My assistant", kind: "hire",
  service: { id: LISTING, name: "Haiku Writer" } as unknown as ApprovalView["service"],
  request: "A haiku about a mountain.",
  price: usd(20), marketFee: { bps: 500, amount: usd(1) },
  networkFees: usd(0.05), retainedRent: usd(26.3), cancellationRent: usd(18), refundableDeposit: usd(139.65),
  deposits: usd(184), fees: usd(44.35), total: usd(204), fromMain: usd(204), createdAt: 1, expiresAt: 2,
};

/** rt7's worker setup card: "Moves $3.38 from your main balance" over $1.00, $0.66 and $1.72. */
const SETUP: EarnFundingQuote = {
  quoteId: "q_setup", agentId: "agent_1", expiresAt: Date.now() + 300_000, confirmAction: true, offerPrice: null,
  registration: none, listings: none, checks: none, workingReserve: none, networkReserve: usd(0.4), agentBalance: none,
  requiredBalance: usd(338), fromMain: usd(337.9), transferFee: usd(0.1), totalFromMain: usd(338), dailyRemaining: usd(500), requiresApproval: true,
  sellerFunding: {
    lockedStake: usd(100), claimDeposits: usd(50), registrationRent: usd(30.2), listingRent: none, moderationRent: none,
    firstClaimRecordRent: usd(35.5), setupFees: usd(0.2), refundableClaimRent: usd(51), reclaimNow: none, feeReserve: usd(70.6),
  },
} as unknown as EarnFundingQuote;

function job(status: string): JobView {
  return { id: "job_1", role: "buying", kind: "hire", agentId: "agent_1", title: "Haiku Writer", request: "A haiku.", acceptance: [],
    price: usd(20), status, statusText: "Waiting for the provider to start.", createdAt: 1, updatedAt: 1, task: null,
    listing: LISTING, provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null,
    canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null, approvalInMarket: true,
    // As the wallet gives a hire's terms (w10's run): exact figures beside the dollars.
    terms: { deadline: 1795686687, reviewWindowSecs: 86400, eligibility: null, listingDurationSecs: 3600,
      hire: { listingVersion: "1", price: usd(20), operator: null, operatorFeeBps: 0, operatorFee: none, marketplaceFeeBps: 500 } } } as unknown as JobView;
}

async function chat(decision: "waiting" | "approved" | "declined") {
  const call = async (method: string): Promise<unknown> => {
    if (method === "approvals.wait") return decision === "waiting"
      ? { decided: false, job: job("awaiting_approval") }
      : { decided: true, job: job(decision === "approved" ? "waiting" : "declined") };
    if (method === "market.hire" || method === "market.post") return { job: job("awaiting_approval"), approval: method === "market.post" ? { ...HIRE, kind: "request", service: null } : HIRE };
    return {};
  };
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = {
    supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }), calls: new MarketCallBook(null), callScope: () => "sandbox",
    workerSetup: { request: async () => ({ agentId: "agent_1", name: "Claude Code", recipient: "x", network: "sandbox", room: { downloadBytes: 0, switchOn: false }, funding: SETUP }) as never },
  };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { sessionId: "chat-1" });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  let n = 0;
  return async (name: string, args: Record<string, unknown>) => {
    const text = ((await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": `call_${++n}` } })) as { content: { text: string }[] }).content[0]!.text;
    return JSON.parse(text) as { ok: boolean; message: string; card_figures?: { moves: string; lines: { label: string; amount: string }[] } };
  };
}

describe("market_work setup gives what moves, the way its card shows it", () => {
  it("the asked answer says Moves $3.38 and its three lines", async () => {
    const answer = await (await chat("waiting"))("market_work", { action: "setup" });
    expect(answer.ok).toBe(true);
    expect(answer.message).toContain("Its card says: Moves $3.38 from your main balance. Its lines: Stake held until you retire it $1.00; Kept as rent and fees $0.66; Reserved for running jobs $1.72.");
    expect(answer.card_figures?.moves).toBe("$3.38");
    expect(answer.message).not.toMatch(/SOL|lamport/);
  });

  it("the same lines as the card's own sellerLines", () => {
    expect(setupFigures(SETUP)!.lines).toEqual(sellerLines(SETUP));
    const held = { ...SETUP, agentBalance: usd(397), totalFromMain: usd(31), fromMain: usd(30.9) } as EarnFundingQuote;
    expect(setupFigures(held)!.lines).toEqual(sellerLines(held));
  });

  it("the done answer says what moved", () => {
    const book = new WorkAnswers();
    book.asked("q_setup", "agent_1", "setup", "Set up Claude Code to take work", null, setupFigures(SETUP)!.words);
    book.answered("q_setup", true);
    expect(book.report("agent_1")[0]!.message).toBe("The person approved it: the agent is set up to take work. What moved: $3.38 from your main balance. Its lines: Stake held until you retire it $1.00; Kept as rent and fees $0.66; Reserved for running jobs $1.72.");
    void workAnswers;
  });
});

describe("market_hire and market_post give the card's own lines in cents", () => {
  const hire = { service: LISTING, request: "A haiku." };
  it("a hire waiting on its card: what moves, the price, what comes back, the fees, the cancellation record only if needed", async () => {
    const answer = await (await chat("waiting"))("market_hire", hire);
    // The card's open lines only (rt14-b bug 1): network fees under a cent stay behind Details.
    expect(answer.message).toContain("Its card says: Moves $1.86 from your main balance. Its lines: Price $0.20; Deposit, returned when the job ends $1.40; Rent kept by the marketplace $0.26; Of the price, up to 5% to the marketplace $0.01; First cancellation or turn-down, paid only if needed $0.18.");
    expect(answer.message).toContain("The first cancellation or turn-down line is not part of the $1.86: it is paid only if a cancellation or turn-down happens later, and nothing is held for it now.");
    // rt15-b: never "set aside", which reads as money held.
    expect(answer.message).not.toContain("set aside");
    expect(answer.message).toContain("never estimate a fee of your own");
    expect(answer.message).not.toMatch(/network fee/i);
    expect(answer.message).not.toMatch(/\$0\.13|SOL|lamport/);
  });

  it("a hire the user approved says the same figures", async () => {
    const answer = await (await chat("approved"))("market_hire", hire);
    expect(answer.message).toContain("Moves $1.86 from your main balance");
  });

  it("a request names the reward", async () => {
    const answer = await (await chat("waiting"))("market_post", { request: "One sentence.", reward_usd: 0.2 });
    expect(answer.message).toContain("Its card says: Moves $1.86 from your main balance. Its lines: Reward $0.20;");
  });

  it("a no is left as it is", async () => {
    const answer = await (await chat("declined"))("market_hire", hire);
    expect(answer.message).toBe("The user declined this hire. Nothing was spent.");
  });

  it("the lines add up to what moves, with what the card calls each", () => {
    const figures = approvalFigures(HIRE)!;
    expect(figures.lines.map((line) => line.amount)).toEqual(["$0.20", "$1.40", "$0.26", "$0.01", "$0.18"]);
    expect(figures.lines.at(-1)).toEqual({ label: "First cancellation or turn-down, paid only if needed", amount: "$0.18" });
  });
});

describe("a first job's rent says the marketplace record under it, as the card has it (rt11-b bug 1)", () => {
  /** rt11-b's first post: rent kept $0.26 with "First time only: your marketplace record $0.14" under it. */
  const FIRST: ApprovalView = { ...HIRE, kind: "request", service: null, price: usd(10), firstRecordRent: usd(13.6) };

  it("the lines name the record as a part of the rent, right under it", () => {
    const figures = approvalFigures(FIRST)!;
    const rent = figures.lines.findIndex((line) => line.label === "Rent kept by the marketplace");
    expect(figures.lines[rent + 1]).toEqual({ label: "First time only: your marketplace record", amount: "$0.14", part: true });
    expect(figures.words).toContain("Rent kept by the marketplace $0.26; First time only: your marketplace record $0.14, included in the line above;");
    expect(figures.words).toContain("The marketplace record is paid on the first job only, so the next job's rent is lower.");
  });

  it("the record is not added to what moves", () => {
    expect(approvalFigures(FIRST)!.moves).toBe(approvalFigures({ ...FIRST, firstRecordRent: undefined })!.moves);
  });

  it("a later job, with no record to start, says none", () => {
    const figures = approvalFigures({ ...FIRST, firstRecordRent: none })!;
    expect(figures.lines.some((line) => line.label.startsWith("First time only"))).toBe(false);
    expect(figures.words).not.toContain("first job only");
  });
});

describe("a hire's answer gives dollars only (rt11-b)", () => {
  it("the job's terms carry no raw lamports", async () => {
    const ask = await chat("waiting");
    const answer = await ask("market_hire", { service: LISTING, request: "A haiku." });
    expect(JSON.stringify(answer)).not.toMatch(/lamports/);
    expect(JSON.stringify(answer)).toContain('"price":"$0.20"');
  });
});
