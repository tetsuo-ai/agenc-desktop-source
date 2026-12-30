/** Messages consent, named work, sales and receipts in two chats of the same bot and approval book. Offline samples only. */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import type { SellerOfferInput } from "../../../../vendor/agenc-wallet/protocol.js";
import { DEFAULT_SELLER_TERMS } from "../../../../vendor/agenc-wallet/seller-terms.js";
import type { WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { EarnFundingQuote, OfferView, WorkerJobView, WorkerQuote } from "../../../../vendor/agenc-wallet/types.js";
import { GUARD_CAPABILITIES, type Amount, type BotConfig, type BotPaths, type LimitsView, type ToolAnswer } from "../contract.js";
import { shortId } from "../ids.js";
import { Messages } from "../messages/desk.js";
import { Relay } from "../messages/relay.js";
import { sol, usdc } from "../money.js";
import { MESSAGES_WARNING } from "../money-policy.js";
import { module as owner } from "../owner/module.js";
import { botPaths, prepareFolders } from "../paths.js";
import { module as sell } from "../sell/module.js";
import { status } from "../status/module.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { decideInChat } from "../words.js";
import { module as work } from "../work/module.js";
import { openBackground, type Background } from "./run.js";
import type { OpenWallet } from "./wallet.js";

vi.mock("../store/key.js", () => ({
  decidedInChat: () => true, keysHere: () => ({ addresses: [], secrets: [], texts: [] }),
  readKey: () => "sample", readOwnerKey: () => "sample",
}));
vi.mock("../owner/secret.js", async original => ({
  ...await original<typeof import("../owner/secret.js")>(), ownerSecret: async () => Buffer.alloc(0),
}));

const start = Date.UTC(2026, 11, 20, 12), session = "a".repeat(16);
const config: BotConfig = { v: 1, version: "1.2.3", network: "sandbox", createdAt: start, owner: "X".repeat(44),
  ownerSalt: "0".repeat(64), agentId: "seller", bot: "B".repeat(44) };
const { agentId, bot } = config;
const task = "1".repeat(32), job = shortId("job", task), jobId = `earn_${agentId}_${task}`;
const buyer = "C".repeat(44), signature = "1".repeat(64), service = shortId("service", "birds");
const offer = { name: "Bird notes", summary: "One fact about a bird.", price_usdc: "2.00", delivery_hours: 8,
  needs: ["A bird"], gives: ["One sentence"] };
const request = "Give one fact about the Arctic tern.", delivery = "Arctic terns migrate between the polar regions.";
const hash = createHash("sha256").update(delivery).digest("hex");
const money = (n: number) => ({ lamports: String(n), usdCents: null });
const tokens = (n: number) => ({ ...money(n), mint: USDC_MINT, decimals: 6, units: String(n) });
const zero = money(0), fee = money(5_000), deposit = tokens(300_000), payout = tokens(1_900_000);
const registration = "fund-registration", publication = "fund-offer";
let paths: BotPaths, background: Background, time: number, serial: number;
const now = () => time;
type Entry = { ask: string; quote: string; costs: Amount[] };
const ledger = () => readWhole<{ entries: Entry[] }>(join(paths.home, "money-reservations.json"))?.entries ?? [];

function funding(offer?: SellerOfferInput): EarnFundingQuote {
  const listing = !!offer;
  return {
    quoteId: listing ? publication : registration, agentId, expiresAt: time + 300_000, confirmAction: true,
    ...(offer && { capacity: { proposed: offer.terms!.maxOpenJobs!, open: 0, pausing: false }, sellerTerms: offer.terms as EarnFundingQuote["sellerTerms"] }),
    offerPrice: listing ? tokens(2_000_000) : null, agentBalance: money(100_000_000),
    requiredBalance: money(listing ? 28_511_525 : 37_000_000),
    registration: listing ? zero : money(12_000_000), listings: listing ? money(2_324_375) : zero,
    checks: listing ? money(1_187_150) : zero, workingReserve: money(20_000_000), networkReserve: money(5_000_000),
    fromMain: zero, transferFee: zero, totalFromMain: zero, dailyRemaining: zero, requiresApproval: false,
    ...(listing && { proceeds: { sellerNet: payout, marketFee: tokens(100_000), operatorFee: tokens(0) } }),
    sellerFunding: {
      ...(listing && { price: tokens(2_000_000) }),
      lockedStake: listing ? zero : money(7_000_000), registrationRent: listing ? zero : money(4_800_000),
      listingRent: listing ? money(2_124_375) : zero, moderationRent: listing ? money(932_150) : zero,
      setupFees: money(listing ? 110_000 : 55_000), claimDeposits: zero, firstClaimRecordRent: money(1_000_000),
      refundableClaimRent: money(4_790_960), feeReserve: money(listing ? 14_554_040 : 14_354_040), reclaimNow: zero,
      ...(listing && { usdcDeposits: deposit, usdcAvailable: tokens(5_000_000), usdcAccountRent: zero }),
    },
  };
}

type Setup = { phase?: "working" | "open" | "absent"; service?: "live" | "paused"; direct?: boolean; registered?: boolean };
function sample({ phase = "open", service, direct = false, registered = true }: Setup) {
  const listing: OfferView = {
    id: "birds", listing: "D".repeat(44), name: offer.name, summary: offer.summary, price: tokens(2_000_000), deposit,
    listed: true, wanted: service !== "paused", status: service ?? "live", statusText: "",
    terms: { ...DEFAULT_SELLER_TERMS, inputs: offer.needs, outputs: offer.gives, deliverySecs: 28_800 },
  };
  const state = { phase: phase as typeof phase | "delivered" | "paid", registered, final: false,
    offers: service ? [listing] : [], submitFee: 5_000 };
  const terms: WorkerJobView = {
    task, title: service ? offer.name : "Arctic tern", ...(service && { listing: listing.listing! }),
    buyer, worker: bot, treasury: "treasury", request, criteria: [], brief: "", offlineBlocker: null,
    deadline: start / 1000 + 28_800, reviewSeconds: direct ? 0 : 86_400, direct, contest: false, selectionDeadline: null,
    reward: listing.price, payout, deposit, networkFee: fee, recordRent: money(1_000_000), rent: money(2_000_000),
    ledgerGrowth: money(10_000), futureRent: direct ? zero : money(2_790_960), feeReserve: money(1_000_000),
    modelBudgetCents: null, depositReturns: null, releaseBy: null, releaseWindow: null, canSubmit: false,
    canRelease: false, expiresAt: null, resultHash: null, resultBytes: null, preview: null,
  };
  const sent: { method: string; params: unknown }[] = [], unexpected: string[] = [];
  const writes: unknown[] = [], quotes: unknown[] = [], setups: unknown[] = [];
  let quotedOffer: SellerOfferInput | undefined;
  const agent = () => ({ id: agentId, address: bot, balanceKnown: true, balance: money(100_000_000),
    usdcBalance: tokens(5_000_000), held: zero, usdcHeld: tokens(0), earn: { enabled: state.registered,
      chooseOpenJobs: true, heldChosenJob: state.phase === "working", switchPending: false, offers: state.offers } });
  const held = (): WorkerJobView => ({ ...terms, request: "", canSubmit: true, canRelease: true,
    releaseBy: start / 1000 + 3600, depositReturns: true, depositDeferred: false, claimId: "claim-1",
    rent: zero, recordRent: zero, futureRent: zero, ledgerGrowth: undefined, networkFee: money(state.submitFee) });
  const view = () => ({ id: jobId, agentId, task, title: terms.title, listing: terms.listing, request, acceptance: [],
    role: "working", round: 0, status: state.phase, claimSignature: "claim", terms: { deadline: terms.deadline },
    usdcReceipts: state.phase !== "paid" ? [] : [{ signature, account: bot, payerFee: "0", usdcMovements: [
      { kind: "reward", recipient: bot, amount: payout }, { kind: "marketplace fee", recipient: "treasury", amount: tokens(100_000) },
    ] }] });
  async function reply(method: string, p: Record<string, unknown>) {
    switch (method) {
      case "overview": return { network: "sandbox", offline: false, capabilities: [...GUARD_CAPABILITIES, "attended-offers-v1"],
        backup: { upToDate: true }, main: { address: config.owner }, agents: [agent()] };
      case "owner.state": return { enrolled: true, waitUntil: null };
      case "owner.check": return { ok: true };
      case "polls.set": return {};
      case "business.status": return null;
      case "wallet.pendingTransfers": return [];
      // This home used to allow work without asking. Consent must supersede those limits.
      case "limits.mine": return {
        state: "on", endedBy: null, limits: { id: "old", setAt: start, until: start + 86_400_000,
          networkLamports: "50000000", buy: null,
          work: { jobs: 5, perJobCents: 50, totalCents: 250, minPayCents: 10, kinds: ["text", "service"] } },
        left: { ms: start + 86_400_000 - time, networkLamports: "50000000", jobs: 5, riskCents: 250, orders: 0, spendCents: 0 },
      } satisfies LimitsView;
      case "jobs.list": return { jobs: ["absent", "open"].includes(state.phase) ? [] : [view()] };
      case "jobs.get": if (p.jobId === jobId) return { job: view() }; break;
      case "work.list": {
        const open = state.phase === "open" && (!p.orders || service);
        return { next: null, jobs: open && p.task === task ? [terms] : [], held: state.phase === "working" ? held() : null,
          open: open ? [{ task, reward: terms.reward, deadline: terms.deadline, contest: false, own: !!service }] : [] };
      }
      case "work.write":
        writes.push(p);
        return { hash: createHash("sha256").update(String(p.text)).digest("hex") };
      case "work.quote": {
        quotes.push(p);
        if (p.agentId !== agentId || p.task !== task) break;
        const flows: WorkerQuote["flows"] = [{ label: "Network fee", from: bot, to: "Network", amount: p.action === "claim" ? fee : money(state.submitFee) }];
        if (p.action === "claim") flows.push(
          { label: "Claim rent", from: bot, to: "claim", amount: terms.rent },
          { label: "Worker record rent", from: bot, to: "record", amount: terms.recordRent },
          { label: "Token ledger rent", from: bot, to: "ledger", amount: terms.ledgerGrowth! },
          { label: "Claim deposit", from: bot, to: "escrow", amount: deposit });
        else {
          flows.push({ label: "Claim deposit returned or paid", from: "escrow", to: bot, amount: deposit });
          if (direct) flows.push({ label: "Worker payout", from: "escrow", to: bot, amount: payout });
          else flows.push({ label: "Submission rent", from: bot, to: "submission", amount: terms.futureRent });
        }
        const base = { agentId, flows, balances: [], expiresAt: time + 300_000, dailyRemaining: zero };
        if (p.action === "claim" && state.phase === "open")
          return { ...base, id: "claim-price", action: "claim", job: terms, charge: money(3_015_000) } satisfies WorkerQuote;
        if (p.action !== "submit" || state.phase !== "working" || p.expectedResultHash !== hash) break;
        return { ...base, id: "submit-" + state.submitFee, action: "submit",
          job: { ...held(), proposal: true, resultHash: hash, resultBytes: Buffer.byteLength(delivery), preview: delivery },
          charge: money(Number(terms.futureRent.lamports) + state.submitFee) } satisfies WorkerQuote;
      }
      case "work.quoteManual": setups.push(p); return funding();
      case "earn.quote": quotedOffer = p.offer as SellerOfferInput; return funding(quotedOffer);
      case "activity.list": return { activity: state.phase === "paid"
        ? [{ kind: "earned", agentId, jobId, amount: payout, signature, ts: time }] : [] };
      case "chain.finality": return { rows: (p.signatures as string[]).map(id => ({
        signature: id, state: id === signature && !state.final ? "confirmed" : "finalized", slot: 2, at: time,
      })) };
      case "owner.run": {
        const step = String(p.method), params = p.params as Record<string, unknown>;
        sent.push({ method: step, params });
        if (step === "work.startManual") { state.registered = true; return agent(); }
        if (step === "earn.offer") { state.offers = [listing]; return agent(); }
        if (step === "work.decide" && params.approve === true) {
          if (params.id === "claim-price" && state.phase === "open") state.phase = "working";
          else if (params.id === "submit-" + state.submitFee && state.phase === "working") state.phase = "delivered";
          else break;
          return { approved: true };
        }
        break;
      }
    }
    unexpected.push(method);
    throw Error("Unexpected sample call " + method);
  }
  const client = (role: "agent" | "owner"): WalletClient => ({
    role, agentId: role === "agent" ? agentId : null, close() {},
    call: (method, params) => reply(method, params as Record<string, unknown>) as Promise<never>,
  });
  const open: OpenWallet = async () => {
    let end!: (why: string) => void;
    const down = new Promise<string>(resolve => { end = resolve; });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
  };
  return { open, state, sent, unexpected, writes, quotes, setups, get quotedOffer() { return quotedOffer; } };
}

let market: ReturnType<typeof sample>;
const caller = { role: "connector" as const, id: 1, signal: new AbortController().signal };
beforeEach(() => {
  time = start;
  serial = 0;
  vi.spyOn(Date, "now").mockImplementation(now);
  paths = botPaths(realpathSync(mkdtempSync(join(tmpdir(), "across-"))));
  prepareFolders(paths);
  writeWhole(paths.config, JSON.stringify(config));
  mkdirSync(join(paths.home, "backups"), { mode: 0o700, recursive: true });
  const file = join(paths.home, "backups", "sample");
  writeWhole(file, "sample");
  writeWhole(join(paths.home, "backups", "last.json"), JSON.stringify({
    v: 1, owner: config.owner, file, mark: "TEST", madeAt: time, services: null, confirmedAt: null,
  }));

});
afterEach(async () => {
  await background.stop();
  vi.restoreAllMocks();
  decideInChat(false);
  rmSync(paths.home, { recursive: true, force: true });
  expect(market.unexpected).toEqual([]);
});

async function startChat(options: Setup) {
  market = sample(options);
  background = openBackground({ paths, network: config.network, version: config.version,
    modules: [status, work, sell, owner], open: market.open, now });
  await background.opened;
  expect(background.context()).toBeTruthy();
}

function tool(name: string, args: Record<string, unknown> = {}, chat = session) {
  return background.handle(caller, "tool.call", { name, args, session: chat, call: "call-" + ++serial }) as Promise<ToolAnswer>;
}

async function allowMessages() {
  const messagesChat = "d".repeat(16);
  const messages = new Messages(paths, async () => Object.assign(
    new Relay({ call: vi.fn(), stop() {} }, "a_" + "m".repeat(22), "marina", []),
    { find: async () => "a_" + "x".repeat(22), open: async () => 1, confirm: async () => "1".repeat(12) },
  ), now);
  const question = await messages.run(messagesChat, { action: "ask", name: "tomas" }, caller.signal);
  expect(question.ask).toBeTruthy();
  time += 6_000;
  const granted = await messages.run(messagesChat, { action: "allow", ask: question.ask }, caller.signal, {
    inRun: false, ready: async () => (await background.handle(caller, "money.ready", {}) as { ready: boolean }).ready,
  });
  expect(granted.text).toContain("Allowed here for @tomas");
  expect(await tool("market_status", {}, messagesChat)).toMatchObject({ ok: false, error: "off" });
  expect(await tool("market_status")).toMatchObject({ data: {
    messages: true, limits: { state: "off", limits: null }, asks: [], paid: [],
  } });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
}

function asked(reply: ToolAnswer, ...lines: string[]): string {
  expect(reply).toMatchObject({ ok: true, data: { state: "asked", ask: expect.any(String), figures: expect.any(Object) } });
  for (const line of [MESSAGES_WARNING, ...lines]) expect(reply.ok && reply.text).toContain(line);
  expect(reply.ok && reply.text).not.toMatch(/without asking|set up a routine|action (?:wait|next)\b/i);
  const id = String(reply.data!.ask);
  expect(background.context()!.asks.list("open").map(a => a.id)).toEqual([id]);
  return id;
}

function answer(ask: string, word = "yes", chat = session) {
  time += 6_000;
  return tool("market_answer", { ask, answer: word }, chat);
}

async function approveWork(ask: string, quote: string, costs: Amount[]) {
  const prior = [...market.sent], before = ledger();
  expect(await answer(ask)).toMatchObject({ ok: true, data: { state: "done", ask } });
  await answer(ask);
  await background.tick();
  expect(market.sent).toEqual([...prior, { method: "work.decide", params: { id: quote, approve: true } }]);
  expect(ledger()).toMatchObject([...before, { ask, quote, costs }]);
}

async function take() {
  const before = ledger(), prior = [...market.sent];
  const reply = await tool("market_work", { action: "take", task });
  const ask = asked(reply, task, buyer, "1.90 USDC", "0.30 USDC", "0.002 SOL", "0.00001 SOL", "0.001 SOL", "0.000005 SOL");
  expect(reply.data).toMatchObject({ figures: { together: "0.30 USDC and 0.003015 SOL" } });
  expect(market.quotes).toContainEqual({ agentId, task, action: "claim" });
  await tool("market_status", { routine: true }, "c".repeat(16));
  expect(await answer(ask)).toMatchObject({ ok: false, error: "off" });
  time += 90_000;
  await background.tick();
  expect(market.sent).toEqual(prior);
  expect(ledger()).toEqual(before);
  await approveWork(ask, "claim-price", [usdc(300_000n), sol(3_015_000n)]);
  return ask;
}

async function handInReviewed() {
  const read = await tool("market_work", { action: "read", job });
  expect(read).toMatchObject({ ok: true, data: { state: "yours", task, job, text: request } });
  const before = ledger(), prior = [...market.sent];
  const reply = await tool("market_work", { action: "deliver", job, text: delivery });
  const ask = asked(reply, buyer, "0.30 USDC", "0.000005 SOL", "0.00279096 SOL");
  expect(reply.data).toMatchObject({ figures: { together: "0.00279596 SOL" } });
  expect(reply.data?.text ?? (reply.data?.theirs as { text?: string })?.text).toBe(delivery);
  expect(market.writes).toContainEqual({ agentId, task, claimId: "claim-1", text: delivery });
  expect(market.quotes).toContainEqual({ agentId, task, action: "submit", expectedResultHash: hash });
  await background.tick();
  expect(market.sent).toEqual(prior);
  expect(ledger()).toEqual(before);
  expect(before.map(entry => entry.ask)).not.toContain(ask);
  await approveWork(ask, "submit-5000", [sol(2_795_960n)]);
  expect(await tool("market_status")).toMatchObject({ data: { asks: [], deposits: [], paid: [],
    jobs: [{ task, job, state: "with the buyer" }] } });
}

it("keeps a reviewed job in hand across consent and asks only for the delivery rent and fee", async () => {
  await startChat({ phase: "working" });
  const held = { jobs: [{ task, job, busy: true, deposit: "0.30 USDC" }], deposits: [usdc(300_000n)] };
  expect(await tool("market_status")).toMatchObject({ data: { ...held, limits: { state: "on" } } });
  await allowMessages();
  expect(await tool("market_status")).toMatchObject({ data: held });
  await handInReviewed();
});

it("shows a live service and its waiting order without allowing a routine or a standing limit to take it", async () => {
  await startChat({ service: "live", phase: "absent" });
  await allowMessages();
  const list = await tool("market_sell", { action: "list" });
  expect(list).toMatchObject({ ok: true, data: { services: [{ service, name: offer.name, state: "live", price: "2.00 USDC" }] } });
  expect(list.data).not.toHaveProperty("routines");
  expect(list.ok && list.text).toContain(offer.name);
  expect(list.ok && list.text).not.toMatch(/action (?:next|wait)|set up a routine/i);
  expect(await tool("market_wallet", { action: "limits", jobs: 1 })).toMatchObject({ ok: false, error: "off" });
  for (const action of ["next", "wait"])
    expect(await tool("market_work", { action })).toMatchObject({ ok: false, error: "off" });
  time += 180_000;
  market.state.phase = "open";
  const waiting = await tool("market_status", { routine: true });
  expect(waiting).toMatchObject({ data: { order_waits: task, asks: [], jobs: [] } });
  expect(await tool("market_work", { action: "take", task })).toMatchObject({ ok: false, error: "off" });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
});

it("asks separately to take a named order and hand it in, then reports its final payment once", async () => {
  await startChat({ service: "live" });
  await allowMessages();
  expect(await tool("market_work", { action: "list" })).toMatchObject({ data: {
    open: [{ task, title: offer.name, pays: "1.90 USDC", deposit: "0.30 USDC" }],
  } });
  await take();
  expect(await tool("market_status")).toMatchObject({ data: { deposits: [usdc(300_000n)] } });
  await handInReviewed();
  await expectPaymentOnce();
});

it("reports payment for an order handed in before Messages without a new debit", async () => {
  await startChat({ service: "live", phase: "working" });
  expect(await tool("market_status")).toMatchObject({ data: { deposits: [usdc(300_000n)] } });
  market.state.phase = "delivered";
  await background.tick();
  await allowMessages();
  expect(await tool("market_status")).toMatchObject({ data: { jobs: [{ task, state: "with the buyer" }], deposits: [] } });
  await expectPaymentOnce();
});

async function expectPaymentOnce() {
  const before = ledger(), prior = [...market.sent];
  market.state.phase = "paid";
  const pending = await tool("market_status");
  expect(pending).toMatchObject({ data: { paid: [] } });
  expect(pending.notices?.some(n => n.kind === "paid")).toBeFalsy();
  time += 60_000;
  market.state.final = true;
  await background.tick();
  const paid = await tool("market_status");
  expect(paid).toMatchObject({ data: { jobs: [], paid: [{ task, signature, title: offer.name, way: "received", amount: "1.90 USDC" }] } });
  const notices = paid.notices?.filter(n => n.kind === "paid") ?? [];
  expect(notices).toHaveLength(1);
  for (const line of ["Received: 1.90 USDC", "Price: 2.00 USDC", "AgenC fee (5%): 0.10 USDC", "Deposit back: 0.30 USDC"])
    expect(notices[0]!.text).toContain(line);
  await background.handle(caller, "notice.shown", { ids: [notices[0]!.id] });
  time += 90_000; // Outlast the temporary hold while a connector displays a notice.
  await background.tick();
  const again = await tool("market_status");
  expect(again.notices?.some(n => n.kind === "paid")).toBeFalsy();
  expect(again.data?.paid).toEqual(paid.data?.paid);
  expect(market.sent).toEqual(prior);
  expect(ledger()).toEqual(before);
}

it("keeps the direct job's delivery pending after a different chat replies or its network fee rises", async () => {
  await startChat({ direct: true });
  await allowMessages();
  const claim = await take();
  expect(await tool("market_work", { action: "read", job })).toMatchObject({ data: { state: "yours", task } });
  const first = asked(await tool("market_work", { action: "deliver", job, text: delivery }), "0.000005 SOL");
  expect(first).not.toBe(claim);
  expect(asked(await answer(first, "yes", "b".repeat(16)), "0.000005 SOL")).toEqual(first);
  expect(market.sent).toHaveLength(1);
  market.state.submitFee = 5_001;
  const fresh = asked(await answer(first), "0.000005001 SOL");
  expect(market.sent).toHaveLength(1);
  expect(ledger()).toHaveLength(1);
  await approveWork(fresh, "submit-5001", [sol(5_001n)]);
});

it("puts the quoted service on offer once without adding authority to take its orders", async () => {
  await startChat({ phase: "absent" });
  await allowMessages();
  const reply = await tool("market_sell", { action: "offer", ...offer });
  const ask = asked(reply, offer.name, "2.00 USDC", "1.90 USDC", "0.10 USDC", "0.30 USDC", "0.003166525 SOL");
  const quoted = market.quotedOffer;
  expect(quoted).toMatchObject({ name: offer.name, summary: offer.summary, setupId: ask,
    price: { mint: USDC_MINT, units: "2000000", decimals: 6 },
    terms: { inputs: offer.needs, outputs: offer.gives, deliverySecs: 28_800 } });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
  const done = await answer(ask);
  expect(done).toMatchObject({ ok: true, data: { state: "done" } });
  expect(done.ok && done.text).not.toMatch(/set up a routine|without asking|action (?:wait|next)\b/i);
  await answer(ask);
  expect(await tool("market_sell", { action: "list" })).toMatchObject({ data: {
    services: [{ name: offer.name, state: "live", price: "2.00 USDC" }], waiting: [],
  } });
  expect(market.sent).toEqual([{ method: "earn.offer", params: { agentId, offer: quoted, fundingQuoteId: publication } }]);
  expect(ledger()).toMatchObject([{ ask, quote: publication, costs: [sol(3_166_525n)] }]);
});

it("leaves a live service on offer without a debit when the person declines its pause fee", async () => {
  await startChat({ service: "live", phase: "absent" });
  await allowMessages();
  const ask = asked(await tool("market_sell", { action: "pause", service }), offer.name, "0.000055 SOL");
  expect(await answer(ask, "no")).toMatchObject({ data: { state: "declined" } });
  await answer(ask);
  await background.tick();
  expect(await tool("market_sell", { action: "list" })).toMatchObject({ data: { services: [{ service, state: "live" }] } });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
});

it("reports an already paused service without opening a question or spending", async () => {
  await startChat({ service: "paused", phase: "absent" });
  await allowMessages();
  expect(await tool("market_sell", { action: "pause", service })).toMatchObject({ ok: true, data: { service, state: "paused" } });
  expect(await tool("market_status")).toMatchObject({ data: { asks: [] } });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
});

it("registers for the requested job with a separate yes before the claim and delivery", async () => {
  await startChat({ registered: false });
  await allowMessages();
  const ask = asked(await tool("market_work", { action: "take", task }), "0.000055 SOL", "0.011855 SOL");
  expect(market.setups).toContainEqual({ agentId, task });
  expect(market.sent).toEqual([]);
  expect(ledger()).toEqual([]);
  expect(await answer(ask)).toMatchObject({ ok: true, data: { state: "done" } });
  await answer(ask);
  expect(await tool("market_status")).toMatchObject({ data: { registered: true, jobs: [], asks: [] } });
  expect(market.sent).toEqual([{ method: "work.startManual", params: { agentId, fundingQuoteId: registration } }]);
  expect(ledger()).toMatchObject([{ ask, quote: registration, costs: [sol(11_855_000n)] }]);
  expect(await take()).not.toBe(ask);
  await handInReviewed();
});
