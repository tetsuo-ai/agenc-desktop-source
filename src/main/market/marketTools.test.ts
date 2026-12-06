import { createHash } from "node:crypto";
/**
 * The market tools as a chat session sees them: registered on the
 * private tool server, arguments checked before any request leaves, results
 * and refusals shaped the way Core expects.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PortableOffers } from "./portableOffer.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { WalletClientError, type WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import { MARKET_TOOLS } from "../../vendor/agenc-wallet/tools.js";
import type { JobStatus, JobView, ServiceView } from "../../vendor/agenc-wallet/types.js";
import {
  MARKET_BALANCE_TOOL,
  MARKET_OFFER_TOOL,
  MARKET_ONLY_WALLET,
  MARKET_TOOL_INSTRUCTIONS,
  MARKET_TOOL_NAMES,
  MARKET_TOOL_POINTER,
  callIdentity,
  marketToolShapes,
  registerMarketTools,
  spendAsk,
  type MarketToolHost,
} from "./marketTools.js";
import type { MarketOffersApi, OfferToolArgs } from "./marketOffers.js";
import { BOOK_FULL, BOOK_UNREADABLE, callKey, MarketCallBook, NOT_SAVED } from "./marketCalls.js";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const SERVICE: ServiceView = {
  listing: "FakeListing111111111111111111111111111111111",
  name: "Haiku Writer",
  summary: "A three-line poem about anything you name.",
  description: "A three-line poem about anything you name.",
  category: "writing",
  tags: [],
  inputs: ["What the poem is about"],
  outputs: ["One haiku"],
  terms: ["Answers within 1 hour"],
  details: "ready",
  price: usd(20),
  marketFee: { bps: 500, amount: usd(1) },
  rating: 4,
  ratingCount: 2,
  jobsDone: 3,
  paid: usd(60),
  buyers: 2,
  record: "ready",
  provider: "FakeProviderA1111111111111111111111111111111",
  offeredBy: {
    since: Date.UTC(2026, 7, 21),
    jobsDone: 5,
    paid: usd(140),
    buyers: 4,
    turnedDown: 1,
    disputesLost: 0,
    deposit: usd(74),
    otherServices: [{ listing: "LogoSketch11111111111111111111111111111111", name: "Logo Sketch" }],
  },
  deliverySecs: 600,
};

let closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function session(host: MarketToolHost, options: { readonly guidanceInDescriptions?: boolean; readonly bindingValid?: () => boolean; readonly sessionId?: string } = {}) {
  const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, host, null, options);
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closers.push(() => client.close(), () => server.close());
  return client;
}

function walletWith(call: (method: string, params: unknown) => Promise<unknown>): MarketToolHost {
  const client = { role: "agent", agentId: "agent_1", call, close: () => {} } as unknown as WalletClient;
  return { supportsChosenWork: () => true, agentConnection: async () => ({ client, agentId: "agent_1" }) };
}

const textOf = (result: unknown): Record<string, unknown> =>
  JSON.parse((result as { content: { text: string }[] }).content[0]!.text);

describe("market tools on the session tool server", () => {
  it("keeps the exact service draft when the approved peer goes offline and imports it after reconnect", async () => {
    const root = mkdtempSync(join(tmpdir(), "market-offline-"));
    let online = false;
    const run = vi.fn(async () => ({ok:true as const,outcome:"waiting" as const,message:"Review the service."}));
    const pin = {digest:"a".repeat(64),runtimeDigest:"b".repeat(64),permissionDigest:"c".repeat(64),capabilities:"1" as const};
    try {
      const client = await session({...walletWith(async()=>({})), callScope:()=>"sandbox", portableOffers:new PortableOffers(root),
        pairedServicePin:async()=>pin, verifyPairedService:async()=>{if(!online) throw new Error("offline");},
        offers:{run} as unknown as MarketOffersApi});
      const result = textOf(await client.callTool({name:"market_offer",arguments:{action:"create",name:"Review",description:"Correct the supplied text.",price_usd:1}}));
      expect(result).toMatchObject({ok:true,outcome:"draft",draft:{terms:{service_pin:pin}}});
      expect(existsSync(String(result.draft_path))).toBe(true);
      expect(run).not.toHaveBeenCalled();
      online = true;
      expect(textOf(await client.callTool({name:"market_offer",arguments:{action:"import_draft",draft_id:result.draft_id}}))).toMatchObject({ok:true,outcome:"waiting"});
      expect(run.mock.calls).toHaveLength(1);
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it("registers the wallet and Desktop tools with their supported inputs", async () => {
    const client = await session(walletWith(async () => ({})));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([...MARKET_TOOL_NAMES]);
    expect([...MARKET_TOOL_NAMES].sort()).toEqual([...MARKET_TOOLS.map((tool) => tool.name), "market_balance", "market_offer", "market_open_tasks", "market_work", "market_inquiry","market_job"].sort());
    for (const spec of MARKET_TOOLS) {
      const declared = Object.keys((spec.inputSchema.properties ?? {}) as object).sort();
      expect(Object.keys(marketToolShapes[spec.name]).sort()).toEqual(declared.sort());
      const listed = tools.find((tool) => tool.name === spec.name)!;
      expect(listed.annotations?.readOnlyHint).toBe(spec.readOnly);
    }
    // market_balance takes no arguments and changes nothing.
    const balance = tools.find((tool) => tool.name === "market_balance")!;
    expect(Object.keys(balance.inputSchema.properties ?? {})).toEqual([]);
    expect(balance.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(balance.description).toBe(MARKET_BALANCE_TOOL.description);
  });

  it("passes a contest from chat and drafts the selected entry for the person's review in Jobs", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return { job: job("job_1", "waiting", 90), approval: null };
    }));
    expect(textOf(await client.callTool({ name: "market_post", arguments: {
      request: "A poem", reward_usd: 0.90, contest_entries: 2,
    } })).ok).toBe(true);
    const decision = await client.callTool({ name: "market_review", arguments: {
      job_id: "job_1", action: "reject", entry_id: "entry_1", note: "One line is missing.",
    } });
    expect(textOf(decision).message).toContain("owner reviews the quote");
    expect(calls).toEqual([
      ["market.postContest", { request: "A poem", reward: { usdCents: 90 }, agentId: "agent_1", contestEntries: 2, idempotencyKey: expect.stringMatching(/^chat:anonymous:market_post:[0-9a-f]{32}$/) }],
      ["jobs.quoteContest", { jobId: "job_1", entryId: "entry_1", action: "reject", reason: "One line is missing." }],
    ]);
  });

  it("tells a Core chat in every tool's description that Market is its only wallet and marketplace", async () => {
    const client = await session(walletWith(async () => ({})), { guidanceInDescriptions: true });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(MARKET_TOOL_NAMES.length);
    for (const tool of tools) expect(tool.description, tool.name).toContain(MARKET_ONLY_WALLET);
    expect(MARKET_ONLY_WALLET).toContain("never through another wallet or marketplace tool, skill or program");
    expect(tools.find((tool) => tool.name === "market_balance")!.description)
      .toContain("Never state a balance, a budget or an amount it did not return");
  });

  it("finds services as the agent and reports the fee", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(
      walletWith(async (method, params) => {
        calls.push([method, params]);
        return { discovery: "service-discovery-v1", services: [SERVICE], total: 1, networkFee: usd(22) };
      }),
    );
    const result = await client.callTool({ name: "market_find", arguments: { query: "poem", max_price_usd: 1 } });
    expect(result.isError).toBeFalsy();
    const body = textOf(result);
    expect(body.ok).toBe(true);
    expect(body.message).toMatch(/keeps about \$0\.22 as rent kept by the marketplace and network fees/);
    // rt10: never "network fees" alone, which an agent repeated as "plus ~$0.13 network fee".
    expect(body.message).not.toMatch(/\$0\.22 in network fees/);
    expect((body.services as { name: string; price: string }[])[0]).toMatchObject({ name: "Haiku Writer", price: "$0.20" });
    // The agent learns what the service is, what to send and what comes back,
    // so it can choose well and write a request the provider can use.
    expect((body.services as Record<string, unknown>[])[0]).toMatchObject({
      category: "writing",
      what_you_get: "A three-line poem about anything you name.",
      asks_for: ["What the poem is about"],
      hands_back: ["One haiku"],
      terms: ["Answers within 1 hour"],
    });
    // And what the service's record is: weighed by what buyers paid, with the
    // count next to the stars, the marketplace's share, and who offers it.
    expect((body.services as Record<string, unknown>[])[0]).toMatchObject({
      marketplace_fee: "$0.01 of the price (5%)",
      rating: "4.0 of 5 from 2 ratings",
      paid_jobs: "3 jobs, $0.60 paid by 2 buyers",
      provider: {
        on_the_marketplace_since: "2026-08-21",
        paid_jobs: "5 jobs, $1.40 paid by 4 buyers",
        turned_down: 1,
        disputes_lost: 0,
        other_services: ["Logo Sketch"],
      },
    });
    expect((body.services as Record<string, unknown>[])[0]).not.toHaveProperty("jobs_done");
    expect(calls).toEqual([["market.find", { query: "poem", maxPriceCents: 100, limit: 20, offset: 0 }]]);
  });

  it("returns all 34 matching services by default, or continues from an explicit limit", async () => {
    const services = Array.from({ length: 34 }, (_, i) => ({ ...SERVICE, listing: `service-${i}` }));
    const offsets: number[] = [];
    const client = await session(walletWith(async (method, args) => {
      expect(method).toBe("market.find");
      const { offset, limit } = args as { offset: number; limit: number };
      expect(args).toMatchObject({ query: "poem", maxPriceCents: 200 });
      offsets.push(offset);
      if (offset > 0 && offset < 34) expect(args).toMatchObject({ cursor: "snapshot" });
      return { cursor: "snapshot", discovery: "service-discovery-v1", services: services.slice(offset, offset + limit), total: 34, networkFee: usd(22) };
    }));
    const search = async (args = {}) => textOf(await client.callTool({ name: "market_find", arguments: { query: "poem", max_price_usd: 2, ...args } }));
    const all = await search();
    expect(all.services).toMatchObject(services.map(s => ({ id: s.listing })));
    expect(all).toMatchObject({ total: 34, next_offset: null });
    expect(offsets).toEqual([0, 20]);
    const first = await search({ limit: 20 });
    expect(first).toMatchObject({ next_offset: 20, next_cursor: "snapshot" });
    expect(first.services).toHaveLength(20);
    const rest = await search({ offset: first.next_offset, cursor: first.next_cursor, limit: 20 });
    expect(rest.services).toMatchObject(services.slice(20).map(s => ({ id: s.listing })));
    expect(rest.next_offset).toBeNull();
    for (const offset of [34, 35]) {
      expect(await search({ offset, cursor: first.next_cursor })).toMatchObject({ services: [], total: 34, next_offset: null, message: expect.stringMatching(/no more services/i) });
    }
  });

  it("keeps an empty search distinct from an exhausted page", async () => {
    const client = await session(walletWith(async () => ({ services: [], total: 0, networkFee: usd(1) })));
    const result = textOf(await client.callTool({ name: "market_find", arguments: {} }));
    expect(result).toMatchObject({ total: 0, services: [], message: "No matching services found." });
  });

  it("discloses the 0.1.15 wallet limit even when an unseen listing exists", async () => {
    const catalog = Array.from({ length: 301 }, (_, i) => ({ ...SERVICE, listing: `service-${i}` }));
    const visible = catalog.slice(0, 300);
    const client = await session(walletWith(async (_method, args) => {
      const { offset, limit } = args as { offset: number; limit: number };
      return { services: visible.slice(offset, offset + limit), total: visible.length, networkFee: usd(1) };
    }));
    for (const args of [{}, { limit: 5 }]) {
      const result = textOf(await client.callTool({ name: "market_find", arguments: args }));
      expect(result.services).toHaveLength(args.limit ?? 20);
      expect(result).toMatchObject({ total: 300, message: expect.stringContaining("at most 300 listings") });
    }
  });

  it.each([33, 35])("reports catalog drift when the total changes from 34 to %i", async total => {
    const client = await session(walletWith(async (_method, args) => {
      const offset = (args as { offset: number }).offset;
      return { cursor: "snapshot", services: [{ ...SERVICE, listing: String(offset) }], total: offset === 0 ? 34 : total, networkFee: usd(1) };
    }));
    const result = await client.callTool({ name: "market_find", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, message: expect.stringContaining("changed while reading") });
  });

  it("reports an incomplete service read if the wallet repeats a page", async () => {
    const client = await session(walletWith(async () => ({ cursor: "snapshot", services: [SERVICE], total: 2, networkFee: usd(1) })));
    const result = await client.callTool({ name: "market_find", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, message: expect.stringContaining("Search again") });
  });

  it("pages a filtered read with exact listing IDs for follow-up", async () => {
    const calls: unknown[] = [];
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return { discovery: "service-discovery-v1", cursor: "page", services: [SERVICE], total: 4, networkFee: usd(10) };
    }));
    const args = { provider: SERVICE.provider, min_rating: 4, min_paid_jobs: 2, cursor: "page", tag: "poetry", category: "writing", state: "active", sort: "rating", offset: 1, limit: 1 };
    const page = await client.callTool({ name: "market_find", arguments: args });
    expect(textOf(page)).toMatchObject({ total: 4, next_offset: 2, services: [{ id: SERVICE.listing, provider_id: SERVICE.provider }] });
    for (const bad of [{ min_rating: 6 }, { min_paid_jobs: 1.5 }, { offset: -1 }, { provider: "partial" }]) {
      expect((await client.callTool({ name: "market_find", arguments: bad })).isError).toBe(true);
    }
    expect(calls).toEqual([["market.find", { provider: SERVICE.provider, minRating: 4, minPaidJobs: 2, cursor: "page", tag: "poetry", category: "writing", state: "active", sort: "rating", offset: 1, limit: 1 }]]);
  });

  it("refuses malformed arguments before anything reaches the wallet", async () => {
    let reached = false;
    const client = await session(
      walletWith(async () => {
        reached = true;
        return {};
      }),
    );
    const result = await client.callTool({
      name: "market_hire",
      arguments: { service: "short", request: "" },
      _meta: { "agenccode/toolUseId": "t1" },
    });
    expect(result.isError).toBe(true);
    expect(reached).toBe(false);
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe(
      "confirmed_no_effect",
    );
  });

  it("marks a wallet refusal as having changed nothing", async () => {
    const client = await session(
      walletWith(async () => {
        throw new WalletClientError("NOT_AVAILABLE", "That service is busy right now. Try again later.");
      }),
    );
    const result = await client.callTool({
      name: "market_hire",
      arguments: { service: SERVICE.listing, request: "A haiku." },
      _meta: { "agenccode/toolUseId": "t2" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, message: "That service is busy right now. Try again later." });
    expect((result._meta as Record<string, { disposition: string; toolUseId: string }>)["agenc.desktopControl.effect"]).toMatchObject({
      disposition: "confirmed_no_effect",
      toolUseId: "t2",
      toolName: "market_hire",
    });
  });

  it("does not claim a hire changed nothing when the connection closed after it went out", async () => {
    const lost = walletWith(async () => {
      throw new WalletClientError("NETWORK", "The wallet service closed the connection.");
    });
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "t3" } };
    const result = await (await session(lost, { sessionId: "chat-1" })).callTool(call);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatchObject({ ok: false, outcome: "unknown" });
    expect(textOf(result).message).toBe("Market did not say whether this went through. Call market_status to see your jobs before you hire or post anew.");
    expect(result._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    // Where the wallet keeps one job per key, the same call may be asked again in a while.
    const kept = await (await session({ ...lost, oneJobPerKey: () => true }, { sessionId: "chat-2" })).callTool(call);
    expect(textOf(kept).message).toBe("Market did not say whether this went through. This call makes at most one job, never two. Call market_status to see your jobs before you ask again.");
    expect(kept._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    // With no chat to name the call, an outside harness still gets one kept key (its anonymous slot).
    const unnamed = await (await session(lost)).callTool(call);
    expect(unnamed.isError).toBe(true);
    expect(textOf(unnamed)).toMatchObject({ ok: false, outcome: "unknown" });
    expect(unnamed._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
  });

  it("makes one hire of a call delivered at once on two connections, kept by money, agent and call id", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const release = wallet.hold();
    // Two connections, as after Desktop reconnected while the first was still at work.
    const first = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const second = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "dup-a" } };
    const a = first.callTool(call);
    const b = second.callTool(call);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const [one, two] = await Promise.all([a, b]);
    expect(wallet.hires()).toHaveLength(1);
    expect(textOf(one)).toEqual(textOf(two));
    // The wallet was given the chat's call, the key it keeps one job by.
    expect(wallet.hires()[0]).toMatchObject({ idempotencyKey: "chat:chat-1:dup-a" });
  });

  it("asks again with the same key for a lost answer where the wallet keeps one job per key, never adopting another call's job, and not before the wallet could finish", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet", oneJobPerKey: () => true }, { sessionId: "chat-1" });
    const args = { service: SERVICE.listing, request: "A haiku." };
    const call = (id: string) => ({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": id } });
    // Call A's answer is lost after its job was made.
    wallet.lose(true);
    const lost = await client.callTool(call("lost-a"));
    expect(lost.isError).toBe(true);
    expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(String(textOf(lost).message)).toContain("never two");
    wallet.lose(false);
    // Call B asks for the same words: its own job.
    const b = textOf(await client.callTool(call("lost-b")));
    // A again at once: the wallet may still be making A's job, so nothing is sent.
    expect((await client.callTool(call("lost-a"))).isError).toBe(true);
    expect(wallet.hires()).toHaveLength(2);
    // A again later: the same key gives back A's own job.
    const record = book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "lost-a")!))!;
    book.put(record, { sentAt: (record.sentAt ?? 0) - 100_000 });
    const again = textOf(await client.callTool(call("lost-a")));
    expect(wallet.hires()).toHaveLength(3);
    expect(wallet.hires()[2]).toMatchObject({ idempotencyKey: "chat:chat-1:lost-a" });
    expect((again.job as { job_id: string }).job_id).toBe("job_1");
    expect((b.job as { job_id: string }).job_id).toBe("job_2");
    expect(wallet.jobCount()).toBe(2);
  });

  it("never asks again a hire or request whose answer was lost, where the wallet could make a second job for it", async () => {
    for (const tool of ["market_hire", "market_post"] as const) {
      const wallet = keyedWallet();
      const book = new MarketCallBook(null);
      // A wallet from before it kept one job per key for calls under way at once.
      const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet", oneJobPerKey: () => false }, { sessionId: "chat-1" });
      const args = tool === "market_hire" ? { service: SERVICE.listing, request: "A haiku." } : { request: "Translate this note.", reward_usd: 2 };
      const call = { name: tool, arguments: args, _meta: { "agenccode/toolUseId": "lost-slow" } };
      wallet.lose(true);
      const lost = await client.callTool(call);
      expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
      expect(textOf(lost)).toMatchObject({ ok: false, outcome: "unknown" });
      wallet.lose(false);
      // Long after, the call comes again: nothing is sent, and it never says nothing changed.
      const record = book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "lost-slow")!))!;
      book.put(record, { sentAt: (record.sentAt ?? 0) - 100_000 });
      for (let round = 0; round < 2; round += 1) {
        const again = await client.callTool(call);
        expect(again.isError).toBe(true);
        expect(again._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
        expect(textOf(again)).toEqual({ ok: false, outcome: "unknown",
          message: "Market did not say whether this went through. Call market_status to see your jobs before you hire or post anew." });
      }
      expect([...wallet.hires(), ...wallet.posts()]).toHaveLength(1);
      expect(book.get(record.key)?.state).toBe("final");
    }
  });

  it("reads a hire that waited for the user again when the call is asked again, and never repeats that nothing was spent", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "approve-1" } };
    const waiting = textOf(await client.callTool(call));
    expect(String(waiting.message)).toContain("nothing is spent before their yes");
    // The user says yes in Market; the call is asked again.
    wallet.approveAll();
    const after = textOf(await client.callTool(call));
    expect(String(after.message)).not.toMatch(/Nothing has been spent|nothing is spent before their yes/);
    expect((after.job as { status: string }).status).toBe("starting");
    expect(wallet.hires()).toHaveLength(1);
    expect(wallet.jobCount()).toBe(1);
  });

  it("keeps a settled answer across a restart, and sends nothing once the chat's connection is gone", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    const wallet = keyedWallet({ refuse: "That service costs $0.30, which is above the limit given." });
    const call = { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "post-x" } };
    const before = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await before.callTool(call))).toEqual({ ok: false, message: "That service costs $0.30, which is above the limit given." });
    // Desktop starts again, and the chat's call comes again: the same answer from the record, nothing sent again.
    const after = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await after.callTool(call))).toEqual({ ok: false, message: "That service costs $0.30, which is above the limit given." });
    expect(wallet.posts()).toHaveLength(1);
    // A chat whose connection to Market was closed sends nothing.
    const closed = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "mainnet" }, { bindingValid: () => false, sessionId: "chat-2" });
    const refused = await closed.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "closed-1" } });
    expect(textOf(refused)).toEqual({ ok: false, message: "This agent's connection to Market was closed, so nothing was sent." });
    expect(wallet.hires()).toEqual([]);
  });

  it("keeps two chats' calls apart when their call ids repeat, as call_0 does, and a reused id asking for something else", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const host: MarketToolHost = { ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" };
    // Two chats on a model that names every session's first call "call_0", asking for the same thing.
    const one = await session(host, { sessionId: "chat-1" });
    const two = await session(host, { sessionId: "chat-2" });
    const args = { service: SERVICE.listing, request: "A haiku." };
    const hire = { name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call_0" } };
    const jobOf = (result: unknown) => (textOf(result).job as { job_id: string }).job_id;
    expect(jobOf(await one.callTool(hire))).toBe("job_1");
    expect(jobOf(await two.callTool(hire))).toBe("job_2");
    expect(wallet.hires()[0]!.idempotencyKey).not.toBe(wallet.hires()[1]!.idempotencyKey);
    // Each chat's call delivered again is still its own one job.
    expect(jobOf(await two.callTool(hire))).toBe("job_2");
    expect(jobOf(await one.callTool(hire))).toBe("job_1");
    expect(wallet.jobCount()).toBe(2);
    // Kept as two calls, one per chat.
    expect(book.get(callKey("mainnet", "agent_1", callIdentity("chat-1", "call_0")!))?.state).toBe("sent");
    expect(book.get(callKey("mainnet", "agent_1", callIdentity("chat-2", "call_0")!))?.state).toBe("sent");
    // The same for requests posted for anyone to take.
    const post = { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "call_1" } };
    expect(jobOf(await one.callTool(post))).toBe("job_3");
    expect(jobOf(await two.callTool(post))).toBe("job_4");
    expect(jobOf(await two.callTool(post))).toBe("job_4");
    expect(wallet.jobCount()).toBe(4);
  });

  it("refuses a call that reuses another's id in the chat to ask for something else, and takes the same call written two ways as one", async () => {
    const wallet = keyedWallet();
    const book = new MarketCallBook(null);
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const jobOf = (result: unknown) => (textOf(result).job as { job_id: string }).job_id;
    const hire = (args: Record<string, unknown>) => ({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call_0" } });
    expect(jobOf(await client.callTool(hire({ service: SERVICE.listing, request: "A haiku." })))).toBe("job_1");
    // Written another way, with the defaults spelled out and the words trimmed: the same call.
    expect(jobOf(await client.callTool(hire({ request: "  A haiku. ", acceptance: [], service: SERVICE.listing })))).toBe("job_1");
    // A later turn of the same chat names its call call_0 again for another hire: refused, nothing sent.
    const reused = await client.callTool(hire({ service: SERVICE.listing, request: "A limerick." }));
    expect(reused.isError).toBe(true);
    expect(textOf(reused)).toEqual({ ok: false,
      message: "Another request in this chat already used this call's id, so nothing was sent. Hire or post it from Market, or in a new chat." });
    expect((reused._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
    // And for another tool: a request posted with the same id is refused too.
    expect(textOf(await client.callTool({ name: "market_post", arguments: { request: "A haiku.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "call_0" } })).message)
      .toContain("already used this call's id");
    expect(wallet.jobCount()).toBe(1);
    // Two deliveries at once that ask differently are two calls: one runs, the other is refused.
    const release = wallet.hold();
    const first = client.callTool({ ...hire({ service: SERVICE.listing, request: "A sonnet." }), _meta: { "agenccode/toolUseId": "call_9" } });
    const second = client.callTool({ ...hire({ service: SERVICE.listing, request: "An ode." }), _meta: { "agenccode/toolUseId": "call_9" } });
    expect(textOf(await second).message).toContain("already used this call's id");
    release();
    expect(jobOf(await first)).toBe("job_2");
    expect(wallet.jobCount()).toBe(2);
    // What a hire or a request asks, normalized: the defaults count, the order does not.
    expect(spendAsk("market_hire", { service: " x ", request: "r" })).toBe(spendAsk("market_hire", { request: "r", service: "x", acceptance: [] }));
    expect(spendAsk("market_hire", { service: "x", request: "r", acceptance: [" check  one "] })).toBe(spendAsk("market_hire", { service: "x", request: "r", acceptance: ["check one"] }));
    expect(spendAsk("market_post", { request: "r", reward_usd: 2 })).toBe(spendAsk("market_post", { request: "r", reward_usd: 2.001, deadline_days: 7, acceptance: null }));
    expect(spendAsk("market_post", { request: "r", reward_usd: 2 })).not.toBe(spendAsk("market_post", { request: "r", reward_usd: 2, deadline_days: 3 }));
    expect(spendAsk("market_hire", { service: "x", request: "r" })).not.toBe(spendAsk("market_post", { service: "x", request: "r" }));
    const original = { request: "r", reward_usd: 2 };
    const initial = spendAsk("market_post", original);
    expect(spendAsk("market_post", { ...original, min_reputation: 0, required_capabilities: "1" })).toBe(initial);
    for (const change of [{ contest_entries: 3 }, { min_reputation: 1 }, { required_capabilities: "2" }, { deadline: 1893456007 }, { review_window_secs: 17 }]) {
      expect(spendAsk("market_post", { ...original, ...change })).not.toBe(initial);
    }
  });

  it("sends nothing from a chat while the record of calls cannot be read, or when this call cannot be written down", async () => {
    expect(BOOK_UNREADABLE).toContain("put back a readable copy of that file, or move it out of the folder to start a new record");
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    writeFileSync(file, "{ damaged");
    const wallet = keyedWallet();
    const host: MarketToolHost = { ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" };
    const client = await session(host, { sessionId: "chat-1" });
    for (const call of [
      { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c1" } },
      { name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": "c2" } },
    ]) {
      // Whether this call went out before is not known: unknown, never "changed nothing".
      const refused = await client.callTool(call);
      expect(textOf(refused)).toEqual({ ok: false, outcome: "unknown", message: BOOK_UNREADABLE });
      expect(refused._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    }
    expect(wallet.jobCount()).toBe(0);
    // Reset by the person: the next call goes.
    rmSync(file);
    expect((textOf(await client.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c3" } })).job as { job_id: string }).job_id).toBe("job_1");
    // A record that cannot be written: nothing goes.
    writeFileSync(join(folder, "a-file"), "x");
    const unwritable = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(join(folder, "a-file", "market-calls.json")), callScope: () => "mainnet" }, { sessionId: "chat-1" });
    expect(textOf(await unwritable.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c4" } })))
      .toEqual({ ok: false, message: NOT_SAVED });
    // A record that is full: nothing goes either.
    const full = new MarketCallBook(null, undefined, { maxRecords: 1 });
    const fullClient = await session({ ...walletWith(wallet.call), calls: full, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    await fullClient.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c5" } });
    expect(textOf(await fullClient.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "c6" } })))
      .toEqual({ ok: false, message: BOOK_FULL });
    expect(wallet.jobCount()).toBe(2);
  });

  it("knows a call long after its answer is gone, and sends nothing for it again", async () => {
    let now = Date.now();
    const wallet = keyedWallet({ refuse: "That service costs $0.30, which is above the limit given." });
    const book = new MarketCallBook(null, undefined, { now: () => now });
    const client = await session({ ...walletWith(wallet.call), calls: book, callScope: () => "mainnet" }, { sessionId: "chat-1" });
    const call = (id: string) => ({ name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 }, _meta: { "agenccode/toolUseId": id } });
    await client.callTool(call("first"));
    // A hundred and one calls later the first one's answer is compacted away, but not the call.
    for (let index = 0; index < 101; index += 1) {
      now += 1;
      await client.callTool(call(`later-${index}`));
    }
    const posts = wallet.posts().length;
    const replay = await client.callTool(call("first"));
    expect(textOf(replay)).toEqual({ ok: false, outcome: "unknown",
      message: "This call was answered before, and its answer is no longer kept, so nothing was sent again. Call market_status to see your jobs." });
    expect(replay._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    expect(wallet.posts()).toHaveLength(posts);
  });

  it("never sends an unkeyed purchase when nothing names its chat: an anonymous slot or the harness's operation_id", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-tool-calls-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "market-calls.json");
    const wallet = keyedWallet();
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(file), callScope: () => "mainnet" });
    const hire = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." }, _meta: { "agenccode/toolUseId": "call_0" } };
    await client.callTool(hire);
    // A retry with no ID is the same purchase, never a second one.
    await client.callTool(hire);
    expect(wallet.jobCount()).toBe(1);
    // Different terms with no ID are another purchase, under a key Desktop makes from them (rt5 bug 3).
    const other = textOf(await client.callTool({ name: "market_hire", arguments: { service: SERVICE.listing, request: "A sonnet." } }));
    expect(other.ok).toBe(true);
    expect(wallet.jobCount()).toBe(2);
    // A separate purchase names its own operation ID, and a retry with it is the same job.
    const separate = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A sonnet.", operation_id: "6f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70" } };
    await client.callTool(separate);
    await client.callTool(separate);
    await client.callTool({ name: "market_post", arguments: { request: "Translate this note.", reward_usd: 2 } });
    expect(wallet.jobCount()).toBe(4);
    for (const input of [...wallet.hires(), ...wallet.posts()]) expect(input).toHaveProperty("idempotencyKey");
    expect(existsSync(file)).toBe(true);
  });

  it("keys an installed outside agent's hire in its purchase journal, so a reconnect after a lost reply returns the first job", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-installed-"));
    closers.push(async () => rmSync(folder, { recursive: true, force: true }));
    const wallet = keyedWallet();
    const calls = new MarketCallBook(join(folder, "market-calls.json"));
    // The wallet makes the job, then its reply is lost.
    let dropHire = true;
    const call = async (method: string, params: unknown) => {
      const answer = await wallet.call(method, params);
      if (method === "market.hire" && dropHire) { dropHire = false; throw new WalletClientError("NETWORK", "The wallet service closed the connection."); }
      return answer;
    };
    const installation = { id: "install-1", project: "shared", journal: join(folder, "market-purchase-intents") };
    // Each connection is its own binding and tool server, as a new bridge process gets.
    const connect = async () => {
      const server = new McpServer({ name: "agenc-desktop-control", version: "1.0.0" });
      installDesktopSchemaBoundary(server);
      registerMarketTools(server, { ...walletWith(call), calls, callScope: () => "mainnet" }, null, { installation, standingConnection: () => true });
      const client = new Client({ name: "outside", version: "1.0.0" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      closers.push(() => client.close(), () => server.close());
      return client;
    };
    // No Core call metadata and no operation_id.
    const hire = { name: "market_hire", arguments: { service: SERVICE.listing, request: "A haiku." } };
    const first = await connect();
    expect((await first.callTool(hire)).isError).toBe(true);
    expect(wallet.jobCount()).toBe(1);
    expect(readdirSync(installation.journal).some((name) => name.startsWith("id-"))).toBe(true);
    const again = textOf(await (await connect()).callTool(hire));
    expect(again).toMatchObject({ ok: true, job: { job_id: "job_1" }, operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(wallet.jobCount()).toBe(1);
    expect(new Set(wallet.hires().map((input) => input.idempotencyKey))).toEqual(new Set([again.operation_id]));
  });

  it("hands the wallet the chat's call so a repeated call cannot hire twice", async () => {
    const seen: unknown[] = [];
    const client = await session(
      walletWith(async (method, params) => {
        seen.push([method, params]);
        throw new WalletClientError("NOT_AVAILABLE", "stop here");
      }),
      { sessionId: "chat-1" },
    );
    const args = { service: SERVICE.listing, request: "A haiku." };
    await client.callTool({ name: "market_hire", arguments: args, _meta: { "agenccode/toolUseId": "call-7" } });
    expect(seen).toEqual([
      ["market.hire", { agentId: "agent_1", listing: SERVICE.listing, request: "A haiku.", idempotencyKey: "chat:chat-1:call-7" }],
    ]);
  });

  it("posts a request as the agent, in cents, once per call", async () => {
    const seen: unknown[] = [];
    const client = await session(
      walletWith(async (method, params) => {
        seen.push([method, params]);
        throw new WalletClientError("NOT_ENOUGH_MONEY", "There was not enough money to post the request. Nothing was spent.");
      }),
      { sessionId: "chat-1" },
    );
    const args = { request: "A haiku about rain.", reward_usd: 0.3, deadline: 1893456007, review_window_secs: 17, min_reputation: 4300, required_capabilities: "9223372036854775808", acceptance: ["Three lines"] };
    const result = await client.callTool({ name: "market_post", arguments: args, _meta: { "agenccode/toolUseId": "call-8" } });
    expect(seen).toEqual([
      ["market.post", { agentId: "agent_1", request: "A haiku about rain.", reward: { usdCents: 30 }, deadline: 1893456007, reviewWindowSecs: 17, minReputation: 4300, requiredCapabilities: "9223372036854775808", acceptance: ["Three lines"], idempotencyKey: "chat:chat-1:call-8" }],
    ]);
    // Refused by the wallet before anything moved: Core is told so.
    expect(result.isError).toBe(true);
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
    // A missing reward never reaches the wallet.
    const before = seen.length;
    const refused = await client.callTool({ name: "market_post", arguments: { request: "A haiku." } });
    expect(refused.isError).toBe(true);
    expect(seen.length).toBe(before);
  });

  it("says so plainly when the wallet is not running", async () => {
    const client = await session({
      agentConnection: async () => {
        throw new WalletClientError("NOT_AVAILABLE", "Market is not set up on this computer yet. Open Market in the sidebar.");
      },
    });
    const result = await client.callTool({ name: "market_status", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result).message).toMatch(/Open Market in the sidebar/);
    const balance = await client.callTool({ name: "market_balance", arguments: {}, _meta: { "agenccode/toolUseId": "b0" } });
    expect(balance.isError).toBe(true);
    expect(textOf(balance).message).toMatch(/Open Market in the sidebar/);
    expect((balance._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });
});

function job(id: string, status: JobStatus, cents: number | null, role: JobView["role"] = "buying"): JobView {
  return {
    id, role, kind: "hire", agentId: "agent_1", title: `Job ${id}`, request: "A haiku.", acceptance: [],
    price: { lamports: String((cents ?? 7) * 100_000), usdCents: cents }, status, statusText: status,
    createdAt: 1, updatedAt: 1, task: null, listing: null, provider: null, result: null,
    autoApproveAt: null, autoRefundAt: null, reviewEndsAt: null, turnDown: null, canDispute: false,
    canApprove: false, canAskChanges: false, canRefund: false, canRate: false, rating: null, ratingCost: null,
    turnDownRecorded: false, firstRecordCost: null, receiptUrl: null, error: null,
  };
}

describe("market_balance", () => {
  it("reads only the agent's own jobs, in dollars, and sends the user to Market for the balance", async () => {
    const calls: Array<[string, unknown]> = [];
    const client = await session(
      walletWith(async (method, params) => {
        calls.push([method, params]);
        return { jobs: [
          job("a", "working", 20), job("b", "delivered", 135), job("c", "needs_approval", 300),
          job("d", "paid", 50), job("e", "refunded", 40), job("f", "in_review", 5),
        ] };
      }),
    );
    const result = await client.callTool({ name: "market_balance", arguments: {} });
    expect(result.isError).toBeFalsy();
    // One read on the agent's own connection, a page that is the last: no owner request, nothing else.
    expect(calls).toEqual([["jobs.list", { agentId: "agent_1", role: "buying", limit: 50 }]]);
    const body = textOf(result);
    expect(body).toMatchObject({
      ok: true,
      held_in_jobs: "$1.60",
      jobs_holding_money: 3,
      waiting_for_the_user: 1,
      balance_shown_in: "Market in the sidebar, on Home",
    });
    expect(body.message).toBe(
      "This chat's agent has $1.60 held in 3 jobs that are not finished, and 1 hire or request needs the user's yes in Market. " +
      "The user's balance, and this agent's own money and what it may still spend today, are shown in Market in the sidebar, on Home. " +
      "These tools cannot read those figures: tell the user where to see them, and never guess one.",
    );
    // In the person's words: dollars, never lamports, SOL, signatures or network names, and no long dash.
    expect(JSON.stringify(body)).not.toMatch(/lamport|\bSOL\b|signature|mainnet|devnet|solana|\u2014/i);
  });

  it("says there is nothing held, and never makes up a figure it has no dollar price for", async () => {
    const none = await session(walletWith(async () => ({ jobs: [job("p", "paid", 50)] })));
    const empty = textOf(await none.callTool({ name: "market_balance", arguments: {} }));
    expect(empty).toMatchObject({ ok: true, held_in_jobs: "$0.00", jobs_holding_money: 0, waiting_for_the_user: 0 });
    expect(empty.message).toMatch(/^This chat's agent has no money held in jobs, and nothing needs the user's yes\./);

    const one = await session(walletWith(async () => ({ jobs: [job("o", "waiting", 25), job("q", "needs_approval", 90), job("r", "needs_approval", 10)] })));
    const single = textOf(await one.callTool({ name: "market_balance", arguments: {} }));
    expect(single.message).toMatch(/^This chat's agent has \$0\.25 held in 1 job that is not finished, and 2 hires or requests need the user's yes in Market\./);

    const unpriced = await session(walletWith(async () => ({ jobs: [job("x", "working", null), job("y", "waiting", 30)] })));
    const unknown = textOf(await unpriced.callTool({ name: "market_balance", arguments: {} }));
    expect(unknown).toMatchObject({ ok: true, held_in_jobs: null, jobs_holding_money: 2 });
    expect(unknown.message).toMatch(/money held in 2 jobs that are not finished \(Market shows how much\)/);
    expect(JSON.stringify(unknown)).not.toMatch(/SOL|lamport/);
  });

  it("passes a wallet refusal on as having changed nothing", async () => {
    const client = await session(
      walletWith(async () => {
        throw new WalletClientError("NETWORK", "Market could not reach the network. Try again in a moment.");
      }),
    );
    const result = await client.callTool({ name: "market_balance", arguments: {}, _meta: { "agenccode/toolUseId": "b1" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, message: "Market could not reach the network. Try again in a moment." });
    expect((result._meta as Record<string, { disposition: string; toolName: string }>)["agenc.desktopControl.effect"]).toMatchObject({
      disposition: "confirmed_no_effect",
      toolName: "market_balance",
    });
  });

  it("lets the chat's agent manage its own services with market_offer, as the agent its connection acts for", async () => {
    const runs: Array<[string, OfferToolArgs, string | undefined, boolean | undefined]> = [];
    let bound = true;
    const offers: MarketOffersApi = {
      run: async (agentId, args, options) => {
        runs.push([agentId, args, options?.idempotencyKey, options?.stillAllowed?.()]);
        return { ok: true, outcome: "draft", message: "Saved as a draft. Nothing was spent." };
      },
    };
    const client = await session({ ...walletWith(async () => ({})), offers }, { guidanceInDescriptions: true, bindingValid: () => bound, sessionId: "chat-1" });
    const listed = (await client.listTools()).tools.find((tool) => tool.name === "market_offer")!;
    expect(listed.annotations).toMatchObject({ readOnlyHint: false });
    expect(Object.keys(listed.inputSchema.properties ?? {}).sort()).toEqual(["action", "category", "delivery_seconds", "delivery_secs", "description", "draft", "draft_id", "inputs", "max_open_jobs", "name", "operation_id", "operator", "operator_fee_bps", "outputs", "price_lamports", "price_usd", "service", "service_pin", "tags"]);
    expect(listed.description).toContain(MARKET_OFFER_TOOL.description);
    for (const said of ["public: anyone can read them", "costs a fee once that does not come back",
      "Every change needs the user's approval on its card in this chat (also in Market), and nothing is sent before it",
      "the card shows the user what the change moves from their main balance, in dollars, before they answer",
      "call market_offer with action list, which says Live, their no, or what went wrong",
      "tell the user what you asked for, its price and what it costs", MARKET_ONLY_WALLET]) {
      expect(listed.description).toContain(said);
    }
    expect(listed.description).not.toContain("—");
    expect(MARKET_TOOL_POINTER).toContain("market_offer");
    expect(MARKET_TOOL_INSTRUCTIONS).toContain("market_offer manages the services this agent offers");

    const create = { action: "create", name: "Security Code Reporter", description: "A security report on your code.", price_usd: 10 };
    const result = await client.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toEqual({ ok: true, outcome: "draft", message: "Saved as a draft. Nothing was spent." });
    // The chat's call makes it one operation; the server's binding goes with it, read at the time.
    expect(runs).toEqual([["agent_1", create, "chat-1:offer-1", true]]);
    bound = false;
    const revoked = await client.callTool({ name: "market_offer", arguments: { action: "list" } });
    expect(revoked.isError).toBe(true);
    expect(runs).toHaveLength(1);

    // An action it does not know never reaches Market.
    const unknown = await client.callTool({ name: "market_offer", arguments: { action: "sell_everything" } });
    expect(unknown.isError).toBe(true);
    expect(runs).toHaveLength(1);

    // Another chat's call with the same id is another call; a call no chat names has no key, so it is never taken for another.
    const other = await session({ ...walletWith(async () => ({})), offers }, { sessionId: "chat-2" });
    await other.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    const unnamed = await session({ ...walletWith(async () => ({})), offers });
    await unnamed.callTool({ name: "market_offer", arguments: create, _meta: { "agenccode/toolUseId": "offer-1" } });
    expect(runs[1]?.[2]).toBe("chat-2:offer-1");
    expect(runs[1]?.[2]).not.toBe(runs[0]?.[2]);
    expect(runs[2]?.[2]).toBeUndefined();

    bound = true;
    const repair = { action: "change", service: "offer_1", delivery_seconds: 1800 };
    await client.callTool({ name: "market_offer", arguments: repair, _meta: { "agenccode/toolUseId": "repair" } });
    expect(runs.at(-1)).toEqual(["agent_1", repair, "chat-1:repair", true]);
  });

  it("never claims market_offer changed nothing when Market did not say what became of a change", async () => {
    const offers: MarketOffersApi = {
      run: async (_agentId, args) => args.action === "pause"
        ? { ok: false, outcome: "unknown", message: "Market did not say whether this went through." }
        : { ok: false, outcome: "declined", message: "The user said no. Nothing was sent." },
    };
    const client = await session({ ...walletWith(async () => ({})), offers });
    const lost = await client.callTool({ name: "market_offer", arguments: { action: "pause", service: "offer_1" }, _meta: { "agenccode/toolUseId": "offer-3" } });
    expect(lost.isError).toBe(true);
    expect(lost._meta?.["agenc.desktopControl.effect"]).toBeUndefined();
    const no = await client.callTool({ name: "market_offer", arguments: { action: "retire", service: "offer_1" }, _meta: { "agenccode/toolUseId": "offer-4" } });
    expect(no.isError).toBe(true);
    expect((no._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });

  it("says market_offer cannot manage services where its host has none, and changes nothing", async () => {
    const client = await session(walletWith(async () => ({})));
    const result = await client.callTool({ name: "market_offer", arguments: { action: "list" }, _meta: { "agenccode/toolUseId": "offer-2" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toEqual({ ok: false, outcome: "refused", message: "Market cannot manage services from here." });
    expect((result._meta as Record<string, { disposition: string }>)["agenc.desktopControl.effect"]?.disposition).toBe("confirmed_no_effect");
  });
});

describe("callIdentity", () => {
  it("names a call by its chat and Core's id, never by what it asks, and names nothing without a chat or an id", () => {
    for (const [sessionId, toolUseId] of [[undefined, "call_0"], ["", "call_0"], ["chat-1", undefined], ["chat-1", ""], ["chat-1", 7]] as const) {
      expect(callIdentity(sessionId, toolUseId)).toBeNull();
    }
    expect(callIdentity("chat-1", "call_0")).toBe("chat-1:call_0");
    expect(callIdentity("chat-2", "call_0")).not.toBe(callIdentity("chat-1", "call_0"));
    // A ":" inside a part cannot make two calls read alike.
    expect(callIdentity("a:b", "c")).not.toBe(callIdentity("a", "b:c"));
    expect(callIdentity("chat-1", "functions.market_hire:0")).toBe("chat-1:functions.market_hire%3A0");
  });
});

/**
 * A pretend wallet that keeps one job per idempotency key, as the wallet does
 * (`#sameCall`): asked again with a key it knows, it gives back that job.
 */
function keyedWallet(options: { readonly needsApproval?: boolean; readonly refuse?: string } = {}) {
  const byKey = new Map<string, JobView>();
  let made = 0;
  const sent: Array<[string, Record<string, unknown>]> = [];
  const approved = new Set<string>();
  let held: Promise<void> | null = null;
  let losing = false;
  const call = async (method: string, params: unknown): Promise<unknown> => {
    const input = params as Record<string, unknown>;
    if (method === "market.hire" || method === "market.post") {
      sent.push([method, input]);
      if (options.refuse !== undefined) throw new WalletClientError("PRICE_CHANGED", options.refuse);
      const key = typeof input.idempotencyKey === "string" ? input.idempotencyKey : null;
      let found = key === null ? undefined : byKey.get(key);
      if (found === undefined) {
        made += 1;
        found = { ...job(`job_${made}`, options.needsApproval ? "needs_approval" : "starting", 20),
          kind: method === "market.post" ? "request" : "hire", request: String(input.request), listing: method === "market.hire" ? SERVICE.listing : null };
        if (key !== null) byKey.set(key, found);
      }
      if (held !== null) await held;
      if (losing) throw new WalletClientError("NETWORK", "The wallet service closed the connection.");
      const pending = found.status === "needs_approval" && !approved.has(found.id);
      return { job: found, approval: pending ? { id: `ok_${found.id}` } : null };
    }
    if (method === "jobs.callOutcome") {
      if (losing) throw new WalletClientError("NETWORK", "Connection lost.");
      const found = byKey.get(String(input.key));
      if (!found) throw new WalletClientError("NOT_FOUND", "Unknown call.");
      return { job: found, approval: null };
    }
    if (method === "approvals.wait") {
      const waiting = [...byKey.values()].find((entry) => `ok_${entry.id}` === (input as { approvalId: string }).approvalId)!;
      return { decided: false, job: waiting };
    }
    return {};
  };
  return {
    call,
    hires: () => sent.filter(([method]) => method === "market.hire").map(([, input]) => input),
    posts: () => sent.filter(([method]) => method === "market.post").map(([, input]) => input),
    jobCount: () => made,
    hold: () => {
      let release!: () => void;
      held = new Promise<void>((resolve) => { release = resolve; });
      return () => { held = null; release(); };
    },
    lose: (on: boolean) => { losing = on; },
    approveAll: () => {
      for (const entry of byKey.values()) {
        approved.add(entry.id);
        Object.assign(entry, { status: "starting", statusText: "starting" });
      }
    },
    declineAll: () => {
      for (const entry of byKey.values()) Object.assign(entry, { status: "declined", statusText: "declined" });
    },
  };
}

describe("rt5 item 5 and bug 3: the card is in this chat, and a declined post never blocks the next", () => {
  it("never sends an agent to the Market panel: descriptions, instructions and the waiting answer name the card in this chat", async () => {
    for (const guidanceInDescriptions of [false, true]) {
      const client = await session(walletWith(async () => ({})), { guidanceInDescriptions });
      for (const tool of (await client.listTools()).tools) expect(tool.description).not.toMatch(/Market panel/);
    }
    expect(MARKET_TOOL_INSTRUCTIONS).not.toMatch(/Market panel/);
    // What Desktop adds for Claude Code, Codex, OpenCode, Pi and the other CLIs, after these instructions.
    const boot = readFileSync(new URL("../outsideAgents/outsideAgentsBoot.ts", import.meta.url), "utf8");
    expect(boot).not.toMatch(/Market panel/);
    expect(boot).toContain("approves any above your limit on its card in this chat (also in Market).");
    expect(MARKET_TOOL_INSTRUCTIONS).toContain("A hire above the user's limit waits for their approval on its card in this chat (also in Market).");
    const post = (await (await session(walletWith(async () => ({})))).listTools()).tools.find(tool => tool.name === "market_post")!;
    expect(post.description).toContain("A reward above the user's limit waits for their approval on its card in this chat (also in Market).");
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const waiting = textOf(await client.callTool({ name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } }));
    expect(waiting.message).toBe("Asked the user to approve $0.20 for this request, on its card in this chat (also in Market). The card shows what happens when they answer; nothing is spent before their yes. If they ask later, market_status with this job_id says what became of it.");
  });

  it("posts a second request with other words after the first was declined, with no operation_id and no refusal", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    expect(textOf(await client.callTool(bakery)).ok).toBe(true);
    wallet.declineAll();
    const flowers = textOf(await client.callTool({ name: "market_post", arguments: { request: "One short slogan for a flower shop.", reward_usd: 0.1 } }));
    expect(flowers.ok).toBe(true);
    expect(String(flowers.message)).not.toMatch(/operation ID|operation_id/);
    expect(wallet.jobCount()).toBe(2);
    // Each kept by a key Desktop made, never one the agent had to make in a shell.
    const keys = wallet.posts().map(input => input.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(String(key)).toMatch(/^chat:anonymous:market_post:[0-9a-f]{32}$/);
  });

  it("keeps the same request sent twice as one job, and sends the same words anew once the first was declined", async () => {
    const wallet = keyedWallet({ needsApproval: true });
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    const first = textOf(await client.callTool(bakery));
    // A real duplicate send: the same job, nothing new.
    const again = textOf(await client.callTool(bakery));
    expect((again.job as { job_id: string }).job_id).toBe((first.job as { job_id: string }).job_id);
    expect(wallet.jobCount()).toBe(1);
    // Declined: the same words are a new request, not the old no.
    wallet.declineAll();
    const anew = textOf(await client.callTool(bakery));
    expect(anew.ok).toBe(true);
    expect((anew.job as { job_id: string }).job_id).not.toBe((first.job as { job_id: string }).job_id);
    expect(wallet.jobCount()).toBe(2);
    // And that new one, sent twice, is still one job.
    await client.callTool(bakery);
    expect(wallet.jobCount()).toBe(2);
  });

  it("keeps a call whose answer was lost under its key: never asked again as a new request", async () => {
    const wallet = keyedWallet();
    const client = await session({ ...walletWith(wallet.call), calls: new MarketCallBook(null), callScope: () => "sandbox" });
    const bakery = { name: "market_post", arguments: { request: "One short slogan for a bakery.", reward_usd: 0.1 } };
    wallet.lose(true);
    expect(textOf(await client.callTool(bakery))).toMatchObject({ ok: false, outcome: "unknown" });
    wallet.lose(false);
    expect(textOf(await client.callTool(bakery))).toMatchObject({ ok: false, outcome: "unknown" });
    expect(new Set(wallet.posts().map(input => input.idempotencyKey)).size).toBe(1);
    expect(wallet.jobCount()).toBe(1);
  });
});


describe("choosing work from chat", () => {
  it("explains the old service before calling any work RPC", async () => {
    const call = vi.fn(async () => ({}));
    const client = await session({ ...walletWith(call), supportsChosenWork: () => false });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).message).toMatch(/updated wallet/);
    expect(call).not.toHaveBeenCalled();
  });

  it("uses the bound worker and asks Market to approve every action", async () => {
    const calls: [string, unknown][] = [];
    const job = { task: SERVICE.listing, title: "Write a line", reward: usd(50), payout: usd(48), deposit: usd(5),
      deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      return method === "work.list" ? { jobs: [job], held: null, next: null } : { id: "quoted", job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: 1800000000000 };
    }));
    const list = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(list.jobs).toMatchObject([{ reward: "$0.50", deposit_at_risk: "$0.05" }]);
    for (const action of ["claim", "submit", "release"]) {
      const answer = await client.callTool({ name: "market_work", arguments: { action, task: SERVICE.listing } });
      // A give-back card is drawn in the chat that asked, as a claim's is (QA 0.1.21); its answer names Waiting for you too.
      expect(textOf(answer).message).toMatch(action === "release" ? /Its card is in this chat and under Waiting for you in Market: the person answers it in either place/ : /Its card is in this chat/);
      expect(textOf(answer).message).toMatch(/market_work with action list says/);
      expect(calls.at(-1)).toEqual(["work.quote", { agentId: "agent_1", task: SERVICE.listing, action }]);
    }
    expect(calls.map(([name]) => name)).toEqual(["work.list", "work.quote", "work.quote", "work.quote"]);
    expect((await client.callTool({ name: "market_work", arguments: { action: "submit" } })).isError).toBe(true);
    expect((await client.callTool({ name: "market_work", arguments: { action: "approve" } })).isError).toBe(true);
    expect(calls).toHaveLength(4);
  });

  // 0.1.22 F2: asked to take a job it gave back, the agent got "This job is no longer available for that action."
  it("answers a claim the wallet refuses with the wallet's own reason and whether trying again can help", async () => {
    const said = { released: ["This agent gave this job back, so it cannot take the same job again.", false],
      room: ["This job needs tools the selected room cannot use.", true] } as const;
    let refusal: keyof typeof said = "released";
    const client = await session(walletWith(async (method) => {
      if (method === "work.quote") throw new WalletClientError("NOT_ALLOWED", said[refusal][0], said[refusal][1]);
      return {};
    }));
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } })))
      .toEqual({ ok: false, message: said.released[0], retryable: false });
    refusal = "room";
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } })))
      .toEqual({ ok: false, message: said.room[0], retryable: true });
  });

  // Real test 4: the tool answered "waiting" and the agent never learned the person's answer.
  it("says on the next market_work call what became of the card the person answered", async () => {
    const { noteWorkAnswer } = await import("./workAnswers.js");
    const job = { task: SERVICE.listing, title: "Sea line", reward: usd(50), payout: usd(48), deposit: usd(5),
      deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
    const client = await session(walletWith(async (method, params) => method === "work.list" ? { jobs: [], held: null, next: null }
      : { id: "work_rt4", job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: Date.now() + 300_000 }));
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } }))).toMatchObject({ outcome: "waiting" });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards)
      .toContainEqual(expect.objectContaining({ card: "Take job: Sea line", outcome: "waiting" }));
    noteWorkAnswer({ id: "work_rt4", approve: false }, { ok: true });
    expect(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards)
      .toContainEqual({ card: "Take job: Sea line", outcome: "declined", message: "The person said no. Nothing was done." });
    expect(JSON.stringify(textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } })).your_cards ?? [])).not.toContain("Sea line");
  });

  // Found on a tester's Mac: a Claude Code chat works as its own agent, made
  // with Earns off, and only heard "Turn on Earns", so it reported no jobs.
  it("tells an agent that cannot take work yet how to set up, and where to read open tasks", async () => {
    const calls: string[] = [];
    const client = await session(walletWith(async (method) => {
      calls.push(method);
      throw new WalletClientError("NOT_ALLOWED", "Turn on Earns for this agent to choose work.");
    }));
    const answer = await client.callTool({ name: "market_work", arguments: { action: "list" } });
    expect(answer.isError).toBe(true);
    const body = textOf(answer);
    expect(body.message).toMatch(/Turn on Earns/);
    expect(body.next_step).toMatch(/market_work with action setup/);
    expect(body.next_step).toMatch(/approve/);
    expect(body.browse).toBe("market_open_tasks");
    expect(calls).toEqual(["work.list"]);
  });

  // Review 0.1.17 money 8, MAJOR 1: a page whose list was gone is page 1 of a new list; the chat drops what it had.
  it("tells the chat when a page is page 1 of a new list, and passes next as it is", async () => {
    const offsets: unknown[] = [];
    const client = await session(walletWith(async (_method, params) => {
      offsets.push((params as { offset?: number }).offset);
      return { jobs: [], held: null, next: 3 * 2 ** 20 + 10, relisted: true };
    }));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list", offset: 2 ** 20 + 10 } }));
    expect(offsets).toEqual([2 ** 20 + 10]);
    expect(body).toMatchObject({ next: 3 * 2 ** 20 + 10, relisted: true });
    expect(body.relisted_note).toMatch(/^That page's list was gone, so this is page 1 of a new list\. Drop the jobs you listed before/);
    const same = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    expect(textOf(await same.callTool({ name: "market_work", arguments: { action: "list", offset: 7 } }))).not.toHaveProperty("relisted");
  });

  // Owner real test 15 (rt15-a bug 1): at $0.09 the list was empty and the agent said there was no paid work.
  it("says how many jobs the agent's own money cannot take and what to give, never a fake list", async () => {
    const short = { jobs: 2, needs: { lamports: "10700000", usdCents: 106.7 }, add: "$1.07" };
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null, shortOfMoney: short })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.jobs).toEqual([]);
    expect(body.short_of_money).toEqual({ jobs_left_out: 2, give_at_least: "$1.07" });
    expect(body.message).toBe("2 open jobs were left out because this agent's own money cannot cover the claim deposit and rent. " +
      "This agent needs $1.07 more to take one of them. Tell the person: in Market, open this agent, and under Its money give it at least $1.07. Then list again. Nothing is taken until they approve a Take job card.");
    expect(body.message).not.toMatch(/No open job fits/);
    // One job it can take and one it cannot: the job is listed and the other is named.
    const job = await session(walletWith(async () => ({ jobs: [], held: null, next: null, eligibility: { task: "T".repeat(43), code: "funds", message: "m", retryable: false }, shortOfMoney: { ...short, jobs: 1 } })));
    expect(textOf(await job.callTool({ name: "market_work", arguments: { action: "list", task: "T".repeat(43) } })).message)
      .toMatch(/^1 open job was left out because .* to take it\./);
  });

  it("says why a list can be empty", async () => {
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.jobs).toEqual([]);
    expect(body.message).toMatch(/No open job fits this agent now/);
    expect(body.browse).toBe("market_open_tasks");
  });

  // QA 0.1.21 known item 2: a set-up agent's empty first list read "not set up"; setup then said "already set up".
  it("says an empty list's agent is set up, and never sends it to setup", async () => {
    const client = await session(walletWith(async () => ({ jobs: [], held: null, next: null })));
    const body = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(body.message).toMatch(/It is set up to take work, so do not call setup and do not tell the person it is not set up\./);
    expect(body.message).toMatch(/List again in a minute or two\.$/);
    expect(body.message).not.toMatch(/that is not set up to take work|action setup/);
  });
});

describe("market_job collection and delivery receipts (track B wiring)", () => {
  it("collects through the wallet before any room lookup and acknowledges a paying agent's bytes", async () => {
    const calls: Array<[string, unknown]> = [];
    const chunk = { manifest: "a".repeat(64), part: "text", offset: 0, total: 5, base64: Buffer.from("hello").toString("base64"), inspected: false, challenge: "nonce-1" };
    const client = await session(walletWith(async (method, params) => {
      calls.push([method, params]);
      if (method === "jobs.readDeliveryChunk") return chunk;
      if (method === "jobs.acknowledgeDeliveryChunk") return { inspected: true };
      return { text: "paid output", files: [] };
    }));
    expect(textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "collect" } }))).toMatchObject({ ok: true, exchange: { text: "paid output" } });
    expect(calls[0]).toEqual(["jobs.exchange", { jobId: "job_1", request: { action: "collect" } }]);
    const read = textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "readDeliveryChunk", part: "text", offset: 0 } }));
    expect(read).toMatchObject({ ok: true, acknowledged: true });
    const expected = createHash("sha256").update(Buffer.concat([Buffer.from("nonce-1"), Buffer.from("hello")])).digest("hex");
    expect(calls.at(-1)).toEqual(["jobs.acknowledgeDeliveryChunk", { jobId: "job_1", ack: { manifest: chunk.manifest, part: "text", offset: 0, proof: expected } }]);
  });

  it("does not acknowledge an owner read, and keeps a Market UUID message ID", async () => {
    const calls: string[] = [];
    const client = await session(walletWith(async (method) => {
      calls.push(method);
      return method === "jobs.readDeliveryChunk" ? { manifest: "a".repeat(64), part: "text", offset: 0, total: 1, base64: "YQ==", inspected: true, challenge: null } : { sent: true };
    }));
    expect(textOf(await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "readDeliveryChunk", part: "text", offset: 0 } }))).not.toHaveProperty("acknowledged");
    expect(calls).toEqual(["jobs.readDeliveryChunk"]);
    const send = await client.callTool({ name: "market_job", arguments: { jobId: "job_1", action: "send",
      message: { kind: "question", id: "4f1c2a8e-7b9d-4c3e-9a1f-2b3c4d5e6f70", parent: null, body: "Which format?" } } });
    expect(textOf(send)).toMatchObject({ ok: true });
  });
});

// Owner real test 16 (rt16-a bugs 2 and 3): a find asked for a Take card by
// itself, and after the yes the agent wrote the job's file in its own folder.
describe("market_work answers: ask before taking, and the room does the job", () => {
  const job = { task: SERVICE.listing, title: "Sea line", reward: usd(50), payout: usd(48), deposit: usd(5),
    deadline: 1800000000, reviewSeconds: 3600, releaseBy: null, futureRent: usd(2), feeReserve: usd(1) };
  const quoted = (params: unknown) => ({ id: `work_rt16_${(params as { action: string }).action}`, job, action: (params as { action: string }).action, flows: [], balances: [], charge: usd(1), dailyRemaining: usd(10), expiresAt: Date.now() + 300_000 });

  it("a list with jobs says to ask the person before any Take card; a held job is left to the room", async () => {
    const page = { jobs: [job], held: null as unknown, next: null };
    const client = await session(walletWith(async (method, params) => method === "work.list" ? page : method === "jobs.list" ? { jobs: [] } : quoted(params)));
    const found = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(found.before_taking).toMatch(/never takes a job\. Call market_work with action claim only when the user asked to take that job/);
    expect(found.held_job).toBeUndefined();
    page.jobs = []; page.held = job;
    const held = textOf(await client.callTool({ name: "market_work", arguments: { action: "list" } }));
    expect(held.before_taking).toBeUndefined();
    expect(held.held_job).toMatch(/done by the job room, not by you.*never write files, run commands or send your own result/);
  });

  it("the Take card's answer says a yes leaves the job to the room; the other cards do not", async () => {
    const client = await session(walletWith(async (method, params) => method === "jobs.list" ? { jobs: [] } : quoted(params)));
    const take = textOf(await client.callTool({ name: "market_work", arguments: { action: "claim", task: SERVICE.listing } }));
    expect(take.message).toMatch(/If they say yes: A taken job is done by the job room, not by you/);
    expect(take.message).toMatch(/Submit card/);
    const submit = textOf(await client.callTool({ name: "market_work", arguments: { action: "submit", task: SERVICE.listing } }));
    expect(submit.message).not.toMatch(/done by the job room/);
  });
});
