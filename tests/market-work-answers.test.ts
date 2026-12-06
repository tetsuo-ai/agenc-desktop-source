/**
 * What market_work and market_find tell an agent (rt7, rt8-a, rt11-b): the
 * take, submit and give back answers say their card's figures in cents, so
 * Claude Code no longer says "the quote doesn't say how much of the $0.90
 * you'd get back, or when" beside the card's "Deposit, back on delivery
 * $0.50"; and no answer carries a raw address or raw lamports.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import type { WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import type { Money, ServiceView, WorkerJobView, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";
import { MarketCallBook } from "../src/main/market/marketCalls.js";
import { registerMarketTools, type MarketToolHost } from "../src/main/market/marketTools.js";
import { describeService } from "../src/vendor/agenc-wallet/discovery-tool.js";
import { findForAgent } from "../src/main/market/marketFind.js";

const WORKER = "WorkerAddr1111111111111111111111111111111111";
const BUYER = "BuyerAddr11111111111111111111111111111111111";
const TREASURY = "TreasuryAddr1111111111111111111111111111111";
const CLAIM = "ClaimAddr11111111111111111111111111111111111";
const RECORD = "RecordAddr1111111111111111111111111111111111";
const TASK = "TaskAddr111111111111111111111111111111111111";
const ADDRESSES = [WORKER, BUYER, TREASURY, CLAIM, RECORD];

const usd = (cents: number): Money => ({ lamports: String(Math.round(cents * 100_000)), usdCents: cents });
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

/** rt11-b's take: Reward $0.10, after fees $0.10, deposit $0.50, $0.90 from the agent's own money. */
const JOB: WorkerJobView = {
  task: TASK, title: "Write one short sentence about the sea", brief: "One sentence.", request: "One sentence about the sea.", criteria: ["One sentence"],
  direct: false, selectionDeadline: null, buyer: BUYER, worker: WORKER, treasury: TREASURY, futureRent: usd(2), reward: usd(10), payout: usd(10),
  deposit: usd(50), deadline: 1800000000, reviewSeconds: 86400, rent: usd(14), recordRent: usd(25.9), feeReserve: usd(1), modelBudgetCents: 10,
  networkFee: usd(0.1), contest: false, depositReturns: null, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
  preview: null, canSubmit: false, canRelease: false,
};
const CLAIM_QUOTE: WorkerQuote = {
  id: "work_1", agentId: "agent_1", action: "claim", job: JOB, expiresAt: 1800000000000, charge: usd(90), dailyRemaining: usd(500),
  flows: [
    { label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) },
    { label: "Claim deposit", from: WORKER, to: CLAIM, amount: usd(50) },
    { label: "Claim rent", from: WORKER, to: CLAIM, amount: usd(14) },
    { label: "Worker record rent", from: WORKER, to: RECORD, amount: usd(25.9) },
  ],
  balances: [{ account: WORKER, net: usd(-90) }, { account: CLAIM, net: usd(64) }, { account: RECORD, net: usd(25.9) }],
};
/** The submit that followed: $0.28 out, the deposit and the claim rent back. */
const SUBMIT_QUOTE: WorkerQuote = {
  ...CLAIM_QUOTE, id: "work_2", action: "submit", charge: usd(28), job: { ...JOB, canSubmit: true },
  flows: [
    { label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) },
    { label: "Claim deposit returned or paid", from: CLAIM, to: WORKER, amount: usd(50) },
    { label: "Claim rent and remaining balance returned", from: CLAIM, to: WORKER, amount: usd(14) },
    { label: "Submission rent", from: WORKER, to: "SubmissionAddr111111111111111111111111111111", amount: usd(27.9) },
  ],
  balances: [{ account: WORKER, net: usd(36) }],
};

async function chat(quote: WorkerQuote) {
  const call = async (method: string): Promise<unknown> => {
    if (method === "work.quote") return structuredClone(quote);
    if (method === "work.list") return { jobs: [structuredClone(JOB)], next: null, eligibility: null, held: null };
    if (method === "jobs.list") return { jobs: [] };
    return {};
  };
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = {
    supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }), calls: new MarketCallBook(null), callScope: () => "sandbox",
  };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { sessionId: "chat-1" });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  let n = 0;
  return async (args: Record<string, unknown>) => {
    const text = ((await mcp.callTool({ name: "market_work", arguments: args, _meta: { "agenccode/toolUseId": `call_${++n}` } })) as { content: { text: string }[] }).content[0]!.text;
    return { raw: text, answer: JSON.parse(text) as { ok: boolean; message: string; card_figures?: { moves: string; lines: { label: string; amount: string }[] } } };
  };
}

describe("market_work take, submit and give back say their card's figures", () => {
  it("a take says what moves from the agent's own money, the deposit and when it comes back, the rent and the network fee", async () => {
    const { answer } = await (await chat(CLAIM_QUOTE))({ action: "claim", task: TASK });
    expect(answer.ok).toBe(true);
    // The card's open lines only (rt14-b bug 1): the network fee stays behind Details.
    expect(answer.message).toContain("Its card says: Reward $0.10; Your agent gets after fees $0.10; Deposit, back on delivery $0.50; Claim rent $0.14; First worker record cost $0.26; From your agent's own money $0.90.");
    expect(answer.message).not.toMatch(/Network fee/);
    expect(answer.message).toContain("The deposit comes back on delivery, or if the job is given back within its first hour.");
    expect(answer.message).toContain("Tell the user every one of these lines");
    expect(answer.card_figures?.moves).toBe("$0.90");
    expect(answer.message).not.toMatch(/SOL|lamport/);
  });

  it("a submit says what moves and what comes back to the agent", async () => {
    const { answer } = await (await chat(SUBMIT_QUOTE))({ action: "submit", task: TASK });
    // The card's open lines: the transfers stay behind Details, as on the card (rt14-b bug 1).
    expect(answer.message).toContain("Its card says: Reward $0.10; From your agent's own money $0.28.");
    expect(answer.message).not.toMatch(/Network fee|Submission rent/);
  });

  it("a give back within the return window says both outcomes and the window, with the parties named", async () => {
    const notice = `If the release lands at or before 2027-01-15T08:00:00.000Z, the worker (${WORKER}) gets the deposit. If it lands later, the buyer (${BUYER}) gets it.`;
    const deposit = { label: "Claim deposit returned or paid", from: CLAIM, to: WORKER, amount: usd(50) };
    const release: WorkerQuote = { ...SUBMIT_QUOTE, id: "work_3", action: "release", charge: usd(0.1),
      job: { ...JOB, releaseBy: 1800000000, canRelease: true, releaseWindow: { phase: "early", pauseAt: 1, resumeAt: 2, lateRecipient: BUYER, notice } },
      flows: [{ label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) }, deposit],
      afterWindow: { flows: [{ label: "Network fee", from: WORKER, to: "Network", amount: usd(0.1) }, { ...deposit, to: BUYER }], balances: [] } };
    const { answer, raw } = await (await chat(release))({ action: "release", task: TASK });
    // Who gets the deposit is the card's own note; its transfers stay behind Details.
    expect(answer.message).toContain("Its card says: Reward $0.10; From your agent's own money less than $0.01.");
    expect(answer.message).toContain("the worker gets the deposit. If it lands later, the buyer gets it.");
    for (const address of ADDRESSES) expect(raw).not.toContain(address);
  });

  it("the take and list answers name the parties and keep the task id, with no raw address or lamports", async () => {
    const ask = await chat(CLAIM_QUOTE);
    for (const args of [{ action: "claim", task: TASK }, { action: "list" }]) {
      const { raw } = await ask(args);
      for (const address of ADDRESSES) expect(raw).not.toContain(address);
      expect(raw).not.toMatch(/lamport/);
      expect(raw).toContain(TASK);
    }
    const { answer } = await ask({ action: "claim", task: TASK });
    expect(JSON.stringify(answer)).toContain('"from":"your agent","to":"the network"');
  });
});

describe("market_find gives dollars only and keeps every id a later call takes", () => {
  const service = {
    listing: "ListingAddr111111111111111111111111111111111", provider: "ProviderAddr11111111111111111111111111111111", name: "Haiku Writer",
    category: "writing", summary: "A haiku.", details: "ready", inputs: [], outputs: [], terms: [], price: usd(20), listingVersion: 1,
    availability: null, maxOpenJobs: 1, deliverySecs: 3600, tags: [], operator: "OperatorAddr11111111111111111111111111111111", operatorFeeBps: 100,
    proceeds: { operatorFee: usd(0.2), sellerNet: usd(18.8), marketFee: usd(1) }, record: "loading",
  } as unknown as ServiceView;

  it("no price_lamports, no operator address, proceeds in dollars; the service and provider ids stay", () => {
    const answer = findForAgent({ ok: true, message: "Found 1 service.", services: [describeService(service)] });
    const raw = JSON.stringify(answer);
    expect(raw).not.toMatch(/lamport/);
    expect(raw).not.toContain("OperatorAddr");
    expect(answer.services[0]).toMatchObject({ id: service.listing, provider_id: service.provider, price: "$0.20", operator_paid: true,
      proceeds: { operatorFee: "less than $0.01", sellerNet: "$0.19", marketFee: "$0.01" } });
  });
});
