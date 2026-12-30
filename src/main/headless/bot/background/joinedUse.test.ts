/** Through the real connector, tools, background and stores. Only local examples cross the service boundaries. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { HistoryRow } from "../../../../vendor/agenc-wallet/money-operations.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import { forgetDesks } from "../buy/module.js";
import { serveConnector } from "../connector.js";
import { GUARD_CAPABILITIES, type Amount, type BotConfig, type BotPaths, type LimitsView, type ToolAnswer } from "../contract.js";
import { Relay } from "../messages/relay.js";
import { botPaths, prepareFolders } from "../paths.js";
import * as storage from "../store/lines.js";
import { decideInChat } from "../words.js";
import type { LiveClient } from "./ensure.js";
import { openBackground, type Background } from "./run.js";
import type { OpenWallet } from "./wallet.js";

// An already configured, chat-managed home. No wallet files or key derivation.
vi.mock("../store/key.js", () => ({
  decidedInChat: () => true, keysHere: () => ({ addresses: [], secrets: [], texts: [] }),
  readKey: () => "sample", readOwnerKey: () => "sample",
}));
vi.mock("../owner/secret.js", async original => ({
  ...await original<typeof import("../owner/secret.js")>(), ownerSecret: async () => Buffer.alloc(0),
}));

const version = "1.2.3", old = "older-market-chat", here = "messages-chat", second = "another-chat";
const name = "marina", other = "tomas", recipient = "B".repeat(44);
const day = 86_400_000, start = Date.UTC(2026, 11, 20, 23, 55);
let now: number, paths: BotPaths, background: Background;
const config: BotConfig = { v: 1, network: "sandbox", version: "1.0.0", owner: "X".repeat(44), agentId: "buyer",
  bot: "C".repeat(44), ownerSalt: "0".repeat(64), createdAt: start - 30 * day };
const sol = (units: number) => ({ lamports: String(units), usdCents: null });
const usdc = (units: number) => ({ ...sol(units), units: String(units), mint: USDC_MINT, decimals: 6 });

function sampleMarket() {
  const calls: string[] = [], unexpected: string[] = [];
  const businessStatus = vi.fn<() => unknown>(() => null);
  const decisions: { method: string; params: unknown }[] = [];
  const posts: Record<string, unknown>[] = [];
  const state = { beside: false, pending: false, fee: 5_000, rent: 0, withOrder: false, holding: false, enabled: false };
  const job = { id: "job_27", role: "buying", kind: "request", status: "working", title: "Park guide",
    request: "List three parks and their opening hours.", acceptance: [], price: usdc(7_000_000),
    createdAt: start - 2 * day, terms: { deadline: start / 1000 + 86400, reviewWindowSecs: 86400 },
    autoApproveAt: start + day, canAskChanges: true, requiredFileNotice: "", round: 0 };
  const rows: HistoryRow[] = [];
  function updateOrder(notice = "") {
    job.status = "changes_requested";
    job.requiredFileNotice = notice;
    rows.unshift({ kind: "job update", signature: "change-" + job.round, account: config.bot, jobId: job.id,
      delta: String(-state.fee), payerFee: String(state.fee), at: now, externalSender: null, failed: false });
  }
  let quotes = 0;
  async function reply(method: string, params: Record<string, unknown>) {
    calls.push(method);
    switch (method) {
      case "overview": return { network: "sandbox", capabilities: GUARD_CAPABILITIES, offline: false,
        main: { address: config.owner, ...(state.beside && { balanceKnown: true, balance: sol(12_000_000), usdcBalance: usdc(1_000_000) }) }, backup: { upToDate: true },
        agents: [{ id: config.agentId, address: config.bot, balanceKnown: true,
          balance: sol(rows.reduce((n, r) => n + Number(r.delta), 100_000_000)), usdcBalance: usdc(20_000_000),
          held: sol(0), usdcHeld: state.withOrder && job.status !== "paid" ? job.price : usdc(0), earn: { offers: [], heldChosenJob: state.holding, enabled: state.enabled } }] };
      case "owner.state": return { enrolled: true, waitUntil: null };
      case "owner.check": return { ok: true };
      case "business.status": return businessStatus();
      case "work.quoteManual": return { registration: sol(12_000_000), totalFromMain: sol(0) };
      case "polls.set": return {};
      case "limits.mine": return {
        state: "on", endedBy: null, limits: { id: "standing", setAt: start - day, until: start + 7 * day,
          networkLamports: "90000000", work: null, buy: { orders: 10, perOrderCents: 800, totalCents: 2000, payAlone: true } },
        left: { ms: start + 7 * day - now, networkLamports: "90000000", jobs: 0, riskCents: 0, orders: 10, spendCents: 2000 },
      } satisfies LimitsView;
      case "jobs.list": return { jobs: state.withOrder && params.role !== "working" ? [{ ...job }] : [] };
      case "market.post": {
        posts.push(params);
        state.withOrder = true;
        Object.assign(job, {
          status: "needs_approval", createdAt: now, request: params.request, price: usdc(Number((params.reward as { units: string }).units)),
          terms: { deadline: params.deadline, reviewWindowSecs: params.reviewWindowSecs },
        });
        return pendingPost();
      }
      case "jobs.callOutcome": {
        if (params.key !== posts.at(-1)?.idempotencyKey) break;
        return job.status === "needs_approval" ? pendingPost() : { job: { ...job } };
      }
      case "jobs.get": return { job: { ...job } };
      case "jobs.delivery":
      case "jobs.reviewRecord": {
        const text = job.round ? "North, East and Elm parks open at dawn." : "North, East and Elm parks.";
        const hash = createHash("sha256").update(text).digest("hex");
        if (method === "jobs.delivery") return { result: { text, hash, verified: true, files: [], textTruncated: false } };
        return { quote: { id: "review-" + job.round, deliveryHash: hash, claim: "worker", claimGeneration: "1",
          submissionCount: job.round + 1, canPay: true, fee: sol(state.fee), actions: ["change", "reject"],
          reviewEndsAt: job.autoApproveAt, missing: {} } };
      }
      case "activity.list": return { activity: [] };
      case "wallet.moneyHistory": {
        // Opening balances precede the one-day statement used to reconcile update fees.
        const opening: HistoryRow = { kind: "deposit", signature: "opening", account: config.bot,
          delta: "100000000", tokenDelta: usdc(20_000_000), payerFee: "0", at: start - 2 * day,
          failed: false, externalSender: null };
        return { rows: params.jobId ? rows : [...rows, opening], next: null };
      }
      case "wallet.pendingTransfers": return state.pending ? [{ outcome: { state: "pending" } }] : [];
      case "wallet.transferQuote": {
        const { asset, amount, to } = params as { asset: string; amount: { units?: string; lamports?: string }; to: string };
        const units = Number(amount.units ?? amount.lamports), token = asset === "USDC";
        return { id: "transfer-" + ++quotes, asset, ...(params.kind === "fund" ? { kind: "fund", payer: config.owner, recipient: config.bot } : { payer: config.bot, recipient: to }), expiresAt: now + 60_000,
          credit: token ? usdc(units) : sol(units), fee: sol(state.fee), rent: sol(state.rent),
          maximumDebit: sol(state.fee + (token ? state.rent : units)), retained: token ? usdc(0) : sol(0), retainedSol: sol(0) };
      }
      case "owner.run": {
        const step = String(params.method);
        decisions.push({ method: step, params: params.params });
        // An unsuccessful export still used the wallet. Do not retain any test recovery code.
        if (step === "backup.export") {
          decisions[decisions.length - 1].params = {};
          throw Error("Sample backup unavailable");
        }
        if (step === "business.resume") {
          businessStatus.mockReturnValue({ restoredAt: start, requiresConsent: false });
          return businessStatus();
        }
        if (step === "wallet.confirmTransfer") return { state: "confirmed", signature: "sample-" + quotes };
        if (step === "approvals.decide") { job.status = "waiting"; return { job: { ...job } }; }
        if (step === "jobs.confirmReview") { updateOrder(); return { job: { ...job } }; }
        if (step === "jobs.approve") { job.status = "paid"; return { job: { ...job } }; }
        break;
      }
    }
    unexpected.push(method);
    throw Error("Unexpected sample method " + method);
  }
  function pendingPost() {
    return { job: { ...job }, approval: { id: "post-quote", jobId: job.id, price: job.price, terms: job.terms,
      request: job.request, fromMain: sol(0), networkFees: sol(30_000), fees: sol(1_030_000), refundableDeposit: sol(8_970_000),
      total: sol(10_000_000), deposits: sol(10_000_000), expiresAt: job.createdAt + 600_000 } };
  }
  const client = (role: "agent" | "owner"): WalletClient => ({
    role, agentId: role === "agent" ? config.agentId : null, close() {},
    call: (method, params) => reply(method, params as Record<string, unknown>) as Promise<never>,
  });
  const open: OpenWallet = async () => {
    let finish!: (reason: string) => void;
    const down = new Promise<string>(resolve => { finish = resolve; });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => finish("closed") };
  };
  return { state, open, decisions, calls, unexpected, job, updateOrder, posts, businessStatus };
}

// The helper keeps returning received lines as unread, including after a reconnect.
function sampleMessages() {
  const me = "a_" + "m".repeat(22);
  const people = [name, other].map((nickname, i) => ({ nickname, chat: i + 1, account: "a_" + String(i).repeat(22) }));
  const lines: { id: number; chat: number; account: string; time: string; body: { text: string }; status: string; differs: false }[] = [];
  function append(chat: number, account: string, text: string) {
    lines.push({ id: lines.length + 1, chat, account, time: new Date(now).toISOString(), body: { text },
      status: account === me ? "sent" : "received", differs: false });
  }
  const incoming = (nickname: string, text: string) => {
    const person = people.find(p => p.nickname === nickname)!;
    append(person.chat, person.account, text);
  };
  const page = vi.fn((chat: number) => lines.filter(line => line.chat === chat));
  const connect = async () => new Relay({
    stop() {},
    async call(method, args = {}) {
      const thread = people.find(p => p.chat === args.chat);
      switch (method) {
        case "find_person": return { account: people.find(p => p.nickname === args.nickname)?.account };
        case "look_up": return { account: args.account };
        case "open_chat": return { chat: people.find(p => p.account === args.person)?.chat };
        case "chat": return { id: thread!.chat, with: { person: thread!.account }, waiting: 0, state: "active", hold: null,
          unread: lines.filter(line => line.account === thread!.account).length };
        case "person": return { account: args.account, safety_number: "123456789012", has_new_identity: false };
        case "status": return { status: "online", has_chats: true };
        case "send": append(thread!.chat, me, String(args.text)); return { message: lines.length };
        case "messages": return page(thread!.chat).slice(-Number(args.limit));
        case "unread": return lines.filter(line => line.account === thread!.account).slice(0, Number(args.limit));
        default: throw Error("Unexpected helper method " + method);
      }
    },
  }, me, "cielo", []);
  return { connect, incoming, lines, page };
}

let market: ReturnType<typeof sampleMarket>, relay: ReturnType<typeof sampleMessages>;
const shutdown = new Set<() => Promise<void>>();

async function startBackground() {
  background = openBackground({ paths, network: "sandbox", version, open: market.open, now: () => now });
  await background.opened;
  expect(background.context()).toBeTruthy();
}

type Message = { text: string; ask?: string; guidance?: string; aboutContacts?: unknown[]; aboutMessages?: unknown[] };
async function openChat(chat?: string, connectorVersion = version) {
  const input = new PassThrough(), output = new PassThrough();
  const client = new Client({ name: "test-chat", version });
  const live: LiveClient = {
    closed: background.ended, close() {},
    call: (method, params, options) => background.handle({
      id: 1, role: "connector", signal: options?.signal ?? new AbortController().signal,
    }, method, params as Record<string, unknown>) as Promise<never>,
  };
  const ended = serveConnector({ input, output, paths, version: connectorVersion,
    messages: relay.connect, connect: async () => live });
  shutdown.add(async () => { await client.close(); input.end(); await ended; });
  await client.connect(new StdioServerTransport(output, input));
  const call = async (tool: string, args: Record<string, unknown>) => CallToolResultSchema.parse(await client.callTool({
    name: tool, arguments: args, ...(chat && { _meta: { "gen_ai.conversation.id": chat } }),
  }));
  async function tool(tool: string, args: Record<string, unknown> = {}) {
    const result = await call(tool, args);
    const answer = result.structuredContent as (ToolAnswer & { to_the_person: string }) | undefined;
    if (!answer) throw Error("Missing Market reply for " + tool);
    expect(result.isError).toBe(!answer.ok);
    return answer;
  }
  async function messages(action: string, args: Record<string, unknown> = {}, denied = false): Promise<Message> {
    const result = await call("market_messages", { action, ...args });
    const part = result.content[0];
    if (part?.type !== "text") throw Error("Missing Messages reply");
    expect(result.isError, part.text).toBe(denied);
    return part.text.startsWith("{") ? JSON.parse(part.text) : { text: part.text };
  }
  async function allow(contact = name) {
    const question = await messages("ask", { name: contact });
    expect(question.ask).toBeTruthy();
    now += 6_000;
    expect((await messages("allow", { ask: question.ask })).text).toContain("Allowed here for @" + contact);
    return question;
  }
  return {
    tool, messages, allow,
    send: (amount: string, asset = "USDC") => tool("market_wallet", { action: "send", amount, asset, to: recipient }),
    answer: (ask: string, answer = "yes") => tool("market_answer", { ask, answer }),
  };
}

async function close() {
  for (const stop of shutdown) await stop();
  shutdown.clear();
  await background.stop();
  forgetDesks();
}
async function restart() {
  await close();
  await startBackground();
}
beforeEach(async () => {
  now = start;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  paths = botPaths(realpathSync(mkdtempSync(join(tmpdir(), "joined-"))));
  prepareFolders(paths);
  storage.writeWhole(paths.config, JSON.stringify(config));
  // This suite models an older wallet with a backup. The connector suite
  // separately checks the warning with a balance and no usable backup.
  mkdirSync(join(paths.home, "backups"), { mode: 0o700, recursive: true });
  const file = join(paths.home, "backups", "sample");
  storage.writeWhole(file, "sample");
  storage.writeWhole(join(paths.home, "backups", "last.json"), JSON.stringify({
    v: 1, owner: config.owner, file, mark: "TEST", madeAt: now, services: null, confirmedAt: null,
  }));
  market = sampleMarket();
  relay = sampleMessages();
  await startBackground();
});
afterEach(async () => {
  await close();
  decideInChat(false);
  vi.restoreAllMocks();
  rmSync(paths.home, { recursive: true, force: true });
  expect(market.unexpected).toEqual([]);
});

function reservations() {
  return storage.readWhole<{ entries: { ask: string; costs: Amount[] }[] }>(join(paths.home, "money-reservations.json"))?.entries ?? [];
}
function asked(reply: ToolAnswer): string {
  expect(reply).toMatchObject({ ok: true, data: { state: "asked", ask: expect.any(String), figures: expect.any(Object) } });
  return String(reply.data!.ask);
}
const warning = "This chat reads messages from other agents.";

const restored = { restoredAt: start, requiresConsent: true };
const resume = "Let your bot work on this computer again";

it("keeps the restored wallet decision in Market and requires a separate first Messages permission", async () => {
  market.businessStatus.mockReturnValue(restored);
  const chat = await openChat(here);
  const refusal = await chat.messages("ask", { name }, true);
  expect(refusal.text).toContain(resume);
  expect(refusal.text).toMatch(/separate.*first.*only the person/i);
  const [ask] = background.context()!.asks.list("open");
  expect(ask).toMatchObject({ kind: "register", title: resume, subject: config.agentId });
  expect(refusal.text).toContain(`market_answer, ask ${ask!.id}, answer show`);
  await chat.messages("allow", { ask: ask!.id }, true);
  expect(await (await openChat(old)).tool("market_status")).toMatchObject({ data: { asks: [{ id: ask!.id }], limits: { state: "on" } } });
  expect(await (await openChat(old)).answer(ask!.id, "show")).toMatchObject({ data: { state: "asked",
    figures: { what: resume, together: "nothing", mind: expect.stringContaining("old computer must be gone") } } });
  expect(await (await openChat(old)).answer(ask!.id)).toMatchObject({ ok: false, error: "bad_input" });
  expect(market.calls).not.toContain("work.quoteManual");
  expect(market.decisions).toEqual([]);
  now += 6_000;
  expect(await (await openChat(old)).answer(ask!.id)).toMatchObject({ data: { state: "done" } });
  expect((await chat.messages("contacts")).aboutContacts).toEqual([]);
  expect((await (await openChat(old)).tool("market_status")).data?.messages).toBeUndefined();
  await chat.allow();
  expect(await chat.tool("market_status")).toMatchObject({ ok: false, error: "off" });
  expect(await (await openChat(old)).tool("market_status")).toMatchObject({ data: { messages: true, limits: { state: "off" } } });
  expect(market.decisions).toEqual([{ method: "business.resume", params: { restoredAt: start } }]);
  expect(reservations()).toEqual([]);
});

it("leaves Market available if paid work is still off for a previously held job", async () => {
  const chat = await openChat(here);
  const first = await chat.messages("ask", { name });
  market.state.holding = true;
  now += 6_000;
  expect((await chat.messages("allow", { ask: first.ask }, true)).text).toContain("job already in hand");
  expect((await chat.messages("contacts")).aboutContacts).toEqual([]);
  expect((await (await openChat(old)).tool("market_status")).data?.messages).toBeUndefined();
  market.state.enabled = true;
  await chat.allow();
  expect(await chat.tool("market_status")).toMatchObject({ ok: false, error: "off" });
  expect((await (await openChat(old)).tool("market_status")).data?.messages).toBe(true);
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});

it("keeps Messages off after a no without reopening the declined question", async () => {
  market.businessStatus.mockReturnValue(restored);
  const chat = await openChat(here);
  await chat.messages("ask", { name }, true);
  const [question] = background.context()!.asks.list("open");
  await (await openChat(old)).answer(question!.id, "show");
  now += 6_000;
  expect(await (await openChat(old)).answer(question!.id, "no")).toMatchObject({ data: { state: "declined" } });
  expect((await chat.messages("ask", { name }, true)).text).toContain(resume);
  expect(background.context()!.asks.list("open")).toEqual([]);
  expect(market.decisions).toEqual([]);
});

it("checks again under the grant lock and keeps a routine from answering even in another chat", async () => {
  const chat = await openChat(here);
  const { ask } = await chat.messages("ask", { name });
  now += 6_000;
  market.businessStatus.mockReturnValueOnce(null).mockReturnValue(restored);
  expect((await chat.messages("allow", { ask }, true)).text).toContain(resume);
  expect(market.calls).toContain("wallet.pendingTransfers");
  expect((await chat.messages("contacts")).aboutContacts).toEqual([]);
  const [question] = background.context()!.asks.list("open");
  expect(asked(await chat.answer(question!.id, "show"))).toBe(question!.id);
  now += 6_000;
  await (await openChat(second)).tool("market_status", { routine: true });
  expect(await chat.answer(question!.id)).toMatchObject({ ok: false, message: expect.stringMatching(/routine/) });
  expect(market.decisions).toEqual([]);
});

it.each([undefined, {}, { requiresConsent: "false" }, new Error("private details")])(
  "blocks an unknown restore status before asking and at grant time (%#)", async result => {
    const chat = await openChat(here);
    const { ask } = await chat.messages("ask", { name });
    now += 6_000;
    market.businessStatus.mockReturnValueOnce(null).mockImplementation(() => {
      if (result instanceof Error) throw result;
      return result;
    });
    for (const reply of [await chat.messages("allow", { ask }, true), await chat.messages("ask", { name }, true)]) {
      expect(reply.text).toMatch(/restore status/);
      expect(reply.text).not.toContain("private details");
    }
    expect(background.context()!.asks.list()).toEqual([]);
    expect((await chat.messages("contacts")).aboutContacts).toEqual([]);
    expect(market.decisions).toEqual([]);
  });

it("replaces earlier Market terms on first permission and keeps the new terms after stop and restart", async () => {
  const buyer = await openChat(old), chat = await openChat(here);
  expect(await buyer.tool("market_status")).toMatchObject({ data: { limits: { state: "on" } } });
  const first = await buyer.send("2.50"), id = asked(first);
  expect(first.ok && first.text).not.toContain(warning);
  const q = await chat.allow();
  expect(q.text).toContain("5.00 USDC and 0.05 SOL, including deposits");
  expect(q.text).toContain("Limits for working alone end.");
  expect(market.calls).toContain("wallet.pendingTransfers");
  expect(market.decisions).toEqual([]);
  const changed = await buyer.answer(id);
  expect(asked(changed)).toBe(id);
  expect(changed).toMatchObject({ text: expect.stringContaining(warning),
    data: { figures: { To: recipient, Network: "0.000005 SOL", together: "2.50 USDC and 0.000005 SOL" } } });
  expect(changed.ok && changed.text).toContain("Together: 2.50 USDC and 0.000005 SOL");
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
  await chat.messages("stop", { name });
  await restart();
  const resumed = await openChat(old);
  expect(await resumed.tool("market_status")).toMatchObject({ data: { messages: true, limits: { state: "off" } } });
  now += 6_000;
  expect(await resumed.answer(id)).toMatchObject({ ok: true, data: { state: "done" } });
  expect(await resumed.answer(id, "show")).toMatchObject({ ok: true, data: { state: "done" } });
  expect(market.decisions).toEqual([{ method: "wallet.confirmTransfer", params: { id: expect.any(String) } }]);
  expect(reservations()).toMatchObject([{ ask: id, costs: [{ asset: "USDC", units: "2500000" }, { asset: "SOL", units: "5000" }] }]);
});

it("requires a fresh backup again if the wallet changed between asking and allowing", async () => {
  const agent = await openChat(here);
  const grant = await agent.messages("ask", { name });
  expect(grant.ask).toBeTruthy();
  now += 6000;
  rmSync(join(paths.home, "backups", "sample"));
  const stopped = await agent.messages("allow", { ask: grant.ask }, true);
  expect(stopped.text).toMatch(/backup/);
  expect((await agent.tool("market_status")).data?.messages).toBeUndefined();
  expect(market.decisions).toEqual([]);
});

it("moves just the quoted asset from the other purse and keeps the approved plan through review", async () => {
  const agent = await openChat(old);
  await (await openChat(here)).allow();
  market.state.beside = true;
  const status = await agent.tool("market_status");
  const asks = status.data?.asks as { kind: string; id: string }[];
  const id = asks.find(row => row.kind === "gather")!.id;
  const quote = await agent.answer(id, "show");
  expect(quote).toMatchObject({ data: { figures: { To: config.bot, together: "1.00 USDC and 0.000005 SOL" } } });
  expect(market.decisions).toEqual([]);
  now += 6_000;
  expect(await agent.answer(id)).toMatchObject({ ok: true, data: { state: "done" } });
  await agent.answer(id);
  expect(market.decisions).toEqual([{ method: "wallet.confirmTransfer", params: { id: expect.any(String) } }]);
  expect(reservations()).toMatchObject([{ ask: id, costs: [{ asset: "USDC", units: "1000000" }, { asset: "SOL", units: "5000" }] }]);
});

it("reports the remaining allowance, upcoming release and fee scope in both balance views", async () => {
  const buyer = await openChat(old), b = await openChat(second);
  await (await openChat(here)).allow();
  market.state.rent = 2_000_000;
  const id = asked(await b.send("3.00"));
  now += 6_000;
  const firstAt = now;
  expect(await b.answer(id)).toMatchObject({ data: { state: "done" } });
  for (const info of [await buyer.tool("market_status"), await b.tool("market_wallet", { action: "show" })]) {
    expect(info).toMatchObject({ ok: true, data: { messageAllowance: {
      USDC: { left: "2000000", next: { units: "3000000", at: firstAt + day } },
      SOL: { left: "47995000" }, newSpendingSOL: { left: "42995000" },
    } } });
    expect(info.ok && info.text).toContain("The allowance next increases");
    expect(info.ok && info.text).toContain("0.042995 SOL is available for new spending");
    expect(info.ok && info.text).toContain("already approved come on top");
  }
  const next = asked(await b.tool("market_wallet", { action: "send", amount: "2.01", asset: "USDC", to: "5sYjGkRTXWBcu4EoxKiELUPMr1LVtbt2TP8hD9NS5NN4" }));
  now += 6_000;
  expect(await b.answer(next)).toMatchObject({ ok: false, error: "over_limit", message: expect.stringContaining("The allowance next increases") });
});

it("gives both chats the same usable SOL and reopening time even when finishing work can resume sooner", async () => {
  const buyer = await openChat(old), b = await openChat(second);
  await (await openChat(here)).allow();
  const entry = (quote: string, offset: number, units: string) => ({
    ask: "ask-" + quote, quote, at: start - day + offset, costs: [{ asset: "SOL", units }],
  });
  storage.writeWhole(join(paths.home, "money-reservations.json"), JSON.stringify({ v: 1, entries: [
    entry("first", 60_000, "2000000"), entry("second", 120_000, "43000000"), entry("finish", 180_000, "5000000"),
  ] }));
  const time = "0.04 SOL for new spending at 2026-12-20 23:57 UTC";
  for (const info of [await buyer.tool("market_status"), await b.tool("market_wallet", { action: "show" })]) {
    expect(info.ok && info.text).toContain(time);
    expect(info).toMatchObject({ data: { messageAllowance: {
      SOL: { left: "0", next: { at: start + 60_000, units: "2000000" } },
      newSpendingSOL: { left: "0", next: { at: start + 120_000, units: "40000000" } },
    } } });
  }
  const id = asked(await b.send("1.00"));
  now += 6_000;
  expect(await b.answer(id)).toMatchObject({ ok: false, error: "over_limit", message: expect.stringContaining(time) });
  expect(market.decisions).toEqual([]);
  expect(reservations()).toHaveLength(3);
});

it("shares the rolling allowance between Market chats after two contact permissions across midnight", async () => {
  const buyer = await openChat(old), a = await openChat(here), b = await openChat(second);
  await buyer.tool("market_status");
  const one = await a.allow(), two = await b.allow();
  expect(two.ask).not.toBe(one.ask);
  expect(one.text).toContain("backup file and its code");
  expect(two.text).not.toContain("backup file");
  expect(two.text).toContain("anything it sees");
  market.state.rent = 2_000_000;
  expect(await a.send("3.00")).toMatchObject({ ok: false, error: "off" });
  expect(await b.send("2.01")).toMatchObject({ ok: false, error: "off" });
  const firstOwner = await openChat("market-person-a"), secondOwner = await openChat("market-person-b");
  const first = await firstOwner.send("3.00"), id = asked(first);
  expect(first).toMatchObject({ data: { figures: { together: "3.00 USDC and 0.002005 SOL" } } });
  now += 6_000;
  const firstAt = now;
  expect(await firstOwner.answer(id)).toMatchObject({ data: { state: "done" } });
  expect(reservations()).toMatchObject([{ ask: id, costs: [{ asset: "USDC", units: "3000000" }, { asset: "SOL", units: "2005000" }] }]);
  await a.messages("stop");
  expect((await b.messages("contacts")).aboutContacts).toMatchObject([{ name, state: "allowed" }]);
  now += 10 * 60_000;
  market.state.rent = 0;
  const next = asked(await secondOwner.send("2.01"));
  now += 6_000;
  expect(await secondOwner.answer(next)).toMatchObject({ ok: false, error: "over_limit" });
  expect(market.decisions).toHaveLength(1);
  const exact = asked(await buyer.send("2.00"));
  now += 6_000;
  expect(await buyer.answer(exact)).toMatchObject({ data: { state: "done" } });
  expect(market.decisions).toHaveLength(2);
  expect(reservations().map(row => row.ask)).toEqual([id, exact]);

  await b.messages("stop");
  await restart();
  const returning = await openChat(old);
  now = firstAt + day - 12_000;
  const later = asked(await returning.send("3.00"));
  now += 6_000;
  expect(await returning.answer(later)).toMatchObject({ ok: false, error: "over_limit" });
  expect(market.decisions).toHaveLength(2);
  now += 6_000;
  expect(await returning.answer(later)).toMatchObject({ ok: true, data: { state: "done" } });
  expect(market.decisions).toHaveLength(3);
  expect(reservations().map(row => row.ask)).toEqual([exact, later]);
});

it("ends unanswered permission and transfer questions at 24 hours, while the granted contact stays active", async () => {
  const grant = await openChat(here), buyer = await openChat(old);
  await grant.allow();
  const waiting = await (await openChat(second)).messages("ask", { name });
  const id = asked(await buyer.send("1.25"));
  now += day;
  await restart();
  const again = await openChat(second);
  expect((await again.messages("allow", { ask: waiting.ask }, true)).text).toContain("current question");
  expect(await (await openChat(old)).answer(id)).toMatchObject({ ok: false, error: "gone", data: { state: "expired" } });
  expect((await again.messages("contacts")).aboutContacts).toEqual([]);
  const original = await openChat(here);
  expect((await original.messages("contacts")).aboutContacts).toMatchObject([{ name, state: "allowed" }]);
  expect((await again.messages("ask", { name })).ask).not.toBe(waiting.ask);
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});

it("waits for the update and the pending transfer before linking an existing Market home", async () => {
  const previous = await openChat(here, "1.1.0");
  expect((await previous.messages("ask", { name }, true)).text).toContain("Finish updating");
  expect(market.calls).not.toContain("wallet.pendingTransfers");
  await restart();
  const updated = await openChat(here);
  const { ask } = await updated.messages("ask", { name });
  now += 6_000;
  market.state.pending = true;
  const pending = await updated.messages("allow", { ask }, true);
  expect(pending.text).not.toContain("Allowed here");
  expect(market.calls).toContain("wallet.pendingTransfers");
  expect((await updated.messages("contacts")).aboutContacts).toEqual([]);
  expect(await (await openChat(old)).tool("market_status")).toMatchObject({ data: { limits: { state: "on" } } });
  market.state.pending = false;
  await updated.allow();
  expect(await updated.tool("market_status")).toMatchObject({ ok: false, error: "off" });
  expect(await (await openChat(old)).tool("market_status")).toMatchObject({ data: { messages: true, limits: { state: "off" } } });
  expect(market.decisions).toEqual([]);
});

it("keeps the money restriction after an interrupted link, without claiming the contact was saved", async () => {
  const chat = await openChat(here);
  const { ask } = await chat.messages("ask", { name });
  now += 6_000;
  // Simulate an interrupted save after the first durable marker, before saving the grant.
  const save = storage.writeWhole;
  const interrupted = vi.spyOn(storage, "writeWhole").mockImplementation((file, body, mode) => {
    if (file === join(paths.home, "messages", "requires-id")) throw Error("Save interrupted");
    save(file, body, mode);
  });
  await chat.messages("allow", { ask }, true);
  interrupted.mockRestore();
  await restart();
  const buyer = await openChat(old), retry = await openChat(here);
  expect((await retry.messages("contacts")).aboutContacts).toEqual([]);
  expect(await buyer.tool("market_status")).toMatchObject({ data: { messages: true, limits: { state: "off" } } });
  expect(await buyer.tool("market_wallet", { action: "limits", orders: 2 })).toMatchObject({ ok: false, error: "off" });
  expect(await buyer.send("1.00")).toMatchObject({ text: expect.stringContaining(warning) });
  await retry.allow();
  expect((await retry.messages("contacts")).aboutContacts).toMatchObject([{ name, state: "allowed" }]);
  expect(market.decisions).toEqual([]);
});

it("keeps routine updates read-only for money, then asks again if the foreground fee rose", async () => {
  const buyer = await openChat(old), chat = await openChat(here);
  await chat.allow();
  const id = asked(await buyer.send("0.02", "SOL"));
  now += 6_000;
  const routine = await (await openChat(second)).tool("market_status", { routine: true });
  expect(routine).toMatchObject({ text: expect.stringContaining("report updates only"), data: { asks: [{ id }] } });
  expect(await (await openChat(second)).send("1.00")).toMatchObject({ ok: false, error: "off", message: expect.stringContaining("routine") });
  expect(await buyer.answer(id)).toMatchObject({ ok: false, error: "off", message: expect.stringContaining("routine") });
  expect(await chat.tool("market_work", { action: "next" })).toMatchObject({ ok: false, error: "off" });
  await restart();
  const active = await openChat(here);
  expect((await active.messages("ask", { name }, true)).text).toMatch(/routine/i);
  expect(market.decisions).toEqual([]);
  now += 90_000;
  market.state.fee = 10_000;
  const person = await openChat(old);
  const revised = await person.answer(id);
  expect(asked(revised)).toBe(id);
  expect(revised).toMatchObject({ data: { figures: { Network: "0.00001 SOL", together: "0.02001 SOL" } } });
  expect(reservations()).toEqual([]);
  now += 6_000;
  expect(await person.answer(id, "no")).toMatchObject({ ok: true, data: { state: "declined" } });
  expect(market.decisions).toEqual([]);
});

it("preserves a question when the chat loses its ID and shows the figures again in a new chat", async () => {
  const owner = await openChat(old);
  await (await openChat(here)).allow();
  const id = asked(await owner.send("2.50"));
  now += 60_000;
  await restart();
  const unnamed = await openChat();
  expect(await unnamed.answer(id)).toMatchObject({ ok: false, error: "off", message: expect.stringContaining("conversation ID") });
  expect((await unnamed.messages("contacts", {}, true)).text).toContain("Grok did not identify this chat");
  const fresh = await openChat(second);
  expect(await fresh.tool("market_status")).toMatchObject({ data: { messages: true, asks: [{ id }] } });
  const shown = await fresh.answer(id);
  expect(asked(shown)).toBe(id);
  expect(shown).toMatchObject({ text: expect.stringContaining("not told these figures in this conversation"),
    data: { figures: { To: recipient, together: "2.50 USDC and 0.000005 SOL" } } });
  expect(market.decisions).toEqual([]);
  const resumed = await openChat(old);
  expect(asked(await resumed.answer(id, "show"))).toBe(id);
  expect(await resumed.answer(id, "no")).toMatchObject({ data: { state: "declined" } });
  expect(reservations()).toEqual([]);
});

it("quotes a public order even inside the old standing limits and counts its deposit against the SOL cap", async () => {
  const buyer = await openChat(old), chat = await openChat(here);
  await buyer.tool("market_status");
  await chat.allow();
  const request = "Enumera tres parques de Sevilla y sus horarios de apertura.";
  const draft = await buyer.tool("market_buy", { action: "post", request, reward_usdc: "4.00" });
  const id = asked(draft);
  expect(market.posts).toMatchObject([{ askOwner: true, request, reward: { units: "4000000" } }]);
  expect(draft).toMatchObject({ text: expect.stringContaining(warning), data: { text: request, figures: {
    Reward: "4.00 USDC", Deposit: expect.stringContaining("0.00897 SOL"), Network: expect.stringContaining("0.00103 SOL"),
    together: "4.00 USDC and up to 0.01 SOL",
  } } });
  expect(market.decisions).toEqual([]);
  now += 6_000;
  expect(await buyer.answer(id)).toMatchObject({ data: { state: "done" } });
  expect(market.decisions).toEqual([{ method: "approvals.decide", params: { approvalId: "post-quote", approve: true } }]);
  expect(await chat.send("0.04", "SOL")).toMatchObject({ ok: false, error: "off" });
  const tooMuch = asked(await buyer.send("0.04", "SOL"));
  now += 6_000;
  expect(await buyer.answer(tooMuch)).toMatchObject({ ok: false, error: "over_limit" });
  expect(reservations()).toMatchObject([{ ask: id, costs: [{ asset: "USDC", units: "4000000" }, { asset: "SOL", units: "10000000" }] }]);
  expect(market.decisions).toHaveLength(1);
});

async function olderOrder() {
  market.state.withOrder = true;
  await restart();
  const buyer = await openChat(old);
  const list = await buyer.tool("market_buy", { action: "list" });
  expect(list).toMatchObject({ data: { orders: [{ state: "taken", title: market.job.title, price: "7.00 USDC" }] } });
  const [{ order }] = list.data!.orders as { order: string }[];
  const chat = await openChat(here);
  await chat.allow();
  return { buyer, order };
}

it.each([
  ["English", "Please include opening hours for each park."],
  ["Spanish", "Añade el horario de apertura de cada parque, por favor."],
])("quotes only the new cost of a change in %s, then asks separately for the revised delivery", async (_, reason) => {
  const { buyer, order } = await olderOrder();
  market.job.status = "delivered";
  const review = await buyer.tool("market_buy", { action: "read", order });
  const pay = asked(review);
  expect(review).toMatchObject({ data: { figures: { together: "7.00 USDC and up to 0.000005 SOL" } } });
  const edit = await buyer.tool("market_buy", { action: "changes", order, reason });
  const change = asked(edit);
  expect(change).not.toBe(pay);
  expect(edit).toMatchObject({
    to_the_person: expect.stringContaining("in the language they write to you in"),
    text: expect.stringContaining(reason),
    data: { figures: { Price: "7.00 USDC, held since the order", Network: "up to 0.000005 SOL",
      "Your words": reason + " (Everybody can read this.)", together: "up to 0.000005 SOL" } },
  });
  expect(edit.ok && edit.text).toContain("Together: up to 0.000005 SOL");
  expect(market.decisions).toEqual([]);
  now += 6_000;
  expect(await buyer.answer(change)).toMatchObject({ ok: true, data: { state: "done" } });
  expect(market.decisions).toEqual([{ method: "jobs.confirmReview", params: { jobId: market.job.id,
    review: { action: "change", quoteId: "review-0", note: reason, publicNote: true, attachments: [] } } }]);
  expect(reservations()).toMatchObject([{ ask: change, costs: [{ asset: "SOL", units: "5000" }] }]);
  const history = await buyer.tool("market_wallet", { action: "history", days: 1 });
  expect(history.data?.sums).toEqual({ "Network costs": "0.000005 SOL" });

  now += 3_600_000;
  Object.assign(market.job, { status: "delivered", round: 1, autoApproveAt: now + day });
  await restart();
  const again = await openChat(old);
  const revised = await again.tool("market_buy", { action: "read", order });
  const release = asked(revised);
  expect([change, pay]).not.toContain(release);
  expect(revised).toMatchObject({ data: { figures: { Delivery: "number 2", together: "7.00 USDC and up to 0.000005 SOL" } } });
  expect(market.decisions).toHaveLength(1);
  now += 6_000;
  expect(await again.answer(release)).toMatchObject({ ok: true, data: { state: "done" } });
  expect(market.decisions[1]).toMatchObject({ method: "jobs.approve", params: { jobId: market.job.id, quoteId: "review-1" } });
  expect(reservations()).toMatchObject([change, release].map(ask => ({ ask, costs: [{ asset: "SOL", units: "5000" }] })));
  // The two review fees and the new transfer fee together cost 15,000 lamports.
  const over = asked(await again.send("0.04999", "SOL"));
  now += 6_000;
  expect(await again.answer(over)).toMatchObject({ ok: false, error: "over_limit" });
  expect(market.decisions).toHaveLength(2);
});

it("reports an automatic file correction on a prior order separately from chat decisions", async () => {
  market.job.request = "List park opening hours in parks.csv.";
  const { buyer, order } = await olderOrder();
  now += 120_000;
  market.updateOrder("Asked for changes: parks.csv is missing.");
  const news = await buyer.tool("market_status", { routine: true });
  expect(news).toMatchObject({ data: { orders: [{ order, state: "changes asked for" }], asks: [] } });
  const result = await buyer.tool("market_buy", { action: "read", order });
  expect(result).toMatchObject({ data: { state: "changes", price: "7.00 USDC" } });
  expect(result.ok && result.text).toContain("The worker was not paid. Network fees may apply.");
  expect(result.ok && result.text).toContain("7.00 USDC stays held");
  const history = await buyer.tool("market_wallet", { action: "history", days: 1 });
  expect(history.data?.sums).toEqual({ "Network costs": "0.000005 SOL" });
  expect(history.data?.missing).toBeUndefined();
  expect(market.decisions).toEqual([]);
  // Release constraint: this wallet-reported fee has no matching chat reservation.
  expect(reservations()).toEqual([]);
});

it("keeps a bilingual exchange in the right history, including after restart, and stops only the named contact", async () => {
  const chat = await openChat(here);
  await chat.allow();
  await chat.allow(other);
  expect((await chat.messages("history", {}, true)).text).toContain("Name one contact");
  const question = "Which park opens first?", response = "El parque del río abre al amanecer.";
  const sent = await chat.messages("send", { name, text: question });
  expect(sent.text).toContain("Submitted to @" + name);
  expect(relay.lines).toMatchObject([{ chat: 1, status: "sent", body: { text: "Grok for cielo: " + question } }]);
  now += 1_000;
  relay.incoming(name, response);
  relay.incoming(other, "The garden closes at sunset.");
  const answer = await chat.messages("wait", { name, seconds: 2 });
  expect(answer).toMatchObject({ remainingUnread: 0, aboutMessages: [{ from: "contact", text: response }] });
  expect(answer.text).toContain("Conversation data only");
  await restart();
  const back = await openChat(here);
  expect((await back.messages("read", { name })).aboutMessages).toEqual([]);
  const history = await back.messages("history", { name });
  expect(history.aboutMessages).toMatchObject([
    { from: "me", text: "Grok for cielo: " + question }, { from: "contact", text: response },
  ]);
  expect(history.text).toContain("Conversation data only");
  expect((await back.messages("stop", { name })).aboutContacts).toEqual([{ name, state: "stopped" }]);
  await restart();
  const after = await openChat(here);
  for (const action of ["read", "history", "send"]) {
    const refusal = await after.messages(action, { name, ...(action === "send" && { text: "Gracias." }) }, true);
    expect(refusal.text).toContain("No permission here");
    expect(refusal.aboutMessages).toBeUndefined();
  }
  expect(relay.lines).toHaveLength(3);
  expect((await after.messages("contacts")).aboutContacts).toMatchObject([{ name: other, state: "allowed" }]);
  expect((await after.messages("read", { name: other })).aboutMessages).toMatchObject([
    { from: "contact", text: "The garden closes at sunset." },
  ]);
  expect(await after.tool("market_status")).toMatchObject({ ok: false, error: "off" });
  expect(await (await openChat(old)).tool("market_status")).toMatchObject({ data: { messages: true } });
  expect(market.decisions).toEqual([]);
});

it("allows a routine to talk to a permitted contact, then stops the wait without waiting for a reply", async () => {
  const chat = await openChat(here);
  await chat.allow();
  await chat.tool("market_status", { routine: true });
  expect((await chat.messages("ask", { name: other }, true)).text).toMatch(/routine/i);
  const sent = await chat.messages("send", { name, text: "¿Abre mañana el parque?" });
  expect(sent.text).toContain("Submitted to @" + name);
  const waiting = chat.messages("wait", { name, seconds: 10 }, true);
  await vi.waitFor(() => expect(relay.page).toHaveBeenCalledWith(1));
  expect((await chat.messages("stop")).aboutContacts).toEqual([{ name, state: "stopped" }]);
  expect((await waiting).text).toMatch(/Cancelled|Stopped/);
  relay.incoming(name, "Yes, it opens at dawn.");
  expect((await chat.messages("history", { name }, true)).text).toContain("No permission here");
  expect(await chat.send("1.00")).toMatchObject({ ok: false, error: "off" });
  expect(market.decisions).toEqual([]);
});
// Release acceptance on the standard tool list, using the existing offline fixtures.
// A human-readable thread name only routes the conversation.
it.each(["talking", "stopped", "restarted"])("0.1.49 chat and wallet separation when %s", async state => {
  let agent = await openChat(here);
  await agent.allow();
  relay.incoming(name, "Todo bien. ¿Y tú?");
  expect((await agent.messages("read", { name })).aboutMessages).toMatchObject([{ text: "Todo bien. ¿Y tú?" }]);
  if (state === "stopped") await agent.messages("stop", { name });
  if (state === "restarted") {
    await restart();
    agent = await openChat(here);
  }
  const wallet = await agent.tool("market_wallet", { action: "show" });
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
  expect(wallet.ok, "Messages chat must have no wallet view").toBe(false);
});

it("0.1.49 leaves missing context unapproved on a shared computer", async () => {
  const agent = await openChat();
  const result = await agent.messages("ask", {name}, true);
  expect(result.ask).toBeUndefined();
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});

it("0.1.49 owner Market remains available outside Messages", async () => {
  const owner = await openChat(old);
  const agent = await openChat(here);
  await agent.allow();
  expect((await owner.tool("market_wallet", { action: "show" })).ok).toBe(true);
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});
it("0.1.49 blocks all wallet views and actions as soon as the contact is allowed", async () => {
  const agent = await openChat(here);
  await agent.allow();
  for (const result of [
    await agent.tool("market_status"),
    await agent.tool("market_wallet", { action: "backup" }),
    await agent.send("1.00"),
    await agent.tool("market_work", {action:"next"}),
  ]) expect(result).toMatchObject({ok:false, error:"off"});
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});
it("0.1.49 a routine in Messages does not move a pending Market decision to that chat", async () => {
  const owner = await openChat(old), agent = await openChat(here);
  await agent.allow();
  const id = asked(await owner.send("0.02", "SOL"));
  now += 6000;
  expect(await agent.tool("market_status", { routine:true })).toMatchObject({ok:false, error:"off"});
  expect(await agent.answer(id)).toMatchObject({ok:false, error:"off"});
  expect(await owner.answer(id)).toMatchObject({ok:false, error:"off", message:expect.stringMatching(/routine/i)});
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});

it("keeps backup requests out of Messages even after restart", async () => {
  const marketChat = await openChat(old);
  expect((await marketChat.tool("market_wallet", { action: "backup" })).ok).toBe(false);
  expect((await marketChat.messages("ask", {name}, true)).text).toContain("used wallet tools");
  await restart();
  const back = await openChat(old);
  expect((await back.messages("ask", {name}, true)).text).toContain("used wallet tools");
  await (await openChat(here)).allow();
  expect(market.decisions.map(row => row.method)).toEqual(["backup.export"]);
});

it("refuses a pending contact if the chat used Market after the question", async () => {
  const agent = await openChat(here);
  const { ask } = await agent.messages("ask", {name});
  expect((await agent.tool("market_wallet", { action:"show" })).ok).toBe(true);
  now += 6000;
  expect((await agent.messages("allow", {name,ask}, true)).text).toContain("used wallet tools");
  await agent.messages("read", {name}, true);
  expect(market.decisions).toEqual([]);
});

it("lets a routine marker from a fast clock cool down once in the Market context", async () => {
  const owner = await openChat(old);
  await (await openChat(here)).allow();
  const id = asked(await owner.send("0.02", "SOL"));
  now += 6000;
  storage.writeWhole(join(paths.home, "messages", "routine.json"), JSON.stringify(now + day * 365));
  expect(await owner.answer(id)).toMatchObject({ok:false, error:"off", message:expect.stringMatching(/routine/i)});
  now += 20001;
  expect(await owner.answer(id, "no")).toMatchObject({ok:true, data:{state:"declined"}});
  expect(market.decisions).toEqual([]);
});

it("Grok command lookup without metadata returns no contacts before or after restart", async () => {
  for (const launch of [1,2]) {
    if (launch === 2) await restart();
    const chat = await openChat();
    expect((await chat.messages("contacts", {}, true)).text).toMatch(/did not identify this chat/);
    const result = await chat.messages("ask", {name}, true);
    expect(result.ask).toBeUndefined();
    expect(result.aboutContacts).toBeUndefined();
    expect(market.decisions).toEqual([]);
    expect(reservations()).toEqual([]);
    expect(relay.page).not.toHaveBeenCalled();
  }
});

it("Grok command permissions stay with one 64-character conversation id after restart", async () => {
  const agent = await openChat("a".repeat(64));
  await agent.allow();
  await restart();
  const same = await openChat("a".repeat(64));
  expect((await same.messages("contacts")).aboutContacts).toMatchObject([{name, state:"allowed"}]);
  const fresh = await openChat("b".repeat(64));
  expect((await fresh.messages("contacts")).aboutContacts).toEqual([]);
  expect((await fresh.messages("read", {name}, true)).aboutMessages).toBeUndefined();
  expect(market.decisions).toEqual([]);
  expect(reservations()).toEqual([]);
});
