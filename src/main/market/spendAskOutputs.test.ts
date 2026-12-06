/**
 * The agreed outputs of a hire or request (`required_files`, `text_only_allowed`) are part of what a call
 * asks. A call that reuses a call id of its chat and differs only in them is another call: it is refused,
 * never answered with the first job (which has no such output agreement), and nothing is sent.
 * A call kept before the outputs were part of the fingerprint still matches its retry, or fails closed.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, expect, it } from "vitest";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { JobView } from "../../vendor/agenc-wallet/types.js";
import { callKey, MarketCallBook } from "./marketCalls.js";
import { callIdentity, registerMarketTools, spendAsk, type MarketToolHost } from "./marketTools.js";

const LISTING = "FakeListing111111111111111111111111111111111";
const hire = { service: LISTING, request: "Totals for March." };
const post = { request: "Totals for March.", reward_usd: 1 };
/** What `spendAsk` gave these two calls before the outputs were part of it: the `ask` of records already kept. */
const BEFORE = { hire: "2b1580b012a913b075d5d0941b49b0e7" };

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

function wallet() {
  const byKey = new Map<string, JobView>();
  const sent: Array<Record<string, unknown>> = [];
  const call = async (method: string, params: unknown): Promise<unknown> => {
    const input = params as Record<string, unknown>;
    if (method === "jobs.callOutcome") {
      const kept = byKey.get(String(input.key));
      if (!kept) throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return { job: kept, approval: null };
    }
    if (method !== "market.hire" && method !== "market.post") return {};
    sent.push(input);
    const key = String(input.idempotencyKey);
    let found = byKey.get(key);
    if (found === undefined) {
      found = { id: `job_${byKey.size + 1}`, role: "buying", kind: method === "market.post" ? "request" : "hire", agentId: "agent_1", title: "Job", request: String(input.request), acceptance: [],
        price: { lamports: "2000000", usdCents: 20 }, status: "starting", statusText: "starting", createdAt: 1, updatedAt: 1, task: null, listing: method === "market.hire" ? LISTING : null,
        provider: null, result: null, autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false, canApprove: false, canAskChanges: false,
        canRefund: false, canRate: false, rating: null, ratingCost: null, turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null } as JobView;
      byKey.set(key, found);
    }
    return { job: found, approval: null };
  };
  return { call, sent, jobs: () => byKey.size };
}

async function chat(w: ReturnType<typeof wallet>, book: MarketCallBook) {
  const client = { role: "agent", agentId: "agent_1", call: w.call, close: () => {} } as unknown as WalletClient;
  const host: MarketToolHost = { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }), calls: book, callScope: () => "mainnet" };
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, { sessionId: "chat-1" });
  const mcp = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
  closers.push(() => mcp.close(), () => server.close());
  const run = async (name: string, args: Record<string, unknown>, id: string) => {
    const text = ((await mcp.callTool({ name, arguments: args, _meta: { "agenccode/toolUseId": id } })) as { content: { text: string }[] }).content[0]!.text;
    try { return JSON.parse(text) as { ok: boolean; message?: string; job?: { job_id: string } }; }
    catch { throw new Error(text); }
  };
  return run;
}

it("tells two hires or requests apart when only the agreed outputs differ", () => {
  expect(spendAsk("market_hire", { ...hire, required_files: ["report.csv"] })).not.toBe(spendAsk("market_hire", hire));
  expect(spendAsk("market_hire", { ...hire, text_only_allowed: false })).not.toBe(spendAsk("market_hire", hire));
  expect(spendAsk("market_hire", { ...hire, text_only_allowed: true })).not.toBe(spendAsk("market_hire", { ...hire, text_only_allowed: false }));
  expect(spendAsk("market_hire", { ...hire, required_files: ["report.csv"] })).not.toBe(spendAsk("market_hire", { ...hire, required_files: ["totals.csv"] }));
  expect(spendAsk("market_post", { ...post, required_files: ["report.csv"] })).not.toBe(spendAsk("market_post", post));
  expect(spendAsk("market_post", { ...post, text_only_allowed: false })).not.toBe(spendAsk("market_post", post));
});

it("reads the outputs as the wallet does: the same agreement written two ways asks the same", () => {
  // Required files with no word on text: text alone is not accepted.
  expect(spendAsk("market_hire", { ...hire, required_files: ["report.csv"] })).toBe(spendAsk("market_hire", { ...hire, required_files: ["report.csv"], text_only_allowed: false }));
  expect(spendAsk("market_hire", { ...hire, required_files: ["report.csv"] })).not.toBe(spendAsk("market_hire", { ...hire, required_files: ["report.csv"], text_only_allowed: true }));
  // No files: text alone is accepted unless said otherwise. null is not given.
  expect(spendAsk("market_hire", { ...hire, required_files: [] })).toBe(spendAsk("market_hire", { ...hire, text_only_allowed: true }));
  expect(spendAsk("market_hire", { ...hire, required_files: null, text_only_allowed: null })).toBe(spendAsk("market_hire", hire));
  // Values the wallet refuses match nothing but themselves.
  expect(spendAsk("market_hire", { ...hire, required_files: "report.csv" })).not.toBe(spendAsk("market_hire", { ...hire, required_files: ["report.csv"] }));
  expect(spendAsk("market_hire", { ...hire, text_only_allowed: "no" })).not.toBe(spendAsk("market_hire", { ...hire, text_only_allowed: false }));
});

it("leaves the fingerprint of a call without agreed outputs as it was, so records kept before still match", () => {
  expect(spendAsk("market_hire", hire)).toBe(BEFORE.hire);
});

it("refuses a reused call id that differs only in the agreed outputs, and sends nothing", async () => {
  const w = wallet();
  const run = await chat(w, new MarketCallBook(null));
  expect((await run("market_hire", hire, "call_0")).job?.job_id).toBe("job_1");
  // Control: the same call again is the same job, read under the same key.
  expect((await run("market_hire", hire, "call_0")).job?.job_id).toBe("job_1");
  const sentBefore = w.sent.length;
  for (const outputs of [{ required_files: ["report.csv"] }, { text_only_allowed: false }, { required_files: ["report.csv"], text_only_allowed: true }]) {
    const answer = await run("market_hire", { ...hire, ...outputs }, "call_0");
    expect(answer).toMatchObject({ ok: false, message: expect.stringContaining("already used this call's id") });
  }
  expect(w.sent.length).toBe(sentBefore);
  expect(w.jobs()).toBe(1);
  // The other way round: a call with agreed outputs, then its id reused without them.
  expect((await run("market_post", { ...post, required_files: ["report.csv"] }, "call_1")).job?.job_id).toBe("job_2");
  expect((await run("market_post", { ...post, required_files: ["report.csv"], text_only_allowed: false }, "call_1")).job?.job_id).toBe("job_2");
  expect(await run("market_post", post, "call_1")).toMatchObject({ ok: false, message: expect.stringContaining("already used this call's id") });
  expect(w.jobs()).toBe(2);
});

it("a record kept before this change matches its plain retry and refuses a retry that adds outputs: never a second job", async () => {
  const w = wallet();
  const book = new MarketCallBook(null);
  const run = await chat(w, book);
  expect((await run("market_hire", hire, "call_0")).job?.job_id).toBe("job_1");
  // The record as the earlier version wrote it: the fingerprint without outputs.
  expect(book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "call_0")!))?.ask).toBe(BEFORE.hire);
  expect((await run("market_hire", hire, "call_0")).job?.job_id).toBe("job_1");
  expect(await run("market_hire", { ...hire, required_files: ["report.csv"] }, "call_0")).toMatchObject({ ok: false, message: expect.stringContaining("already used this call's id") });
  expect(w.jobs()).toBe(1);
});
