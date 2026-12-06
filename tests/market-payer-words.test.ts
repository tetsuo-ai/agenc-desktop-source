/**
 * rt6 tester A bug 5: market_hire and market_post answers did not say which
 * balance pays, so the agent told the person "paid from the agent's own Market
 * balance" while the card said "Moves $1.73 from your main balance".
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../src/main/desktopSchemaBoundary.js";
import type { WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { MarketCallBook } from "../src/main/market/marketCalls.js";
import { registerMarketTools, type MarketToolHost } from "../src/main/market/marketTools.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

type Way = "main-waiting" | "agent-waiting" | "agent-at-once" | "main-approved";

function job(kind: "hire" | "request", status: string, approvalInMarket: boolean): JobView {
  return { id: "job_1", role: "buying", kind, agentId: "agent_1", title: "Sea haiku", request: "A haiku.", acceptance: [],
    price: { lamports: "2000000", usdCents: 20 }, status, statusText: "Waiting for the provider to start.", createdAt: 1, updatedAt: 1, task: null,
    listing: kind === "hire" ? LISTING : null, provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null,
    canDispute: false, canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null, approvalInMarket } as unknown as JobView;
}

function wallet(way: Way) {
  return async (method: string, params: unknown): Promise<unknown> => {
    const kind = method === "market.hire" ? "hire" : "request";
    if (method === "approvals.wait") {
      const decided = way === "main-approved";
      return { decided, job: job("hire", decided ? "waiting" : "awaiting_approval", true) };
    }
    if (method !== "market.hire" && method !== "market.post") return {};
    void params;
    if (way === "agent-at-once") return { job: job(kind, "waiting", false), approval: null };
    const main = way !== "agent-waiting";
    return { job: job(kind, "awaiting_approval", true), approval: { id: "ap_1", agentName: "Claude Code", fromMain: main ? { lamports: "17300000", usdCents: 173 } : { lamports: "0", usdCents: 0 } } };
  };
}

async function chat(way: Way) {
  const client = { role: "agent", agentId: "agent_1", call: wallet(way), close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }), calls: new MarketCallBook(null), callScope: () => "sandbox" };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { sessionId: "chat-1" });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  return async (name: string, args: Record<string, unknown>) => {
    const text = ((await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": "call_1" } })) as { content: { text: string }[] }).content[0]!.text;
    return JSON.parse(text) as { ok: boolean; message: string; paid_from?: string };
  };
}

const hire = { service: LISTING, request: "A haiku." };
const post = { request: "One sentence about the sea.", reward_usd: 0.1 };

describe("which balance pays, in the hire and post answers", () => {
  it("says the main balance pays a hire waiting on its card", async () => {
    const answer = await (await chat("main-waiting"))("market_hire", hire);
    expect(answer.message).toContain("If they approve, it is paid from the person's main balance, not from this agent's own money. To them it is \"your main balance\".");
    expect(answer.paid_from).toBe("main_balance");
  });

  it("says the agent's own money pays when the card says so", async () => {
    const answer = await (await chat("agent-waiting"))("market_post", post);
    expect(answer.message).toContain("If they approve, it is paid from Claude Code's own money, not from the person's main balance.");
    expect(answer.paid_from).toBe("agent_own_money");
  });

  it("says a request placed at once is paid from the agent's own money", async () => {
    const answer = await (await chat("agent-at-once"))("market_post", post);
    expect(answer.message).toContain("Paid from this agent's own money, not from the person's main balance.");
    expect(answer.paid_from).toBe("agent_own_money");
  });

  it("says the main balance paid a hire the user approved", async () => {
    const answer = await (await chat("main-approved"))("market_hire", hire);
    expect(answer.message).toContain("Paid from the person's main balance, not from this agent's own money.");
  });
});
