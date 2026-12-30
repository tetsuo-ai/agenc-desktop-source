/** What an answered request says, and to whom. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, NoAnswer, type Ask, type AskHandler, type AskKind, type BotContext, type BotModule } from "../contract.js";
import { openAsks } from "../store/asks.js";
import { askDesk } from "./asks.js";

it("tells the chat how it ended, and only the screen what the person does next", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agenc-said-")), now = 1_800_000_000_000;
  const handler: AskHandler = {
    kind: "register",
    quote: async () => ({ quoteId: "q", expiresAt: now + 60_000, heading: "Register", lines: [], total: "nothing", costs: [], paidBy: "nobody", fingerprint: "f" }),
    approve: async () => ({ state: "done", outcome: "The bot is registered for paid work.", next: "You can set limits here. Then write to your bot: Find a job." }),
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
  };
  const book = openAsks(join(dir, "asks.json"), undefined, () => now);
  const desk = askDesk([{ name: "work", tools: [], asks: [handler] } as unknown as BotModule], book, async () => async () => undefined as never);
  const ctx = { paths: { home: dir }, now: () => now } as BotContext;
  const { id } = book.open({ kind: "register", subject: "a", title: "Register the bot for paid work", reason: "", by: "chat", data: null });
  await desk.quote(ctx, id);
  const { ask } = await desk.approve(ctx, id, "q", "secret");
  // The screen gets both. In the chat the bot would say "write to your bot" to the very person who writes to it.
  expect(ask).toMatchObject({ state: "done", outcome: "The bot is registered for paid work.", next: "You can set limits here. Then write to your bot: Find a job." });
  expect(desk.said(ask)).toBe('You said yes: "Register the bot for paid work". The bot is registered for paid work.');
  // Also after a new start.
  expect(openAsks(join(dir, "asks.json"), undefined, () => now).get(id)).toMatchObject({ next: "You can set limits here. Then write to your bot: Find a job." });
  rmSync(dir, { recursive: true, force: true });
});

/** One desk with a handler and a passphrase check that a test can hold up. */
function held(kind: "pay" | "register" = "pay") {
  const dir = mkdtempSync(join(tmpdir(), "agenc-held-")), now = 1_800_000_000_000;
  const said: string[] = [], sent: string[] = [];
  let open!: () => void;
  const waits = new Promise<void>(resolve => { open = resolve; });
  const gate = { secret: Promise.resolve(), step: Promise.resolve(), quote: Promise.resolve(), no: Promise.resolve(), waits, open };
  const answers = { quote: null as { gone: string } | null, settle: null as { state: "failed"; outcome: string } | null };
  const handler: AskHandler = {
    kind,
    async quote() {
      await gate.quote;
      return answers.quote ?? { quoteId: "q", expiresAt: now + 60_000, heading: "Pay", lines: [], total: "1.00 USDC", costs: [], paidBy: "bot", fingerprint: "f" };
    },
    async approve(_ctx, ask, _quote, run) { await run("jobs.approve" as never, {} as never); sent.push(ask.id); await gate.step; return { state: "done", outcome: "It is paid." }; },
    async decline() { await gate.no; return { state: "declined", outcome: "Nothing is paid now." }; },
    settle: async () => answers.settle,
  };
  const book = openAsks(join(dir, "asks.json"), ask => { const words = desk.said(ask); if (words) said.push(words); }, () => now);
  const desk = askDesk([{ name: "buy", tools: [], asks: [handler] } as unknown as BotModule], book, async () => { await gate.secret; return async () => undefined as never; });
  const ctx = { paths: { home: dir }, now: () => now } as BotContext;
  const { id } = book.open({ kind, subject: "order-1@1", title: "Pay 1.00 USDC", reason: "", by: "chat", data: null });
  return { book, desk, ctx, id, gate, answers, said, sent, end: () => rmSync(dir, { recursive: true, force: true }) };
}

it("says nothing of a question about a delivery whose time is over: what follows from that is said with the order", () => {
  const t = held(), ended = (kind: AskKind) => t.desk.said({ kind, state: "expired", title: "Haiku", outcome: "Nobody answered in time. Nothing was sent." } as Ask);
  expect((["pay", "changes", "turn_down"] as const).map(ended)).toEqual([null, null, null]);
  expect(ended("claim")).toBe('You did not answer in time: "Haiku". Nobody answered in time. Nothing was sent.');
  t.end();
});

it("sends nothing for a request that was answered or replaced while the passphrase was checked", async () => {
  for (const [what, state] of [["a no", "declined"], ["another wish", "replaced"], ["its time", "expired"]] as const) {
    const t = held();
    await t.desk.quote(t.ctx, t.id);
    t.gate.secret = t.gate.waits;
    const yes = t.desk.approve(t.ctx, t.id, "q", "secret");
    if (what === "a no") await t.desk.decline(t.ctx, t.id);
    else if (what === "another wish") t.book.open({ kind: "changes", subject: "order-1@1", title: "Ask for changes", reason: "", by: "chat", data: null, replaces: true });
    else t.book.patch(t.id, { state: "expired", outcome: "Nobody answered in time." });
    t.gate.open();
    await yes.catch(() => undefined);
    expect([what, t.sent, t.book.get(t.id)!.state]).toEqual([what, [], state]);
    t.end();
  }
});

it("sends nothing for a request whose no is still on its way to the wallet service", async () => {
  const t = held();
  await t.desk.quote(t.ctx, t.id);
  t.gate.no = t.gate.waits;
  const yes = t.desk.approve(t.ctx, t.id, "q", "secret"), no = t.desk.decline(t.ctx, t.id);
  const answer = await yes;
  t.gate.open();
  expect((await no).state).toBe("declined");
  expect([t.sent, answer.changed, t.book.get(t.id)!.state]).toEqual([[], true, "declined"]);
  expect(t.said).toEqual(['You said no: "Pay 1.00 USDC". Nothing is paid now.']);
  t.end();
});

it("looks up only what nobody is carrying out", async () => {
  const t = held("register");
  await t.desk.quote(t.ctx, t.id);
  t.gate.step = t.gate.waits;
  const yes = t.desk.approve(t.ctx, t.id, "q", "secret");
  await vi.waitFor(() => expect(t.sent).toHaveLength(1));
  // Another request is unknown, so the background part looks up what became of all of them.
  t.answers.settle = { state: "failed", outcome: "The bot is not registered yet." };
  await t.desk.settle(t.ctx);
  expect(t.book.get(t.id)!.state).toBe("approved");
  t.gate.open();
  expect((await yes).ask.state).toBe("done");
  expect(t.said).toEqual(['You said yes: "Pay 1.00 USDC". It is paid.']);
  t.end();
});

it("can be answered again when the disk was full at the moment of the yes", async () => {
  const t = held(), { patch } = t.book;
  await t.desk.quote(t.ctx, t.id);
  t.book.patch = () => { throw new Error("ENOSPC: no space left on device"); };
  await expect(t.desk.approve(t.ctx, t.id, "q", "secret")).rejects.toThrow("ENOSPC");
  t.book.patch = patch;
  expect([t.sent, t.book.get(t.id)!.state]).toEqual([[], "open"]);
  await t.desk.quote(t.ctx, t.id);
  expect((await t.desk.approve(t.ctx, t.id, "q", "secret")).ask.state).toBe("done");
  expect(t.sent).toEqual([t.id]);
  t.end();
});

it("does not call a request gone that was answered while its figures were read", async () => {
  const t = held();
  await t.desk.quote(t.ctx, t.id);
  t.gate.quote = t.gate.waits;
  t.answers.quote = { gone: "It is paid." };
  const second = t.desk.quote(t.ctx, t.id);
  await t.desk.approve(t.ctx, t.id, "q", "secret");
  t.gate.open();
  expect(await second).toMatchObject({ ask: { state: "done" }, quote: null });
  expect(t.said).toEqual(['You said yes: "Pay 1.00 USDC". It is paid.']);
  t.end();
});

/** A desk on a busy connection: each step fails as often as `fails` says, and `clock` can be moved. */
function busy(error: () => Error, patience = { figures: 400, yes: 400, again: 5 }) {
  const dir = mkdtempSync(join(tmpdir(), "agenc-busy-"));
  const clock = { now: 1_800_000_000_000 }, fails = { quote: 0, read: 0, send: 0 }, tried = { quote: 0, read: 0, send: 0 };
  const step = (name: keyof typeof fails) => { tried[name]++; if (fails[name] > 0) { fails[name]--; throw error(); } };
  const handler: AskHandler = {
    kind: "pay",
    async quote() { step("quote"); return { quoteId: "q" + tried.quote, expiresAt: clock.now + 60_000, heading: "Pay", lines: [], total: "1.00 USDC", costs: [], paidBy: "bot", fingerprint: "f" }; },
    async approve(_ctx, _ask, _quote, run) { step("read"); await run("jobs.approve" as never, {} as never); return { state: "done", outcome: "It is paid." }; },
    decline: async () => ({ state: "declined", outcome: "Nothing is paid now." }),
  };
  const book = openAsks(join(dir, "asks.json"), undefined, () => clock.now);
  const desk = askDesk([{ name: "buy", tools: [], asks: [handler] } as unknown as BotModule], book, async () => async () => { step("send"); return undefined as never; }, patience);
  const ctx = { paths: { home: dir }, now: () => clock.now } as BotContext;
  const { id } = book.open({ kind: "pay", subject: "order-1@1", title: "Pay 1.00 USDC", reason: "", by: "chat", data: null });
  return { book, desk, ctx, id, clock, fails, tried, state: () => book.get(id)!.state, end: () => rmSync(dir, { recursive: true, force: true }) };
}
const NO_ANSWERS = [
  ["no answer to a read", () => new NoAnswer("The terms of this delivery could not be read. Try again in a minute.")],
  ["a connection that is paused", () => new WalletClientError("BUSY", "The connection is paused.")],
  ["a network that cannot be reached", () => new WalletClientError("NETWORK", "The network could not be reached. Try again in a moment.")],
] as const;

it.each(NO_ANSWERS)("waits with the figures and with a yes for a free moment, and sends once (%s)", async (_what, error) => {
  const t = busy(error);
  t.fails.quote = 3; t.fails.read = 3;
  const { quote } = await t.desk.quote(t.ctx, t.id);
  expect([t.tried.quote, quote!.quoteId]).toEqual([4, "q4"]);
  expect((await t.desk.approve(t.ctx, t.id, "q4", "secret")).ask).toMatchObject({ state: "done", outcome: "It is paid." });
  expect(t.tried).toEqual({ quote: 4, read: 4, send: 1 });
  t.end();
});

it("does not try again once anything was sent", async () => {
  const t = busy(() => new WalletClientError("NETWORK", "The network could not be reached."));
  const { quote } = await t.desk.quote(t.ctx, t.id);
  t.fails.send = 1;
  expect((await t.desk.approve(t.ctx, t.id, quote!.quoteId, "secret")).ask.state).toBe("unknown");
  expect(t.tried).toEqual({ quote: 1, read: 1, send: 1 });
  t.end();
});

it("asks again when the figures ran out while the yes waited", async () => {
  const t = busy(() => new NoAnswer("The terms of this delivery could not be read."));
  const { quote } = await t.desk.quote(t.ctx, t.id);
  t.fails.read = 1_000;
  const yes = t.desk.approve(t.ctx, t.id, quote!.quoteId, "secret");
  await vi.waitFor(() => expect(t.tried.read).toBeGreaterThan(1));
  t.clock.now += 61_000;
  expect(await yes).toMatchObject({ changed: true, ask: { state: "open" }, quote: { quoteId: "q2" } });
  expect(t.tried.send).toBe(0);
  t.end();
});

it("opens the request again when no free moment comes", async () => {
  const t = busy(() => new NoAnswer("The terms of this delivery could not be read."), { figures: 40, yes: 40, again: 5 });
  const { quote } = await t.desk.quote(t.ctx, t.id);
  t.fails.read = 1_000;
  await expect(t.desk.approve(t.ctx, t.id, quote!.quoteId, "secret")).rejects.toThrow("could not be read");
  expect([t.state(), t.tried.send]).toEqual(["open", 0]);
  // The same request, a little later.
  t.fails.read = 0;
  const later = await t.desk.quote(t.ctx, t.id);
  expect((await t.desk.approve(t.ctx, t.id, later.quote!.quoteId, "secret")).ask.state).toBe("done");
  expect(t.tried.send).toBe(1);
  t.end();
});

it("says at once what stays busy for longer", async () => {
  const t = busy(() => new BotFailure("busy", "The bot has another job in hand. Look at this again when that one is handed in.", "later"));
  t.fails.quote = 1_000;
  await expect(t.desk.quote(t.ctx, t.id)).rejects.toThrow("another job in hand");
  t.fails.quote = 0;
  const { quote } = await t.desk.quote(t.ctx, t.id);
  t.fails.read = 1_000;
  await expect(t.desk.approve(t.ctx, t.id, quote!.quoteId, "secret")).rejects.toThrow("another job in hand");
  expect([t.state(), t.tried]).toEqual(["open", { quote: 2, read: 1, send: 0 }]);
  t.end();
});
