import { describe, expect, it, vi } from "vitest";
import type { BotContext, BotStatus, ToolCall } from "../contract.js";
import { CANNOT_APPROVE } from "../contract.js";
import { decideInChat, TO_DECIDE, when, WITH_BUYER } from "../words.js";
import { ROUTINE } from "../routine.js";
import { NOT_SET_UP, status, statusWords } from "./module.js";

const at = Date.UTC(2026, 11, 22, 13, 20);
const now = (change: Partial<BotStatus> = {}): BotStatus => ({
  version: "1", setup: true, ready: true, offline: false, network: "sandbox", jobs: [], orders: [], services: [], asks: [], paid: [], deposits: [], screen: false,
  purse: { usdc: "20.00 USDC", sol: "0.98 SOL", heldUsdc: "0.00 USDC", heldSol: "0 SOL", known: true },
  limits: { state: "off", endedBy: null, limits: null, left: null }, backup: { file: "/b", madeAt: 1, safe: true, older: false }, ...change,
});
const limits = (state: "on" | "ended"): BotStatus["limits"] => ({ state, endedBy: state === "ended" ? "jobs" : null,
  limits: { id: "l", setAt: 1, until: at, networkLamports: "1", work: { kinds: ["text"], jobs: 2, perJobCents: 200, totalCents: 500, minPayCents: 50 }, buy: null },
  left: { ms: 1, networkLamports: "1", jobs: 2, riskCents: 500, orders: 0, spendCents: 0 } });
const ask = { id: "ask-1", kind: "pay" as const, title: "Pay", until: at };

describe("what is going on, in words for the person in the chat", () => {
  it("names the exact service order in Messages, including a report-only routine", () => {
    const view = now({ messages: true, services: [{ service: "s1", name: "Postcards", price: "1 USDC", state: "live", text: "", waits: false, look: true }] });
    const text = statusWords(view, at, 0, "task_fixed");
    expect(text).toContain("Postcards");
    expect(text).toMatch(/task_fixed.*Ask before taking it/);
    const routine = statusWords(view, at, 0, "task_fixed", "", true);
    expect(routine).toMatch(/task_fixed.*cannot take the job/);
    expect(routine).not.toContain("action take");
    expect(statusWords(view, at, 0, null)).toContain("Could not check new orders");
  });
  it("names the buyer's delivery time separately from the review clock", () => {
    const order = { order: "order-1", title: "A logo", price: "2.00 USDC", state: "in work", until: at + 3600000, delivery: true };
    expect(statusWords(now({ orders: [order] }), at)).toContain(`delivery due ${when(order.until)}`);
    expect(statusWords(now({ orders: [{ ...order, state: TO_DECIDE, delivery: false }] }), at)).not.toContain("delivery due");
  });

  it("says to a person who decides in the chat only what matters to them, and has a delivery read before it is spoken of", () => {
    decideInChat(true, "BotsWallet");
    try {
      const order = { order: "order-1", title: "A logo", price: "2.00 USDC", state: TO_DECIDE, until: null };
      expect(statusWords(now({ orders: [order] }), at)).toMatch(/^"A logo" is delivered and not decided\. Read it before you answer, and tell the person what came: market_buy with action read and order order-1\.\n/);
      // Its price comes with that look, so it is no second thing that waits.
      const both = statusWords(now({ orders: [order], asks: [ask, { ...ask, id: "ask-2", kind: "limits", title: "Let the bot work alone" }] }), at);
      expect(both).toContain("1 request waits for a yes: Let the bot work alone (ask-2).");
      expect(both).not.toContain("ask-1");
      const purse = { usdc: "5.00 USDC", sol: "0 SOL", heldUsdc: "0.00 USDC", heldSol: "0 SOL", known: true };
      const said = statusWords(now({ purse, registered: false }), at).split("\n");
      expect(said.slice(0, 3)).toEqual(["Nothing new.", "The bot's wallet has 5.00 USDC and 0 SOL.", "Before it can work it needs about 0.06 SOL for the network. The person sends it on Solana to BotsWallet, the bot's own wallet."]);
      // The registration is a small step that comes by itself, and an empty wallet needs no backup.
      expect(said.join(" ")).not.toMatch(/may not take paid jobs|computer/);
      expect(statusWords(now({ purse: { ...purse, usdc: "0.00 USDC" }, backup: null }), at)).not.toContain("backup");
      expect(statusWords(now({ purse, backup: null }), at)).toContain("There is no backup of this wallet yet. market_wallet with action backup makes one: a file and its code, both for the person here in the chat.");
      // Whether it is safe on another device stands nowhere here, so nobody says so at every look.
      expect(statusWords(now({ purse, backup: { file: "/b", madeAt: 1, safe: false, older: false } }), at)).not.toMatch(/backup/i);
      expect(statusWords(now({ purse: { ...purse, heldUsdc: "2.00 USDC" } }), at)).toContain("Held for orders: 2.00 USDC and 0 SOL.");
      // A person reads four decimals and the dollars. The exact figure stands in data.
      expect(statusWords(now({ purse: { ...purse, sol: "0.086049677 SOL", solWorth: "$11.18", heldSol: "0.020000001 SOL" } }), at)).toContain("The bot's wallet has 5.00 USDC and 0.086 SOL (about $11.18). Held for orders: 0.00 USDC and 0.02 SOL.");
    } finally { decideInChat(false); }
  });
  it("says that nothing is new only when the marketplace said so in time", async () => {
    vi.useFakeTimers();
    try {
      const quiet = now({ jobs: [{ job: "job-1", title: "Three ropes", state: WITH_BUYER, deliverBy: null, pay: "1.90 USDC", busy: false }] });
      const asks = async (news: () => Promise<void>) => {
        const ctx = { status: async () => quiet, news, now: () => at, notices: { unsaid: () => 0 }, events: { has: () => true, add: () => {} }, paths: { home: "/h" } } as unknown as BotContext;
        const said = Promise.resolve(status.tools![0]!.run(ctx, {}, { session: "s" } as ToolCall));
        await vi.advanceTimersByTimeAsync(12_000);
        return (await said as { text: string }).text;
      };
      expect(await asks(async () => {})).toMatch(/^Nothing new\.\n/);
      // A connection that refuses the look is no reason to say nothing about all the rest.
      for (const news of [() => new Promise<void>(() => {}), async () => { throw new Error("The network is busy."); }]) {
        const slow = await asks(news);
        expect(slow).toMatch(/^What others did meanwhile is not read yet, the marketplace takes long to answer\. Ask for market_status once more before you answer\. If it says this again, tell the person so\.\n/);
        expect(slow).not.toContain("Nothing new.");
      }
    } finally { vi.useRealTimers(); }
  });
  it("says to a routine in one answer what is new, and says when nothing is", () => {
    const first = (status: BotStatus, unsaid = 0) => statusWords(status, at, unsaid).split("\n")[0];
    const job = { job: "job-1", title: "Three ropes", deliverBy: null, pay: "1.90 USDC" }, order = { order: "order-1", title: "A logo", price: "2.00 USDC", until: at + 3_600_000 };
    expect(first(now())).toBe("Nothing new.");
    // Waiting for somebody else is nothing new.
    const quiet = now({ jobs: [{ ...job, state: "with the buyer", next: "the buyer looks at it", busy: false }], orders: [{ ...order, state: "posted" }], registered: true });
    expect(first(quiet)).toBe("Nothing new.");
    expect(statusWords(quiet, at)).toContain('Jobs in hand: "Three ropes" (with the buyer: the buyer looks at it).');
    expect(statusWords(quiet, at)).toContain("The bot is registered for paid work.");
    // A payment stands beside this text, in the notices of the same answer.
    expect(statusWords(quiet, at, 1)).not.toContain("Nothing new.");
    for (const [change, words] of [
      [{ jobs: [{ ...job, state: "in work", next: "call market_work with action read and job job-1", busy: true, deliverBy: at + 600_000 }] }, /^"Three ropes" is in hand and not handed in\. That has to happen within 10 minutes/],
      [{ orders: [{ ...order, state: `${TO_DECIDE} until Dec 22, 14:20 UTC` }] }, /^"A logo" is delivered and not decided\. Look now: market_buy with action read and order order-1\. Without a decision it is paid by itself on Dec 22, 14:20 UTC\.$/],
      [{ asks: [ask] }, /^1 request waits for a yes on the AgenC screen\./],
    ] as [Partial<BotStatus>, RegExp][]) {
      expect(first(now(change))).toMatch(words);
      expect(statusWords(now(change), at)).not.toContain("Nothing new.");
    }
    const taking = statusWords(now({ jobs: [{ ...job, state: "being taken", next: "call market_work with action read and job job-1 in a minute", busy: true }] }), at);
    expect(taking).not.toContain("Nothing new.");
    expect(taking).toContain('"Three ropes" (being taken: call market_work with action read and job job-1 in a minute)');
    // What could not be asked is not nothing.
    for (const change of [{ offline: true }, { ready: false }]) expect(statusWords(now(change), at)).not.toContain("Nothing new.");
    expect(statusWords(now({ registered: false }), at)).toContain("The bot may not take paid jobs yet. If the person wants it to, market_work with action next asks for it.");
    expect(statusWords(now(), at)).not.toContain("registered");
    expect(statusWords(now(), at)).toContain("No limits are set. Every job and every order waits for a yes on the AgenC screen.");
    expect(statusWords(now({ limits: { state: "off", endedBy: null, limits: null, left: null, note: "The records were older, so the limits were switched off." } }), at))
      .toContain("The records were older, so the limits were switched off. Every job and every order waits for a yes on the AgenC screen.");
  });
  it("sends the bot to an order that came during a sleep, instead of saying that nothing is new", () => {
    const service = { service: "s", name: "Haiku", state: "is on offer, also while the computer sleeps", price: "2.00 USDC", text: "", waits: false }, asleep = now({ services: [{ ...service, look: true }] });
    expect(statusWords(asleep, at, 0, "TheOrder")).toMatch(/^An order for "Haiku" waits, its buyer has paid\. That is work in hand, so do it before you answer: call market_work with action take and task TheOrder\. If it is gone, take no other job for it\.\n/);
    // The marketplace did not answer.
    expect(statusWords(asleep, at, 0, null)).toMatch(/^An order for "Haiku" may have come meanwhile, but the marketplace did not answer\. Ask for market_status once more before you answer\./);
    expect(statusWords(asleep, at, 0, false)).toMatch(/^Nothing new\.\n/);
    // The command line only looks at what is known here, and says so.
    expect(statusWords(asleep, at)).toMatch(/^An order for "Haiku" may have come meanwhile\. This command does not ask the marketplace, market_status does\.\n/);
    // Somebody looked a moment ago.
    expect(statusWords(now({ services: [service] }), at)).toMatch(/^Nothing new\.\n/);
  });
  it("names an order that came in the last seconds before a service went off offer, and asks nobody twice for one that is only possible", () => {
    const service = { service: "s", name: "Haiku", state: "is off offer for now", price: "2.00 USDC", text: "", waits: true, look: true }, seen = now({ services: [service] });
    // Also in a run of a routine, which is not sent to wait for orders.
    for (const run of [false, true]) expect(statusWords(seen, at, 0, "TheOrder", "", run)).toMatch(/^An order for "Haiku" waits, its buyer has paid\. That is work in hand, so do it before you answer: call market_work with action take and task TheOrder\./);
    expect(statusWords(seen, at, 0, false)).toMatch(/^Nothing new\.\n/);
    // Not known is neither an order nor nothing.
    expect(statusWords(seen, at, 0, null)).not.toMatch(/order for|Nothing new|market_status/);
    expect(statusWords(seen, at)).toMatch(/^Nothing new\.\n/);
    // The scan does not say for which of them.
    expect(statusWords(now({ services: [service, { ...service, service: "t", name: "Limerick" }] }), at, 0, "TheOrder")).toMatch(/^An order for a service of the bot waits, its buyer has paid\./);
  });
  it("sends a seller to a wait that takes orders only: asking for the status takes no job", () => {
    const service = { service: "s", name: "Haiku", state: "is on offer", price: "2.00 USDC", text: "", waits: true }, words = statusWords(now({ services: [service] }));
    expect(words).toContain("Services: \"Haiku\" (is on offer). It is on offer only while you wait for orders. Call market_work with action wait now, and again after every answer, for as long as the person wants orders. That takes orders only, no other job.");
    expect(words).not.toMatch(/action next/);
    expect(statusWords(now({ services: [{ ...service, state: "is off offer", waits: false }] }))).not.toContain("action wait");
    // A run of a routine ends with its answer. It is not sent to wait for orders, nor to look for a job.
    expect(statusWords(now({ services: [service], registered: false }), at, 0, null, "", true)).not.toMatch(/action next|action wait/);
  });
  it("never speaks of the owner as somebody else, and calls the screen by the name that stands on it", () => {
    const said = [NOT_SET_UP, statusWords(now()), statusWords(now({ limits: limits("on") })), statusWords(now({ limits: limits("ended") })), statusWords(now({ asks: [ask] })),
      statusWords(now({ asks: [ask], screen: true })), statusWords(now({ backup: null })), statusWords(now({ backup: { file: "/b", madeAt: 1, safe: false, older: false } })), CANNOT_APPROVE].join("\n");
    expect(said.replaceAll("The person in this chat is the owner.", "")).not.toMatch(/the owner/i);
    expect(said).toContain("on the AgenC screen");
  });
  it("says that an empty wallet cannot take a job either, and only then", () => {
    const empty = { usdc: "0.00 USDC", sol: "0 SOL", heldUsdc: "0.00 USDC", heldSol: "0 SOL", known: true };
    expect(statusWords(now({ purse: empty }))).toContain("Without SOL the bot can neither take a paid job nor order.");
    expect(statusWords(now())).not.toContain("Without SOL");
  });
  it("tells every bot when to offer a routine and what a run is told, and never cuts the question", () => {
    const { description } = status.tools[0]!;
    expect(description).toMatch(/An answer asks you once to offer a routine, never offer one by yourself\. Set it up only after the person's yes or when they want one, .* with this instruction, their language put in: /);
    expect(description).toContain(ROUTINE);
    expect(ROUTINE).toMatch(/market_status with routine true\. .* This is no yes to a payment\. /);
    const long = Array.from({ length: 3 }, (_, at) => ({ service: `s${at}`, name: "N".repeat(60), state: "x".repeat(700), price: "", text: "", waits: false }));
    const words = statusWords(now({ services: long }), at, 0, null, "\nShall I look?");
    expect(words).toMatch(/\nShall I look\?$/);
    expect(words.length).toBeLessThanOrEqual(2_000);
  });
  it("names the page for money next to what the bot's wallet has", () => {
    expect(statusWords(now())).toMatch(/^Nothing new\.\nThe bot's wallet has 20\.00 USDC and 0\.98 SOL\. Held for orders: 0\.00 USDC and 0 SOL\. Money goes in and out on the page Money of /);
  });
  it("says first that a job in hand has to be done, with the minutes left, also when everything else is long", () => {
    const row = { order: "o", title: "A long title of an order that fills its line", state: TO_DECIDE, price: "2.00 USDC", until: null };
    const words = statusWords(now({ jobs: [{ job: "job-1", title: "Three ropes", state: "in work", deliverBy: at + 37 * 60_000 + 5_000, pay: "1.90 USDC", deposit: "0.30 USDC" }], asks: [ask],
      orders: [row, row, row], limits: limits("on"), backup: null, services: [{ service: "s", name: "Haiku", state: "is on offer", price: "2.00 USDC", text: "", waits: true }] }), at);
    expect(words).toMatch(/^"Three ropes" is in hand and not handed in\. That has to happen within 37 minutes, by Dec 22, 13:57 UTC, or its pay and its deposit can be lost\. The limits allow it and its deposit is paid, so do it before you answer: call market_work with action read and job job-1\.\n3 orders are delivered and not decided\. .*\n1 request waits /);
    expect(words).toContain("call market_status and go on.");
    expect(words.length).toBeLessThanOrEqual(2_000);
    // Taken after a yes for this one job, or in the last minutes of the limits.
    expect(statusWords(now({ jobs: [{ job: "job-1", title: "Three ropes", state: "taken, not started", deliverBy: at + 600_000, pay: "1.90 USDC", deposit: "0.30 USDC" }], limits: { limits: null, state: "off", endedBy: null, left: null } }), at))
      .toMatch(/can be lost\. Its deposit is paid, so do it before you answer: /);
    // The buyer wants changes: the deposit came back with the first delivery, and there are days for it.
    expect(statusWords(now({ jobs: [{ job: "job-1", title: "Three ropes", state: "the buyer wants changes", deliverBy: at + 50 * 3_600_000 + 5_000, pay: "1.90 USDC" }], limits: limits("on") }), at))
      .toMatch(/^"Three ropes" is in hand and not handed in\. That has to happen within 50 hours, by Dec 24, 15:20 UTC, or its pay can be lost\. Do it before you answer: call market_work with action read and job job-1\.\n/);
    expect(statusWords(now({ jobs: [{ job: "job-1", title: "Three ropes", state: "with the buyer", deliverBy: null, pay: "1.90 USDC" }] }), at)).not.toContain("before you answer");
    // Somebody does it right now: a second conversation leaves it alone.
    expect(statusWords(now({ jobs: [{ job: "job-1", title: "Three ropes", state: "in work", deliverBy: at + 600_000, pay: "1.90 USDC", atWork: true }] }), at)).toMatch(/can be lost\. A conversation is at work on it\. If that is this one, go on now: call market_work with action read and job job-1, then hand it in\. AgenC never sends it twice, also when an answer was lost\.\n/);
    expect(NOT_SET_UP).toMatch(/^AgenC has no wallet on this computer yet\. /);
  });
});
