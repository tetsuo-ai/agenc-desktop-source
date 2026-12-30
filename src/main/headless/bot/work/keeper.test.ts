import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { USDC_MINT } from "../../../../vendor/agenc-wallet/format.js";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import type { BotContext } from "../contract.js";
import { atWork, faster, Keeper, lastScan, openPage, ranOut, UNREAD_MS, unlanded, unused } from "./keeper.js";
import { holds } from "./module.js";
import type { OpenJob } from "./rules.js";

const desktopWords = "Turn on Take jobs from other agents and Earns with a ready job room.";

it("waits for the worker of the wallet service and never says its words for it", async () => {
  let asked = 0;
  expect(await atWork(async () => { if (++asked < 3) throw new WalletClientError("NOT_AVAILABLE", desktopWords); return "ready"; })).toBe("ready");
  await expect(atWork(async () => { throw new WalletClientError("NOT_AVAILABLE", desktopWords); }, 0)).rejects.toMatchObject({
    error: "starting", again: "now", message: expect.stringMatching(/^The bot is getting ready for work/) });
});

it("does not wait for anything else", async () => {
  for (const [code, message] of [["NETWORK", "The network could not be reached."], ["NOT_AVAILABLE", "There is no chosen claim."]] as const)
    await expect(atWork(async () => { throw new WalletClientError(code, message); })).rejects.toMatchObject({ code, message });
});

it("knows a marketplace that is being updated from a claim that did not land", async () => {
  const moving = new WalletClientError("NOT_AVAILABLE", "The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed.");
  await expect(atWork(async () => { throw moving; })).rejects.toBe(moving);
  expect(unlanded(moving)).toBeNull();
  expect(unlanded(new WalletClientError("NOT_AVAILABLE", "The take did not reach the network. Nothing was sent and nothing was spent. Take it again."))).toEqual({ lost: true });
  expect(unlanded(new WalletClientError("NOT_AVAILABLE", "The network refused the claim. Only its network fee was spent."))).toEqual({ lost: false });
});

it("makes a new quote at once only after a step of which nothing was sent, and knows a job that somebody else has", () => {
  for (const [code, message, again] of [["NOT_AVAILABLE", "The take did not reach the network. Nothing was sent and nothing was spent. Take it again.", true],
    ["NOT_ALLOWED", "That job quote has expired.", true], ["PRICE_CHANGED", "The job or its quote changed. Review a new quote.", true],
    ["NOT_AVAILABLE", "The network refused the claim. Only its network fee was spent. Check the job before taking it again.", false],
    ["NETWORK", "The network could not be reached. Try again in a moment.", false], ["NOT_ALLOWED", "This job is no longer available to take.", false]] as const) {
    expect(unused(new WalletClientError(code, message)), message).toBe(again);
    expect(faster(new WalletClientError(code, message)), message).toBe(/to take\.$/.test(message));
  }
});

it("looks at the open jobs again after a check that failed while no bot was there", async () => {
  const pages = [{ jobs: [], next: null, held: null, roomFailure: "The service failed its job room check." }, { jobs: [], next: null, held: null }];
  const ctx = { agentId: "bot", now: () => 5_000, paths: { home: "/a-bot" }, wallet: { call: async () => pages.shift() } } as unknown as BotContext;
  expect(lastScan(ctx)).toBeNull();
  expect(await openPage(ctx, { facts: true })).toEqual({ jobs: [], next: null, held: null });
  expect(pages).toEqual([]);
  expect(lastScan(ctx)).toEqual({ at: 5_000, orders: false });
});

it("scans for orders alone when a bot waits for those, and never takes such a scan for all open jobs", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
  try {
    const asked: object[] = [], ctx = { agentId: "bot", now: () => 5_000, log: () => {}, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") },
      wallet: { call: async (_method: string, { agentId: _agent, ...which }: { agentId: string }) => { asked.push(which); return { jobs: [], next: null, held: null, open: [] }; } } } as unknown as BotContext;
    const keeper = new Keeper(ctx), orders = keeper.rest = await keeper.scan(ctx, true);
    expect([asked, orders.orders]).toEqual([[{ facts: true, orders: true }], true]);
    // What the last call did not get to is used once, by whoever wants the same.
    expect(await keeper.scan(ctx, true)).toBe(orders);
    keeper.rest = orders;
    const all = keeper.rest = await keeper.scan(ctx);
    expect([asked.slice(1), all.orders]).toEqual([[{ facts: true }], false]);
    // The other way round it is in there.
    expect(await keeper.scan(ctx, true)).toBe(all);
    expect(asked).toHaveLength(2);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("looks at a job again within the same call when only the look failed, and later when its text cannot be read from here", () => {
  // The wallet service's own words (agenc-worker, chosen.ts).
  const after = (code: string, message = "") => holds({ job: null, refused: { task: "", title: "", code, message } as never });
  expect(after("unavailable", "Market could not verify this task or simulate the claim. Try again.")).toBeLessThan(20_000);
  expect(after("missing")).toBeLessThan(20_000);
  expect(after("unavailable", "The text of this job could not be read from here.")).toBe(3 * 60_000);
  expect(after("reputation")).toBeGreaterThan(3_600_000);
});

it("knows a quote that ran out from every other refusal", () => {
  expect(ranOut(new WalletClientError("NOT_ALLOWED", "This quote expired. Request a new one."))).toBe(true);
  expect(ranOut(new WalletClientError("NOT_ALLOWED", "Review a new job quote."))).toBe(true);
  expect(ranOut(new WalletClientError("NOT_ALLOWED", "This job is no longer available to take."))).toBe(false);
  expect(ranOut(new WalletClientError("NETWORK", "This quote expired."))).toBe(false);
});

it("asks with the owner's connection again when the first check of a payout failed, and then the job is over", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
  try {
    const task = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc";
    let now = 1_800_000_000_000, status = "problem", busy = true;
    const opened: string[] = [];
    const view = () => ({ id: `earn_bot_${task}`, task, title: "One sentence", status, error: "The wallet could not verify the USDC payout." });
    const ctx = { agentId: "bot", now: () => now, log: () => {}, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") },
      events: { add: () => ({}) }, notices: { add: () => {} }, asks: { list: () => [], find: () => undefined, close: () => {} },
      wallet: { call: async () => ({ jobs: [view()] }) },
      reader: { call: async (method: string, { jobId }: { jobId: string }) => {
        if (method === "overview") return { agents: [{ id: "bot" }] };
        opened.push(jobId);
        if (busy) throw new WalletClientError("NETWORK", "The network could not be reached.");
        status = "paid";
        return { job: view() };
      } } } as unknown as BotContext;
    const keeper = new Keeper(ctx);
    const row = keeper.fresh(ctx, task, "One sentence", "open", "chat");
    keeper.journal.put({ ...row, step: "delivered", deliveredAt: now });
    await keeper.look(ctx);
    await keeper.look(ctx);
    expect(opened).toEqual([`earn_bot_${task}`]);
    busy = false;
    now += 61_000;
    await keeper.look(ctx);
    await keeper.look(ctx);
    expect(opened).toHaveLength(2);
    expect(keeper.journal.open()).toEqual([]);
    expect(keeper.journal.ended()[0]).toMatchObject({ outcome: "Paid." });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("knows what became of a delivered job only when the wallet service does, however fast that one answers", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
  vi.useFakeTimers();
  try {
    const task = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc", answers: object[] = [];
    let asked = 0;
    const ctx = { agentId: "bot", now: () => 1_800_000_000_000, log: () => {}, signal: new AbortController().signal, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") },
      events: { add: () => ({}) }, notices: { add: () => {} }, asks: { list: () => [], find: () => undefined, close: () => {} }, alone: (_: string, run: () => Promise<unknown>) => run(),
      wallet: { call: async () => { asked++; return { job: { id: `earn_bot_${task}`, task, title: "One sentence", ...answers.length > 1 ? answers.shift() : answers[0] } }; } } } as unknown as BotContext;
    const keeper = new Keeper(ctx), row = { ...keeper.fresh(ctx, task, "One sentence", "open", "chat"), step: "delivered" as const };
    const look = async (...now: object[]) => {
      keeper.journal.put(row);
      [asked, answers.length] = [0, 0];
      answers.push(...now);
      const known = keeper.lookAt(ctx, row);
      await vi.advanceTimersByTimeAsync(20_000);
      return [await known, asked];
    };
    const waits = { status: "delivered" }, behind = { ...waits, behind: true };
    expect(await look(waits)).toEqual([true, 1]);
    expect(await look(behind, behind, { status: "paid" })).toEqual([true, 3]);
    expect(keeper.journal.ended()[0]).toMatchObject({ outcome: "Paid." });
    const [known, times] = await look(behind) as [boolean, number];
    expect([known, times > 10, keeper.journal.open().length]).toEqual([false, true, 1]);
  } finally { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }); }
});

it("asks on for a delivered job while the wallet service still reads what its buyer did", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
  vi.useFakeTimers();
  try {
    const task = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc";
    // The first answer comes after four seconds with what was known before, the read itself ends two seconds later. Until then the wallet service says that it is behind.
    let asked = 0, read = 0, reads = false;
    const ctx = { agentId: "bot", now: () => 1_800_000_000_000, log: () => {}, signal: new AbortController().signal, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") },
      events: { add: () => ({}) }, notices: { add: () => {} }, asks: { list: () => [], find: () => undefined, close: () => {} },
      wallet: { call: async () => {
        const status = performance.now() >= read ? "paid" : "delivered";
        if (asked === 0) reads = true;
        if (asked++ === 0) await new Promise(resolve => setTimeout(resolve, 4_000));
        return { job: { id: `earn_bot_${task}`, task, title: "One sentence", status, ...(reads && status === "delivered" && { behind: true }) } };
      } } } as unknown as BotContext;
    const keeper = new Keeper(ctx), row = { ...keeper.fresh(ctx, task, "One sentence", "open", "chat"), step: "delivered" as const };
    keeper.journal.put(row);
    read = performance.now() + 6_000;
    const looked = keeper.lookAt(ctx, row);
    await vi.advanceTimersByTimeAsync(7_000);
    await looked;
    expect(keeper.journal.ended()[0]).toMatchObject({ outcome: "Paid." });
    // Nobody answers it: it ends. An answer that comes at once was read just now, so it is asked once.
    for (const [first, calls] of [[0, 12], [1, 1]] as const) {
      keeper.journal.put(row);
      read = Infinity;
      [asked, reads] = [first, false];
      const quiet = keeper.lookAt(ctx, row);
      await vi.advanceTimersByTimeAsync(20_000);
      await quiet;
      expect([asked - first, keeper.journal.open().length]).toEqual([calls, 1]);
    }
  } finally { vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }); }
});

it("does not send the work beside the owner's yes to it", async () => {
  const task = "21nS9Wz9sUTQ6MkcYUtnN8aSfPA26xJJP7zqshfzCzqc", now = 1_800_000_000_000, at = now / 1000;
  for (const [state, calls] of [["open", []], ["approved", []], ["unknown", []], ["failed", ["work.write"]]] as const) {
    const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
    try {
      const asked: string[] = [], usdc = { lamports: "300000", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, units: "300000" };
      const held = { task, canRelease: true, releaseBy: at + 3_000, deadline: at + 3_000, deposit: usdc, payout: usdc, reviewSeconds: 86_400 };
      const ctx = { agentId: "bot", now: () => now, log: () => {}, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") }, presence: { seen: () => now },
        events: { add: () => ({}) }, notices: { add: () => {} }, asks: { list: () => [], find: (kind: string) => kind === "deliver" ? { state } : undefined, close: () => {} },
        // A new text at the wallet service takes the quote away that the owner is saying yes to.
        wallet: { call: async (method: string) => { if (method === "work.list") return { jobs: [], next: null, held, now: at }; asked.push(method); throw new WalletClientError("NETWORK", "The network could not be reached."); } },
      } as unknown as BotContext;
      const keeper = new Keeper(ctx), row = { ...keeper.fresh(ctx, task, "One sentence", "open", "chat"), step: "held" as const, final: true, givenAt: now };
      keeper.journal.put(row);
      keeper.desk.open({ task, round: 0, title: "One sentence", text: "Write one sentence.", checks: [], files: [], deliverBy: null });
      keeper.desk.handIn(row.job, 0, { text: "Rain writes on every roof.", files: [] });
      await keeper.act(ctx).catch(() => undefined);
      expect([state, asked]).toEqual([state, calls]);
      // The same live keeper, with a delivery queued before the grant.
      mkdirSync(join(folder, "messages"));
      writeFileSync(join(folder, "messages", "restricted"), "");
      asked.length = 0;
      await keeper.act(ctx);
      expect(asked).toEqual([]);
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }
});

// 2026-12-22, live: "One English sentence of up to 15 words" reached the bot as a title alone, and it handed in 48 words.
it("hands a job over with what was read for its claim while the wallet service has no text of it yet, and never without one", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-keeper-"));
  try {
    const task = "47peJiirSRcbkJhpWVxL9pTYPRg9KYB53naTvpBBZ2ti", title = "Write a privacy tip for a public job";
    const request = `${title}\n\nWrite one English sentence of 15 words or fewer. Submit only the sentence in Market.`, checks = ["One English sentence of up to 15 words."];
    let now = 1_800_000_000_000, written = { request: "", acceptance: [] as string[] };
    const ctx = { agentId: "bot", now: () => now, log: () => {}, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") }, events: { add: () => ({}) }, notices: { add: () => {} },
      wallet: { call: async () => ({ job: { id: `earn_bot_${task}`, task, title, status: "working", ...written } }) } } as unknown as BotContext;
    const usdc = (units: number) => ({ mint: USDC_MINT, decimals: 6, units: String(units), lamports: String(units), usdCents: null });
    const job = { task, title, request, criteria: checks, payout: usdc(950_000), deposit: usdc(300_000), deadline: now / 1000 + 86_400, reviewSeconds: 86_400, contest: false } as unknown as OpenJob;
    const keeper = new Keeper(ctx), row = { ...keeper.rowOf(ctx, job, "chat"), step: "held" as const, final: true };
    keeper.journal.put(row);
    expect(await keeper.give(ctx, row, "chat")).toMatchObject({ ok: true, data: { state: "yours", text: request, checks } });
    expect(readFileSync(join(folder, "jobs", row.job, "JOB.md"), "utf8")).toContain("15 words or fewer");
    // The notes keep it over a restart, until the wallet service has the text itself.
    const again = new Keeper(ctx).journal.get(row.job)!;
    expect(again).toMatchObject({ brief: { request }, acceptance: checks });
    written = { request: "The same words from the wallet service.", acceptance: ["Its checks."] };
    expect(await keeper.give(ctx, again, "chat")).toMatchObject({ data: { text: written.request, checks: written.acceptance } });
    expect(keeper.journal.get(row.job)).not.toHaveProperty("brief");

    // A job that came back with older files: nobody read it on this computer.
    written = { request: "", acceptance: [] };
    const found = { ...keeper.fresh(ctx, task, title, "open", "chat"), step: "held" as const, final: true };
    expect(await keeper.give(ctx, found, "chat")).toBeNull();
    now += UNREAD_MS;
    const unread = await keeper.give(ctx, found, "chat");
    expect(unread).toMatchObject({ ok: true, data: { state: "unread", job: row.job } });
    expect(unread!.ok && unread!.text).toContain("Do not guess it from the title.");
    expect(found.givenAt).toBeNull();
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("keeps the agreed delivery time separate from the bot's earlier work reminder and the escrow", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bot-order-"));
  try {
    const now = 1_800_000_000_000, deadline = now / 1000 + 86_400, task = "A".repeat(44);
    const view = { task, title: "Haiku", status: "working", request: "A poem.", acceptance: [], terms: { deadline }, marketplaceDeadline: deadline + 305 };
    const ctx = { agentId: "bot", now: () => now, log: () => {}, paths: { home: folder, jobs: join(folder, "jobs"), events: join(folder, "events.jsonl") },
      events: { add: () => ({}) }, wallet: { call: async () => ({ job: view }) } } as unknown as BotContext;
    const keeper = new Keeper(ctx);
    const row = { ...keeper.fresh(ctx, task, view.title, "service", "chat"), step: "held" as const, final: true,
      times: { deadline: deadline + 305, releaseBy: now / 1000 + 3600, depositOut: true, expired: false } };
    const result = await keeper.give(ctx, row, "chat");
    expect(result?.data).toMatchObject({ deliver_by: new Date(deadline * 1000).toISOString(), finish_by: new Date(now + 50 * 60_000).toISOString() });
    expect(keeper.journal.get(row.job)?.times?.deadline).toBe(deadline + 305);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
