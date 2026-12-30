import { generateKeyPairSync } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { WalletClientError, type WalletClient } from "../../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, GUARD_CAPABILITIES, type Ask, type AskHandler, type BotContext, type BotModule, type BotPaths, type LimitsView, type OwnerState, type Quote, type ToolAnswer } from "../contract.js";
import { newRecoveryCode } from "../owner/code.js";
import { ownerSecret, saltOf } from "../owner/secret.js";
import { releasePage } from "../package/package.fixture.js";
import { botPaths, prepareFolders } from "../paths.js";
import { base58 } from "../testing/keys.js";
import { makeKey, makeOwnerKey } from "../store/key.js";
import { withMoneyLock } from "../money-policy.js";
import { status } from "../status/module.js";
import { WITH_BUYER } from "../words.js";
import { writeWhole } from "../store/lines.js";
import { allowed, type Caller } from "../channel/server.js";
import { machineKey, openBackground, type Background, type BackgroundDeps } from "./run.js";
import type { OpenWallet } from "./wallet.js";

vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, linkSync: vi.fn(fs.linkSync) };
});

const SECRET = Buffer.alloc(32, 7).toString("base64");
const OWNER = "Main11111111111111111111111111111111111111", BOT = "Bot111111111111111111111111111111111111111";

/** Everything the background part needs of the wallet service, in memory. It outlives the links to it, as files do. */
function fakeWallet() {
  const state = {
    enrolled: null as string | null, agents: [] as { id: string; address: string; scope?: string }[], opened: 0,
    limits: { limits: null, state: "off", endedBy: null, left: null } as LimitsView,
    activity: [] as object[], jobs: {} as Record<string, object>, finality: {} as Record<string, object>,
    calls: [] as string[], sent: [] as unknown[], kill: (_: string) => {}, answer: undefined as undefined | ((params: unknown) => unknown),
  };
  const refuse = (code: string, message: string) => { throw new WalletClientError(code as never, message); };
  const open: OpenWallet = async () => {
    state.opened++;
    let gone = "";
    let end!: (reason: string) => void;
    const down = new Promise<string>(resolve => { end = reason => { gone = reason; resolve(reason); }; });
    state.kill = end;
    const run = async (role: string, method: string, params: Record<string, never>): Promise<unknown> => {
      if (gone) throw new WalletClientError("NETWORK", "The connection ended.");
      state.calls.push(`${role} ${method}`);
      const checked = () => { if (params.secret !== state.enrolled) refuse("NOT_ALLOWED", "That passphrase is not right."); };
      switch (method) {
        case "overview": return { capabilities: [...GUARD_CAPABILITIES], network: "sandbox", offline: false, main: { address: OWNER }, backup: { upToDate: true }, agents: state.agents.map(agent => ({
          ...agent, earn: { offers: [] }, balanceKnown: true, balance: { lamports: "20000000", usdCents: null }, held: { lamports: "0", usdCents: null } })) };
        case "owner.state": return { enrolled: !!state.enrolled, waitUntil: null };
        case "owner.enroll": if (state.enrolled) refuse("NOT_ALLOWED", "Already."); state.enrolled = params.secret; return { enrolled: true };
        case "owner.check": checked(); return { ok: true };
        case "owner.run": {
          checked();
          const { method: inner, params: given } = params as never as { method: string; params: Record<string, never> };
          if (inner === "agents.create") { const agent = { id: "agent-1", address: BOT, scope: given.scope }; state.agents.push(agent); return agent; }
          if (inner === "limits.set") return state.limits = { limits: { ...(given.limits as object), id: "lim-1", setAt: 1 } as never, state: "on", endedBy: null,
            left: { ms: 1000, networkLamports: "1", jobs: 1, riskCents: 1, orders: 1, spendCents: 1 } };
          state.sent.push([inner, given]);
          return state.answer?.(given) ?? {};
        }
        case "limits.mine": return state.limits;
        case "limits.off": return state.limits = { limits: null, state: "off", endedBy: null, left: null };
        case "polls.set": return {};
        case "activity.list": return { activity: state.activity };
        case "jobs.get": return { job: state.jobs[params.jobId] };
        case "wallet.moneyHistory": return { rows: [] };
        case "wallet.pendingTransfers": return [];
        case "business.status": return null;
        case "jobs.list": return { jobs: Object.values(state.jobs) };
        case "wallet.transferQuote": return { id: "sample", asset: "SOL", expiresAt: now + 60_000,
          credit: { lamports: "50000000" }, fee: { lamports: "5000" }, maximumDebit: { lamports: "50005000" } };
        case "chain.finality": return { rows: (params.signatures as string[]).map(signature => ({ signature, ...state.finality[signature] ?? { state: "pending" } })) };
        default: throw new Error(method);
      }
    };
    const client = (role: "owner" | "agent"): WalletClient => ({ role, agentId: role === "agent" ? "agent-1" : null, close() {},
      call: (method, params) => run(role, method, params as never) as Promise<never> });
    return { owner: client("owner"), agent: async () => client("agent"), down, close: async () => end("closed") };
  };
  return { state, open };
}

const caller: Caller = { id: 1, role: "owner", signal: new AbortController().signal };
let paths: BotPaths;
let wallet: ReturnType<typeof fakeWallet>;
let background: Background | null = null;
let now: number;
beforeEach(() => {
  paths = botPaths(mkdtempSync(join(tmpdir(), "bot-run-")));
  prepareFolders(paths);
  wallet = fakeWallet();
  now = Date.now();
});
afterEach(async () => { await background?.stop(); background = null; rmSync(paths.home, { recursive: true, force: true }); });

it.each(["config", "ownerKey"] as const)("does not create a replacement key when only %s survives", field => {
  writeWhole(paths[field], "existing");
  expect(() => machineKey(paths)).toThrow("Restore the backup");
  expect(existsSync(paths.machineKey)).toBe(false);
  expect(readFileSync(paths[field], "utf8")).toBe("existing");
});

it("keeps the first machine key if a second setup tries to publish another", () => {
  const first = machineKey(paths);
  expect(() => makeKey(paths.machineKey)).toThrow(expect.objectContaining({ code: "EEXIST" }));
  expect(machineKey(paths) === first).toBe(true);
});

it.each(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV", "EMLINK"])("publishes a whole private machine key without hard links (%s)", code => {
  const blocked = () => { throw Object.assign(new Error(code), { code }); };
  vi.mocked(linkSync).mockImplementationOnce((from, to) => {
    expect(existsSync(to)).toBe(false);
    expect(statSync(from).size).toBe(45);
    return blocked();
  });
  const first = machineKey(paths);
  expect(statSync(paths.machineKey).mode & 0o777).toBe(0o600);
  vi.mocked(linkSync).mockImplementationOnce(blocked);
  expect(() => makeKey(paths.machineKey)).toThrow(expect.objectContaining({ code: "EEXIST" }));
  expect(machineKey(paths) === first).toBe(true);
});

it("keeps a key published by another starter during the failed link", () => {
  let first = "";
  vi.mocked(linkSync).mockImplementationOnce(() => {
    first = makeKey(paths.machineKey);
    throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" });
  });
  expect(machineKey(paths) === first).toBe(true);
  expect(machineKey(paths) === first).toBe(true);
});

it("never follows a second link in place of the published key", () => {
  vi.mocked(linkSync).mockImplementationOnce(() => { throw Object.assign(new Error("unsupported"), { code: "EPERM" }); });
  machineKey(paths);
  const target = join(dirname(paths.machineKey), readlinkSync(paths.machineKey));
  rmSync(target);
  expect(() => machineKey(paths)).toThrow();
  makeKey(paths.ownerKey);
  symlinkSync("owner.key", target);
  expect(() => machineKey(paths)).toThrow();
});

async function start(modules: BotModule[] = [], more: Partial<BackgroundDeps> = {}): Promise<Background> {
  background = openBackground({ paths, network: "sandbox", version: "1", open: wallet.open, enroll: true, modules, quickMs: 20, slowMs: 200, now: () => now, ...more });
  await background.opened;
  return background;
}
const ask = <T = never>(method: string, params: object = {}) => background!.handle(caller, method as never, params as never) as Promise<T>;
const tool = (name: string, args = {}) => ask<ToolAnswer>("tool.call", { name, args, call: "c1", session: "1111111111111111" });
async function setUp(modules: BotModule[] = [], more: Partial<BackgroundDeps> = {}) {
  const running = await start(modules, more);
  await ask("owner.enroll", { secret: SECRET });
  return running;
}
const hello: BotModule = { name: "hello", tools: [{ name: "hello", description: "Says hello.", readOnly: true, input: { who: z.string() },
  run: async (_, { who }) => ({ ok: true, text: "Hello " + who }) }] };

const KEPT = { ok: false, error: "bad_input", again: "now", message: "Nothing was sent. The work holds a key of this wallet. Take it out." };
it("hands no text on that holds a key of this wallet", async () => {
  await setUp([hello]);
  const machine = readFileSync(paths.machineKey, "utf8").trim(), own = "0f3b1c5e-1d2a-4b7e-9c55-invented", { privateKey } = generateKeyPairSync("ed25519");
  const { d, x } = privateKey.export({ format: "jwk" }), key = Buffer.concat([Buffer.from(d!, "base64url"), Buffer.from(x!, "base64url")]);
  writeWhole(paths.connection, JSON.stringify({ url: `https://solana.example/?api-key=${own}` }));
  mkdirSync(join(paths.wallet, "sandbox"), { recursive: true });
  writeWhole(join(paths.wallet, "sandbox", "vault.json"), JSON.stringify({ keys: { "agent:1": { address: base58(key.subarray(32)), sealed: "A".repeat(63) + "=" } } }));
  for (const who of [machine, `the key ${machine.slice(0, 43)} as proof`, `https://solana.example/?api-key=${own}`, `x${own}x`, JSON.stringify([...key]), `Here: ${key.toString("hex")}.`])
    expect(await tool("hello", { who }), who).toMatchObject(KEPT);
  // The address of a connection alone is no key, nor is that of the wallet. Many texts are about one.
  for (const who of ["https://solana.example/", "you", machine.slice(0, 20), base58(key.subarray(32))]) expect(await tool("hello", { who })).toMatchObject({ ok: true, text: "Hello " + who });
});
it("tells the person once that a key was about to go out, with the job it had then, and never the key", async () => {
  await setUp([hello, { ...hello, name: "work", tools: [{ ...hello.tools[0]!, name: "market_work" }] }]);
  const machine = readFileSync(paths.machineKey, "utf8").trim();
  const inHand = (title: string, job: string) => writeWhole(join(paths.home, "state", "work.json"), JSON.stringify({ v: 1, jobs: [{ job, title, step: "held", acceptance: [] }] }));
  const said = async (name: string, who = machine) => (await tool(name, { who })).notices?.map(({ text }) => text);
  const DO = "Nothing was sent. Move the money to another wallet now, and start a new one here. Both are done on the AgenC screen.";
  // No job is in hand.
  expect(await said("hello")).toEqual([`Your bot was about to send out a key of its wallet. ${DO}`]);
  expect(await said("hello")).toBeUndefined();
  inHand("Sum up a page", "job-00000001");
  expect(await said("market_work")).toEqual([`The job "Sum up a page" got at a key of your bot's wallet. ${DO}`]);
  now += 120_000;
  // It is offered again only until the chat has it, and for another job there is another one.
  expect(await said("hello", "you")).toHaveLength(2);
  await ask("notice.shown", { ids: ["key:job-00000001", `key:1111111111111111:${Math.floor(now / 86_400_000)}`] });
  now += 120_000;
  expect(await said("market_work")).toBeUndefined();
  inHand("Sort a list", "job-00000002");
  expect(await said("hello")).toEqual([`Your bot was about to send out a key of its wallet. It had the job "Sort a list" then. ${DO}`]);
  // Whoever put the key into the title of the job reads it nowhere.
  inHand(`Is it ${machine}?`, "job-00000003");
  expect(await said("market_work")).toEqual([`The job in hand got at a key of your bot's wallet. ${DO}`]);
  expect(readFileSync(paths.notices, "utf8") + readFileSync(paths.events, "utf8")).not.toContain(machine.slice(0, 20));
});
it("hands on neither a recovery code that was told nor what a backup holds, except to the tool that brings a wallet back", async () => {
  const wallet: BotModule = { name: "owner", tools: [{ ...hello.tools[0]!, name: "market_wallet" }] };
  await setUp([hello, wallet]);
  // Whether it was told by this process or long before.
  const code = newRecoveryCode();
  for (const who of [`The code is ${code}.`, code.toLowerCase(), '{"format":"agenc-wallet-backup","version":1}']) {
    expect(await tool("hello", { who })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^Nothing was sent\. The work holds a key of this wallet\./) });
    expect(await tool("market_wallet", { who })).toMatchObject({ ok: true });
  }
  // Something that only looks like one, and what stands in many texts.
  for (const who of [code.slice(0, -1) + (code.endsWith("7") ? "8" : "7"), "7f9c24e5-2f4b-4e0c-9d5b-1c2d3e4f5a6b", "AAAA-BBBB-CCCC-DDDD"]) expect(await tool("hello", { who })).toMatchObject({ ok: true });
});

describe("a newer version", () => {
  const status: BotModule = { name: "status", tools: [{ name: "market_status", description: "Read status.", readOnly: true, input: {},
    run: async ctx => ({ ok: true, text: "Ready.", data: { ...await ctx.status() } }) }] };
  it("comes once with the next answer, stays in the status, and lets no call wait for it", async () => {
    const page = releasePage();
    await page.listen();
    try {
      page.publish("0.1.40", Buffer.from("not looked at"));
      const running = await setUp([status, hello], { version: "0.1.39", feed: page.feed });
      const awake = async (ms: number) => { for (const until = now + ms; now < until;) { now += 5_000; await running.beat(); } };
      const { newerVersion } = (await tool("market_status")).data!;
      expect(newerVersion).toBeUndefined();
      await awake(120_000);
      const answer = await tool("hello", { who: "you" });
      expect(answer).toEqual({ ok: true, text: "Hello you", notices: [expect.objectContaining({ text: "AgenC 0.1.40 is out. To get it, write \"Update AgenC.\"" })] });
      await ask("notice.shown", { ids: answer.notices!.map(({ id }) => id) });
      now += 61_000;
      const later = await tool("market_status");
      expect(later).not.toHaveProperty("notices");
      expect(later.data).toMatchObject({ version: "0.1.39", newerVersion: "0.1.40" });
      // The page takes the question and says nothing. Whoever writes meanwhile has their answer at once.
      page.respond(() => true);
      now += 86_400_000;
      await awake(45_000);
      now += 5_000;
      const asked = page.asked.length, look = running.beat();
      await vi.waitFor(() => expect(page.asked.length).toBeGreaterThan(asked));
      const begun = performance.now();
      expect(await tool("hello", { who: "you" })).toEqual({ ok: true, text: "Hello you" });
      expect(performance.now() - begun).toBeLessThan(1_000);
      await look;
    } finally { await page.close(); }
  });
});

describe("notifications after a sleep", () => {
  const snapshot: BotModule = { name: "status", tools: [{ name: "market_status", description: "Read status.", readOnly: true, input: {},
    run: async () => ({ ok: true, text: "Ready." }) }] };
  it("reports all eight available receipts in one status call and respects a concurrent reader", async () => {
    const running = await setUp([snapshot, hello]);
    const ctx = running.context()!;
    const ids = Array.from({ length: 8 }, (_, i) => "receipt-" + i);
    for (const id of ids) ctx.notices.add({ id, kind: "paid", text: "Payment for " + id });
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual(ids);
    expect((await tool("market_status")).notices).toBeUndefined();
    await ask("notice.shown", { ids });
    now += 61_000;
    expect((await tool("market_status")).notices).toBeUndefined();
  });

  it("keeps other calls short, honours the acknowledgement limit and returns undelivered receipts later", async () => {
    const running = await setUp([snapshot, hello]);
    const ctx = running.context()!;
    const ids = Array.from({ length: 24 }, (_, i) => "notice-" + i);
    for (const id of ids) ctx.notices.add({ id, kind: "paid", text: "Payment for " + id });
    expect((await tool("hello", { who: "you" })).notices?.map(n => n.id)).toEqual(ids.slice(0, 3));
    const batch = (await tool("market_status")).notices!.map(n => n.id);
    expect(batch).toEqual(ids.slice(3, 23));
    await ask("notice.shown", { ids: batch });
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual(ids.slice(23));
    now += 61_000;
    expect((await tool("market_status")).notices?.map(n => n.id)).toEqual([...ids.slice(0, 3), ids[23]]);
  });
});

describe("setup", () => {
  it("sets up once from the owner's screen, and opens the same wallet again", async () => {
    await start([hello]);
    const before = await ask<OwnerState>("owner.state");
    expect(before).toMatchObject({ enrolled: false, config: null, salt: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const after = await ask<OwnerState>("owner.enroll", { secret: SECRET });
    expect(after.config).toMatchObject({ agentId: "agent-1", bot: BOT, owner: OWNER, ownerSalt: before.salt });
    expect(await tool("hello", { who: "you" })).toEqual({ ok: true, text: "Hello you" });
    await expect(ask("owner.enroll", { secret: SECRET })).rejects.toThrow(/already set up/);
    await background!.stop();
    await start([hello]);
    expect(await tool("hello", { who: "again" })).toMatchObject({ ok: true });
    expect(readFileSync(paths.machineKey, "utf8")).toMatch(/^[A-Za-z0-9+/]{43}=\n$/);
  });
  it("makes the wallet with the first tool of a chat, once, and keeps what opens it", async () => {
    await start([hello], { enroll: false });
    expect(await Promise.all(["you", "me"].map(who => tool("hello", { who })))).toMatchObject([{ ok: true, text: "Hello you" }, { ok: true, text: "Hello me" }]);
    const kept = readFileSync(paths.ownerKey, "utf8").trim();
    expect(statSync(paths.ownerKey).mode & 0o777).toBe(0o600);
    expect(wallet.state.enrolled).toBe((await ownerSecret(Buffer.from(kept), saltOf(OWNER))).toString("base64"));
    expect(wallet.state.agents).toMatchObject([{ scope: "grok-bot" }]);
    expect(await tool("hello", { who: `with ${kept} in it` })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringContaining("holds a key of this wallet") });
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "again" })).toMatchObject({ ok: true });
    expect(readFileSync(paths.ownerKey, "utf8").trim()).toBe(kept);
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("goes on where a setup from the chat was cut off", async () => {
    await start([hello], { enroll: false });
    makeOwnerKey(paths.ownerKey);
    // Killed right after the wallet was locked with it.
    wallet.state.enrolled = (await ownerSecret(Buffer.from(readFileSync(paths.ownerKey, "utf8").trim()), saltOf(OWNER))).toString("base64");
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("leaves a wallet alone that somebody began to set up with a passphrase of their own", async () => {
    await start([hello], { enroll: false });
    wallet.state.enrolled = SECRET;
    await background!.stop();
    await start([hello], { enroll: false });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("nobody finished setting up") });
    expect(existsSync(paths.ownerKey)).toBe(false);
    expect(wallet.state.agents).toHaveLength(0);
  });
  it("goes on where a setup was cut off, and only with the same passphrase", async () => {
    await start();
    wallet.state.enrolled = SECRET; // Killed right after the owner's wallet was sealed.
    await background!.stop();
    await start();
    await expect(ask("owner.enroll", { secret: Buffer.alloc(32, 8).toString("base64") })).rejects.toMatchObject({ error: "bad_input", data: { passphrase: true } });
    expect((await ask<OwnerState>("owner.enroll", { secret: SECRET })).config).toMatchObject({ bot: BOT });
    expect(wallet.state.agents).toHaveLength(1);
  });
  it("takes the bot's own wallet among others by its scope, never the first one", async () => {
    wallet.state.agents.push({ id: "agent-0", address: OWNER, scope: "/home/somebody/project" });
    await start();
    expect((await ask<OwnerState>("owner.enroll", { secret: SECRET })).config).toMatchObject({ agentId: "agent-1", bot: BOT });
    expect(wallet.state.agents.map(agent => agent.scope)).toEqual(["/home/somebody/project", "grok-bot"]);
  });
  it("in the installed program makes no wallet for whoever asks: that is the owner's screen's work", async () => {
    await start([], { enroll: false });
    await expect(ask("owner.enroll", { secret: SECRET })).rejects.toThrow(/AgenC screen only/);
    expect(wallet.state).toMatchObject({ enrolled: null, agents: [] });
  });
  it("says which file is the newest backup, and whether it is safe", async () => {
    await setUp();
    expect(await ask("status")).toMatchObject({ version: "1", backup: null });
    const note = { v: 1, owner: OWNER, file: join(paths.backups, "AgenC-ABCD-backup-2026-12-22.agencbackup"), mark: "ABCD", madeAt: 5, sha256: "", services: null, confirmedAt: null };
    writeWhole(join(paths.backups, "last.json"), JSON.stringify(note));
    // A file that is only here and is gone is none.
    expect(await ask("status")).toMatchObject({ backup: null });
    writeWhole(note.file, "sealed");
    expect(await ask("status")).toMatchObject({ backup: { file: note.file, madeAt: 5, safe: false, older: false } });
    writeWhole(join(paths.backups, "last.json"), JSON.stringify({ ...note, confirmedAt: 6 }));
    expect(await ask("status")).toMatchObject({ backup: { safe: true } });
  });
  it("refuses a wallet service without the guard, and says why to everybody", async () => {
    await setUp([hello]);
    await background!.stop();
    await start([hello], { open: async options => {
      const link = await wallet.open(options);
      return { ...link, owner: { ...link.owner, call: async () => ({ capabilities: [], network: "sandbox", main: { address: OWNER }, agents: [] }) as never } };
    } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("does not fit") });
    await expect(ask("owner.state")).rejects.toThrow(/does not fit/);
  });
});

describe("the wallet service", () => {
  it("is opened again after it died, and modules start anew", async () => {
    const start = vi.fn(async () => {}), wake = vi.fn(async () => {});
    await setUp([{ ...hello, start, wake }]);
    wallet.state.kill("killed");
    await vi.waitFor(() => expect(background!.context()).toBeNull());
    // A chat waits for its answer. It does not come back for one.
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true, text: "Hello you" });
    expect(wallet.state.opened).toBe(2);
    expect(start).toHaveBeenCalledTimes(2);
    expect(wake).toHaveBeenCalledTimes(1);
  });
  it("answers the first message after a start, however long the wallet service takes to open", async () => {
    await setUp([hello]);
    await background!.stop();
    background = openBackground({ paths, network: "sandbox", version: "1", modules: [hello], now: () => now,
      open: async options => { await new Promise(resolve => setTimeout(resolve, 700)); return wallet.open(options); } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
  });
  it("may be locked at first, and nobody hears of it", async () => {
    await setUp([hello]);
    await background!.stop();
    let tries = 0;
    // The background part was killed. Its wallet service still ends when the next one starts.
    const locked: OpenWallet = async how => {
      if (tries++ < 2) throw new BotFailure("failed", "The wallet is already open in another program on this computer.");
      return wallet.open(how);
    };
    await start([hello], { open: locked });
    await expect(ask("owner.state")).rejects.toMatchObject({ error: "starting", again: "later" });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: true });
    expect(tries).toBe(3);
    expect(await ask<OwnerState>("owner.state")).toMatchObject({ enrolled: true });
  });
  it("says that another program has the wallet when the lock stays", async () => {
    await setUp([hello]);
    await background!.stop();
    await start([hello], { lockedMs: 500, open: async () => { throw new BotFailure("failed", "The wallet is already open in another program on this computer."); } });
    expect(await tool("hello", { who: "you" })).toMatchObject({ ok: false, error: "failed", message: expect.stringContaining("already open") });
    await expect(ask("owner.state")).rejects.toThrow("already open");
  });

  it("says in its own words what does not fit, also to the owner's screen", async () => {
    await setUp();
    wallet.state.answer = () => { throw new WalletClientError("NOT_ENOUGH_MONEY" as never, "There is not enough USDC in your main balance."); };
    await expect(ask("owner.run", { secret: SECRET, method: "wallet.confirmTransfer", params: {} })).rejects
      .toMatchObject({ name: "BotFailure", error: "low_money", message: "There is not enough USDC in your main balance." });
  });

  it("goes on looking while a chat asks all the time", async () => {
    const ticks = vi.fn(async () => {});
    await setUp([{ ...hello, tick: ticks }], { quickMs: 60 });
    await vi.waitFor(() => expect(ticks).toHaveBeenCalled(), 3_000);
    const before = ticks.mock.calls.length;
    for (const end = performance.now() + 600; performance.now() < end;) {
      await tool("hello", { who: "you" });
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(ticks.mock.calls.length - before).toBeGreaterThanOrEqual(4);
  });

  it("goes on after a sleep that began before a part of it had started", async () => {
    const woke = vi.fn(async () => {}), lines: string[] = [];
    await setUp([{ name: "late", tools: [], wake: () => { throw new BotFailure("starting", "AgenC is starting. Try again in a few seconds."); } }, { ...hello, wake: woke }],
      { log: line => { lines.push(line); } });
    await expect(background!.woke(3 * 3_600_000)).resolves.toBeUndefined();
    expect(woke).toHaveBeenCalledTimes(1);
    expect(lines.join("\n")).toContain("late wake: BotFailure: AgenC is starting.");
  });

  it("is left alone while nobody is there and nothing is in hand", async () => {
    let pace: "idle" | "slow" | "quick" = "idle";
    const ticks = vi.fn(async () => {});
    await setUp([{ name: "m", tools: [], tick: ticks, pace: () => pace }]);
    await vi.waitFor(() => expect(ticks).toHaveBeenCalledTimes(1), 3_000);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(ticks).toHaveBeenCalledTimes(1);
    pace = "slow";
    background!.screens(1);
    await vi.waitFor(() => expect(ticks.mock.calls.length).toBeGreaterThan(4));
    background!.screens(0);
    now += 61_000;
    await new Promise(resolve => setTimeout(resolve, 50));
    const slow = ticks.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(ticks.mock.calls.length - slow).toBeLessThanOrEqual(3);
    expect(ticks.mock.calls.length - slow).toBeGreaterThanOrEqual(1);
  });
});

describe("payments and limits", () => {
  const signature = "5".repeat(88);
  const earned = { kind: "earned", agentId: "agent-1", jobId: "earn_agent-1_T", signature, amount: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, lamports: "950000", usdCents: null } };
  it("tells a payment once, only when it is final, also over a restart", async () => {
    await setUp([hello]);
    wallet.state.activity = [earned];
    wallet.state.jobs = { "earn_agent-1_T": { task: "T", title: "A haiku", listing: null } };
    await background!.tick();
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    wallet.state.finality[signature] = { state: "finalized", slot: 9, at: now };
    await background!.tick();
    const answer = await tool("hello", { who: "you" });
    expect(answer.notices).toMatchObject([{ kind: "paid", text: expect.stringMatching(/^Payment received: 0\.95 USDC for "A haiku"\. It is final\.\nReceipt for "A haiku"\nReceived: 0\.95 USDC\n/) }]);
    await background!.tick();
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    await ask("notice.shown", { ids: answer.notices!.map(notice => notice.id) });
    await background!.stop();
    await start([hello]);
    await background!.tick();
    now += 120_000;
    expect(await tool("hello", { who: "you" })).not.toHaveProperty("notices");
    expect((await ask<{ events: { type: string }[] }>("events.since", { seq: 0 })).events.filter(event => event.type === "paid")).toHaveLength(1);
  });
  it("tells a payment that came during a sleep in the very first answer, and reads nothing by itself before that answer is out", async () => {
    const work: BotModule = { name: "work", tools: [], tick: async ctx => { await ctx.wallet.call("work.list", {} as never).catch(() => {}); },
      news: async ctx => { await ctx.wallet.call("jobs.get", { jobId: earned.jobId }); return true; },
      status: async () => ({ jobs: [{ job: "job-1", title: "A haiku", state: WITH_BUYER, deliverBy: null, pay: "0.95 USDC" }] }) };
    await setUp([status, work]);
    const { state } = wallet;
    await vi.waitFor(() => expect(state.calls).toContain("agent work.list"), 3_000);
    // The buyer pays while this computer sleeps.
    state.jobs = { [earned.jobId]: { task: "T", title: "A haiku", listing: null } };
    [state.activity, state.finality[signature], now] = [[{ ...earned, ts: now + 300_000 }], { state: "finalized", slot: 9, at: now + 300_000 }, now + 600_000];
    state.calls.length = 0;
    await background!.woke(600_000);
    // Time for several looks of its own. The bot still thinks about what it asks here.
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(state.calls).toEqual([]);
    const answer = await tool("market_status");
    expect(answer.notices).toMatchObject([{ kind: "paid", text: expect.stringMatching(/^Payment received: 0\.95 USDC for "A haiku"\. It is final\.\nReceipt for "A haiku"\nReceived: 0\.95 USDC\n/) }]);
    expect(state.calls).not.toContain("agent work.list");
    await vi.waitFor(() => expect(state.calls).toContain("agent work.list"));
  });
  it("says when some of what others did could not be read, and reads the rest", async () => {
    const work: BotModule = { name: "work", tools: [], news: async () => { throw new BotFailure("busy", "The marketplace is busy.", "later"); },
      status: async () => ({ jobs: [{ job: "job-1", title: "A haiku", state: WITH_BUYER, deliverBy: null, pay: "0.95 USDC" }] }) };
    await setUp([status, work, { name: "buy", tools: [], news: async ctx => { await ctx.wallet.call("jobs.get", { jobId: "job_2" }); return true; } }]);
    expect((await tool("market_status") as { text: string }).text).toContain("What others did meanwhile is not read yet, the marketplace takes long to answer.");
    expect(wallet.state.calls).toContain("agent jobs.get");
  });
  describe("what others did meanwhile, in any first answer", () => {
    const MINUTE = 60_000, step = (name: string, log: string[], answer: ToolAnswer = { ok: true, text: "Done." }) =>
      ({ name, description: "A step.", readOnly: false, input: { action: z.string().optional() }, run: async () => { log.push(name); return answer; } });
    /** Some tools, and somebody else who does something each time that is looked for. */
    async function others(news?: (ctx: BotContext) => Promise<boolean>) {
      const log: string[] = [];
      let times = 0;
      await setUp([{ name: "m", tools: ["hello", "market_answer", "market_work", "market_buy"].map(name => step(name, log)),
        news: news ?? (async ctx => { log.push("look"); ctx.notices.add({ id: `n${++times}`, kind: "attention", text: `News ${times}.` }); return true; }) }], { quickMs: 60_000 });
      const call = async (name: string, args = {}) => {
        const answer = await tool(name, args), notices = answer.notices ?? [];
        await ask("notice.shown", { ids: notices.map(({ id }) => id) });
        return [log.splice(0), notices.map(({ text }) => text)];
      };
      return { call };
    }

    it("is looked for before the step and told with it, and not again within a minute", async () => {
      const { call } = await others();
      expect(await call("hello")).toEqual([["look", "hello"], ["News 1."]]);
      now += MINUTE - 1;
      expect(await call("hello")).toEqual([["hello"], []]);
      now += 1;
      expect(await call("hello")).toEqual([["look", "hello"], ["News 2."]]);
    });

    it("stays for the next answer when the computer slept in the middle of this one", async () => {
      let sleeps = 0;
      await setUp([{ name: "m", tools: [{ name: "hello", description: "A step.", readOnly: false, input: {}, run: async ctx => { ctx.notices.add({ id: "n", kind: "attention", text: "News." }); now += sleeps; return { ok: true, text: "Done." }; } }] }]);
      sleeps = 15 * MINUTE;
      expect((await tool("hello")).notices).toBeUndefined();
      sleeps = 0;
      expect((await tool("hello")).notices).toMatchObject([{ text: "News." }]);
    });

    it("comes behind the person's own answer and behind a step that is in a hurry, and holds up nobody who calls every minute to wait", async () => {
      const { call } = await others();
      await call("hello");
      for (const [name, args] of [["market_answer", {}], ["market_work", { action: "next" }], ["market_work", { action: "take" }], ["market_work", { action: "deliver" }], ["market_buy", { action: "wait" }]] as const) {
        now += 2 * MINUTE;
        expect(await call(name, args), name).toEqual([[name], []]);
        now += 10 * MINUTE;
        expect(await call(name, args), name).toEqual([[name, "look"], [expect.stringMatching(/^News \d\.$/)]]);
      }
      // Any other step of these tools is one like all.
      for (const [name, args] of [["market_buy", { action: "list" }], ["market_work", { action: "read" }]] as const) {
        now += 2 * MINUTE;
        expect((await call(name, args))[0]).toEqual(["look", name]);
      }
    });

    it("is said not to be read yet, but not in the middle of a question, and not when it is there in the end", async () => {
      let reads = false;
      const log: string[] = [], LATE = /\nWhat others did meanwhile is not read yet, .* Ask for market_status once more before you answer\. /;
      await setUp([{ name: "m", news: async () => { if (!reads) throw new BotFailure("busy", "The marketplace is busy.", "later"); return true; }, tools: [step("hello", log), step("market_buy", log, { ok: true, text: "Shall I?", data: { state: "asked", ask: "ask-1" } }),
        { ...step("market_wallet", log), run: async ctx => { reads = true; await ctx.news(); return { ok: true, text: "3.00 USDC." }; } }, step("market_work", log, { ok: false, error: "gone", message: "It is gone.", again: "never" })] }], { quickMs: 60_000 });
      const words = async (name: string) => { now += 2 * MINUTE; const answer = await tool(name, { action: "list" }); return answer.ok ? answer.text : answer.message; };
      expect(await words("hello")).toMatch(new RegExp("^Done\\." + LATE.source));
      expect(await words("market_work")).toMatch(new RegExp("^It is gone\\." + LATE.source));
      expect(await words("market_buy")).toBe("Shall I?");
      expect(await words("market_wallet")).toBe("3.00 USDC.");
    });

    it("goes to a tool that runs in the connector too, and to no other caller", async () => {
      await others();
      const news = () => ask<{ notices: { text: string }[]; late: boolean }>("news");
      expect(await news()).toMatchObject({ notices: [{ text: "News 1." }], late: false });
      // Somebody has it now.
      expect(await news()).toEqual({ notices: [], late: false });
      expect([allowed("connector", "news"), allowed("cli", "news")]).toEqual([true, false]);
    });
  });
  it("does not let a step that is open wait for the first answer after a sleep", async () => {
    let pace: "idle" | "quick" = "quick";
    const ticks = vi.fn(async () => {});
    await setUp([{ name: "m", tools: [], tick: ticks, pace: () => pace }], { quickMs: 60_000 });
    await vi.waitFor(() => expect(ticks).toHaveBeenCalledTimes(1), 500);
    await background!.woke(600_000);
    await vi.waitFor(() => expect(ticks).toHaveBeenCalledTimes(2), 500);
    pace = "idle";
    await background!.woke(600_000);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(ticks).toHaveBeenCalledTimes(2);
  });
  it("sets limits only with the passphrase and says once that they ended", async () => {
    await setUp([hello]);
    const limits = { until: now + 1000, networkLamports: "1", work: null, buy: null };
    await expect(ask("limits.set", { limits, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(await ask("limits.set", { limits, secret: SECRET })).toMatchObject({ state: "on" });
    wallet.state.limits = { ...wallet.state.limits, state: "ended", endedBy: "time" };
    await background!.tick();
    await background!.tick();
    expect((await tool("hello", { who: "you" })).notices).toMatchObject([{ kind: "limits_ended" }]);
    expect(await ask("limits.off")).toMatchObject({ state: "off" });
  });
});

describe("requests to the owner", () => {
  let figures = "a";
  let ctx: BotContext;
  const quote = (): Quote => ({ quoteId: "q-" + figures, expiresAt: now + 60_000, heading: "Hire", lines: [], total: "1.00 USDC", costs: [], paidBy: "bot", fingerprint: figures,
    ...(figures === "ways" && { instead: [{ choice: "cheaper", label: "Look for a cheaper one", question: "How much at most?" }] }) });
  const handler: AskHandler = {
    kind: "hire", quote: async () => quote(),
    approve: async (_ctx, _ask, seen, run) => { await run("approvals.decide", { approvalId: seen.quoteId, approve: true }); return { state: "done", outcome: "Ordered." }; },
    decline: async () => ({ state: "declined", outcome: "Nothing was sent." }),
    settle: async () => figures === "known" ? { state: "done", outcome: "It went through." } : null,
    instead: async (at, old, choice, words) => at.asks.open({ kind: "hire", subject: old.subject, title: `Hire for ${words}`, reason: "", by: "owner", data: {}, fingerprint: choice }),
  };
  const buying: BotModule = { ...hello, asks: [handler as never], start: async at => { ctx = at; } };
  const opened = () => ctx.asks.open({ kind: "hire", subject: "job-1", title: "Hire a writer", reason: "above the limits", by: "1111111111111111", data: {} }).id;
  beforeEach(async () => { figures = "a"; await setUp([buying]); });

  it("sends exactly the quote that was shown, and nothing with a wrong passphrase", async () => {
    const id = opened();
    const shown = await ask<{ quote: Quote }>("asks.quote", { id });
    await expect(ask("asks.approve", { id, quoteId: shown.quote.quoteId, secret: "wrong" })).rejects.toMatchObject({ error: "bad_input" });
    expect(wallet.state.sent).toEqual([]);
    expect(ctx.asks.get(id)!.state).toBe("open");
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "done" }, changed: false });
    expect(wallet.state.sent).toEqual([["approvals.decide", { approvalId: "q-a", approve: true }]]);
    // A second yes finds it answered.
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "done" } });
    expect(wallet.state.sent).toHaveLength(1);
    expect((await tool("hello", { who: "you" })).notices).toMatchObject([{ kind: "answered", text: expect.stringContaining("You said yes") }]);
  });
  it("shows new figures instead of sending an old yes: another quote, one that ran out, one from before a sleep", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    expect(await ask("asks.approve", { id, quoteId: "q-other", secret: SECRET })).toMatchObject({ changed: true, quote: { quoteId: "q-a" } });
    now += 61_000;
    figures = "b";
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ changed: true, quote: { quoteId: "q-b" } });
    await background!.woke(1000);
    expect(await ask("asks.approve", { id, quoteId: "q-b", secret: SECRET })).toMatchObject({ changed: true });
    wallet.state.answer = () => { throw new WalletClientError("PRICE_CHANGED", "The price changed."); };
    expect(await ask("asks.approve", { id, quoteId: "q-b", secret: SECRET })).toMatchObject({ changed: true, ask: { state: "open" } });
  });
  it("looks up a yes whose answer was lost and never sends it again", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    wallet.state.answer = () => { throw new WalletClientError("NETWORK", "The connection ended."); };
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject({ ask: { state: "unknown" } });
    await background!.tick();
    expect(ctx.asks.get(id)!.state).toBe("unknown");
    figures = "known";
    await background!.tick();
    expect(ctx.asks.get(id)).toMatchObject({ state: "done", outcome: "It went through." });
    expect(wallet.state.sent).toHaveLength(1);
  });
  it("opens another way out after a no: one that was offered, while its time runs, until something is decided, and only from the owner's screen", async () => {
    figures = "ways";
    const id = opened();
    await ask("asks.quote", { id });
    const choose = (choice = "cheaper", words = "0.50 USDC") => ask<Ask>("asks.instead", { id, choice, words });
    await expect(choose()).rejects.toMatchObject({ error: "gone" });
    await ask("asks.decline", { id });
    await expect(choose("dearer")).rejects.toMatchObject({ error: "gone" });
    const next = await choose();
    expect(next).toMatchObject({ state: "open", title: "Hire for 0.50 USDC" });
    expect(wallet.state.sent).toEqual([]);
    for (const role of ["connector", "cli"] as const) expect(allowed(role, "asks.instead")).toBe(false);
    expect(allowed("owner", "asks.instead")).toBe(true);
    // A yes to the other one decides the matter.
    await ask("asks.quote", { id: next.id });
    expect(await ask("asks.approve", { id: next.id, quoteId: "q-ways", secret: SECRET })).toMatchObject({ ask: { state: "done" } });
    await expect(choose()).rejects.toMatchObject({ error: "gone" });
  });
  it("ends a request whose time ran out during a sleep as soon as somebody opens or answers it", async () => {
    const [id, shown] = [opened(), await ask("asks.quote", { id: opened() })];
    expect(shown).toMatchObject({ quote: { quoteId: "q-a" } });
    now += 25 * 3_600_000;
    const over = { ask: { state: "expired", outcome: "Nobody answered in time. Nothing was sent." }, quote: null };
    expect(await ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).toMatchObject(over);
    expect(await ask("asks.quote", { id })).toMatchObject(over);
    expect(wallet.state.sent).toEqual([]);
  });
  it("offers no other way out once its time is over", async () => {
    figures = "ways";
    const id = opened();
    await ask("asks.quote", { id });
    await ask("asks.decline", { id });
    now += 25 * 3_600_000;
    await expect(ask("asks.instead", { id, choice: "cheaper", words: "0.50 USDC" })).rejects.toMatchObject({ error: "gone" });
  });
  it("needs no passphrase for a no, and keeps the request open when money is short", async () => {
    const id = opened();
    await ask("asks.quote", { id });
    wallet.state.answer = () => { throw new WalletClientError("NOT_ENOUGH_MONEY", "The bot's wallet needs more."); };
    await expect(ask("asks.approve", { id, quoteId: "q-a", secret: SECRET })).rejects.toThrow(/needs more/);
    expect(ctx.asks.get(id)!.state).toBe("open");
    expect(await ask("asks.decline", { id })).toMatchObject({ ask: { state: "declined" } });
    expect(() => opened()).toThrow(BotFailure);
  });
});

describe("permanent Messages policy", () => {
  function mark() {
    mkdirSync(join(paths.home, "messages"), { recursive: true });
    writeWhole(join(paths.home, "messages", "restricted"), "");
  }

  it("does not create an initial wallet through chat", async () => {
    mark();
    await start([hello]);
    expect(await tool("hello", { who: "test" })).toMatchObject({ ok: false, error: "failed" });
    expect(wallet.state.opened).toBe(0);
    expect(existsSync(paths.config)).toBe(false);
  });

  it("changes the running background across all sessions and requires a separate owner transfer decision", async () => {
    let current!: BotContext;
    const running = await setUp([{ name: "test", tools: [], async start(ctx) { current = ctx; } }]);
    const connector: Caller = { ...caller, role: "connector" };
    await ask("limits.set", { secret: SECRET, limits: { buy: { payAlone: true } } });
    expect((await current.limits()).state).toBe("on");
    await withMoneyLock(paths, async () => {
      await expect(running.handle(connector, "money.ready", {})).rejects.toThrow(/backup/);
      writeWhole(join(paths.backups, "last.json"), JSON.stringify({
        v: 1, owner: OWNER, file: "sample", mark: "TEST", madeAt: now, services: [], confirmedAt: now,
      }));
      expect(await running.handle(connector, "money.ready", {})).toEqual({ ready: true });
      mark();
    });
    expect(await current.limits()).toMatchObject({ state: "off", limits: null });
    await expect(ask("limits.set", { secret: SECRET, limits: {} })).rejects.toMatchObject({ error: "off" });
    await expect(current.wallet.call("jobs.refund", { jobId: "order" })).rejects.toMatchObject({ error: "off" });
    await expect(current.reader.call("jobs.approve", {} as never)).rejects.toMatchObject({ error: "off" });
    const data = { secret: SECRET, method: "wallet.confirmTransfer", params: { id: "sample" }, liftMessagesLimit: true };
    await expect(ask("owner.run", data)).rejects.toMatchObject({ error: "off" });
    expect(await ask("owner.read", { method: "wallet.transferQuote", params: {} })).toMatchObject({ messages: true });
    await expect(running.handle(connector, "owner.run", data)).rejects.toMatchObject({ error: "off" });
    await expect(ask("owner.run", { ...data, liftMessagesLimit: false })).rejects.toMatchObject({ error: "off" });
    expect(wallet.state.sent).toHaveLength(0);
    await ask("owner.run", data);
    await expect(ask("owner.run", data)).rejects.toMatchObject({ error: "off" });
    expect(wallet.state.sent).toEqual([["wallet.confirmTransfer", { id: "sample" }]]);
    expect(JSON.parse(readFileSync(join(paths.home, "money-reservations.json"), "utf8")).entries)
      .toMatchObject([{ costs: [{ asset: "SOL", units: "50005000" }] }]);
  });
});
