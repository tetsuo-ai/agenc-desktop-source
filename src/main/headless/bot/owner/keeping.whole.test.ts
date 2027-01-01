/**
 * The wallet from the chat alone: the whole program with the genuine wallet service, and nobody opens a screen. The network
 * on this computer says that every address is empty, except where a test puts money.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SOON_MS } from "../background/chat.js";
import { openService } from "../background/wallet.js";
import type { BotConfig, ToolAnswer } from "../contract.js";
import { botPaths } from "../paths.js";
import { makeKey } from "../store/key.js";
import { newRecoveryCode } from "./code.js";
import { Home } from "./home.js";
import { guard, openAgain } from "./making.js";
import { ownerSecret, saltOf } from "./secret.js";
import { emptyNetwork, type EmptyNetwork } from "./testing/emptyNetwork.js";
import { buildPrograms, Computer, walletService, type Person } from "./testing/person.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

const PASS = "correct Horse battery 9", CHAT = "the conversation of the person", LONG = 120_000;
type Answer = ToolAnswer & { data: Record<string, any> };
const words = (answer: ToolAnswer): string => answer.ok ? answer.text : answer.message;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

let base: string;
let programs: ReturnType<typeof buildPrograms>;
let net: EmptyNetwork;
const computers: Computer[] = [];
const people: Person[] = [];
const newComputer = (): Computer => {
  const computer = new Computer(base, programs);
  writeFileSync(join(computer.home, "secret", "connection.json"), JSON.stringify({ url: net.url }), { mode: 0o600 });
  computers.push(computer);
  return computer;
};
const wallet = (computer: Computer, action: string, more: Record<string, unknown> = {}): Promise<Answer> => computer.tool("market_wallet", { action, ...more }, CHAT);
/** The person thinks for a moment. An answer that comes at once is none. */
const say = async (computer: Computer, asked: Answer, answer = "yes"): Promise<Answer> => { await wait(SOON_MS + 200); return computer.tool("market_answer", { ask: asked.data.ask, answer }, CHAT); };
const configOf = (computer: Computer): BotConfig | null => {
  const file = join(computer.home, "config.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as BotConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};
const staged = (computer: Computer): string[] => existsSync(computer.home) ? readdirSync(computer.home).filter((name) => name.startsWith("new-")) : [];
const earlier = (computer: Computer): string[] => existsSync(join(computer.home, "earlier")) ? readdirSync(join(computer.home, "earlier")).map((name) => join(computer.home, "earlier", name)) : [];
const inPlace = (computer: Computer, ...parts: string[]): boolean => existsSync(join(computer.home, ...parts));
/** The background part answers, with the wallet that is there now. */
const ready = (computer: Computer): Promise<void> => vi.waitFor(async () => expect(await computer.tool("market_status", {}, CHAT)).toMatchObject({ ok: true, data: { setup: true, ready: true } }), { timeout: LONG, interval: 500 });
const kill = (computer: Computer): boolean => process.kill((JSON.parse(readFileSync(join(computer.home, "run", "alive.json"), "utf8")) as { pid: number }).pid, "SIGKILL");
/** The file goes to another computer, as a chat brings it there. */
const bring = (file: string, to: Computer): void => { mkdirSync(join(to.home, "..", "Downloads"), { recursive: true }); cpSync(file, join(to.home, "..", "Downloads", basename(file))); };

/** As on every computer until now: made on the AgenC screen, with its backup there. */
async function withPassphrase(computer: Computer): Promise<{ owner: string; bot: string; code: string }> {
  const person = computer.person(["--here"], { columns: 70, rows: 24 });
  people.push(person);
  await person.see("Set up the wallet for your bot");
  await person.choose("1");
  for (const time of ["first", "second"]) { await person.see(`Your passphrase, ${time} time`); await person.enter(PASS); }
  await person.see("Saved. Your wallet is ready.", LONG);
  await person.choose(" ");
  await person.see("A backup is a file", 60_000);
  await person.choose("1");
  await person.see("Your recovery code");
  const code = person.text.match(/[0-9A-Z]{4}(?: {2}[0-9A-Z]{4}){2,3}/g)!.join("  ").split(/\s+/).join("-");
  await person.choose("1");
  await person.see("Make the backup");
  await person.enter(PASS);
  await person.see("Now get the file off this computer", LONG);
  await person.hangUp();
  const { owner, bot } = configOf(computer)!;
  return { owner, bot, code };
}

/** Each is there right after a step of the change. The process is killed at that moment. */
const STEPS: readonly (readonly [string, (computer: Computer, before: BotConfig | null) => boolean])[] = [
  ["the new key is written", (computer) => staged(computer).some((name) => inPlace(computer, name, "secret", "machine.key"))],
  ["the wallet is made", (computer) => staged(computer).some((name) => inPlace(computer, name, "wallet", "mainnet", "vault.json"))],
  ["the move begins", (computer, before) => staged(computer).some((name) => inPlace(computer, name, "ready.json")) || configOf(computer)?.owner !== before?.owner],
  ["the wallet is in its place", (computer, before) => {
    const current = configOf(computer);
    return current !== null && current.owner !== before?.owner;
  }],
];
/** The first wallet is made in its place. */
const FIRST: typeof STEPS = [
  ["AgenC starts", (computer) => inPlace(computer, "run", "alive.json")],
  ["the passphrase is kept", (computer) => inPlace(computer, "secret", "owner.key")],
  ["the wallet is locked", (computer) => inPlace(computer, "secret", "owner.key") && inPlace(computer, "wallet", "mainnet", "vault.json")],
  ["the settings are written", (computer) => inPlace(computer, "config.json")],
];
async function killedAt(computer: Computer, there: (computer: Computer, before: BotConfig | null) => boolean, work: () => Promise<unknown>): Promise<void> {
  const before = configOf(computer);
  const done = work().catch(() => undefined);
  for (const end = Date.now() + LONG; !there(computer, before); await wait(1)) if (Date.now() > end) throw new Error("It never came to that.");
  kill(computer);
  await done;
}

describe.skipIf(walletService === null)("the wallet from the chat", () => {
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "agenc-chat-"));
    programs = buildPrograms(base);
    net = await emptyNetwork();
  });
  afterAll(async () => {
    await Promise.all(people.filter(({ exit }) => exit === null).map((person) => person.kill()));
    await Promise.all(computers.map((computer) => computer.stop()));
    net.close();
    rmSync(base, { recursive: true, force: true });
  });

  it("is made with the first question, goes into a backup, and is back on another computer with the file and the code", async () => {
    const first = newComputer();
    expect(await wallet(first, "show")).toMatchObject({ ok: true });
    const { owner, bot } = configOf(first)!;
    const made = await wallet(first, "backup");
    expect(made).toMatchObject({ ok: true, data: { state: "made" } });
    const { file, code } = made.data as { file: string; code: string };
    expect(words(made)).toContain(code);
    // Whoever got only one of the two and asks once more gets what fits to it.
    expect((await wallet(first, "backup")).data).toEqual(made.data);
    const inNoFile = (computer: Computer) => { for (const entry of readdirSync(computer.home, { recursive: true, withFileTypes: true })) if (entry.isFile()) expect(readFileSync(join(entry.parentPath, entry.name), "latin1"), entry.name).not.toContain(code); };
    inNoFile(first);
    expect(await first.tool("market_status", {}, CHAT)).toMatchObject({ data: { backup: { file, safe: "only when the person has both, its file and its code", older: false } } });

    const second = newComputer();
    bring(file, second);
    // The first message there makes a wallet. Nothing was ever in it, so nobody is asked.
    const back = await wallet(second, "restore", { code: code.toLowerCase().replaceAll("-", " ") });
    expect(back).toMatchObject({ ok: true, data: { state: "done", address: bot } });
    await ready(second);
    expect(configOf(second)).toMatchObject({ owner, bot });
    expect(inPlace(second, "secret", "owner.key")).toBe(true);
    inNoFile(second);
    expect(staged(second)).toEqual([]);
    expect(words(await wallet(second, "show"))).toContain(bot);
    expect(await second.tool("market_status", {}, CHAT)).toMatchObject({ data: { backup: { safe: true, older: false } } });
  });

  it("takes the place of one with a passphrase, without that passphrase, after one question, and keeps it whole", async () => {
    const computer = newComputer();
    const { owner, bot } = await withPassphrase(computer), old = { owner, bot };
    net.sol.set(old.owner, 5_000_000);
    expect(words(await wallet(computer, "backup"))).toMatch(/AgenC screen\. .* When they want that file, attach it: \S+\.agencbackup$/);
    const asked = await wallet(computer, "new");
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(words(asked)).toContain("0.005 SOL");
    expect(configOf(computer)).toMatchObject(old);
    const done = await say(computer, asked);
    expect(done).toMatchObject({ ok: true, data: { state: "done" } });
    await ready(computer);
    const now = configOf(computer)!;
    expect([now.owner, now.bot]).not.toContain(old.owner);
    expect(words(done)).toContain(now.bot);
    expect(await wallet(computer, "backup")).toMatchObject({ ok: true, data: { state: "made" } });
    // The old one lies aside with all it has, and its passphrase opens it.
    const [aside] = earlier(computer), again = new Home(botPaths(join(base, "again", ".agenc-market")));
    cpSync(aside!, again.paths.home, { recursive: true });
    again.prepare();
    const open = openService({ argv: [process.execPath, programs.service], line: { rpcUrl: net.url } });
    expect(await openAgain({ home: again, network: "mainnet", open, log: () => {} }, Buffer.from(PASS))).toMatchObject({ owner: old.owner, bot: old.bot });
  });

  it("takes the place of the same one with a passphrase, so that this wallet and its money go on in the chat", async () => {
    const computer = newComputer(), { owner, bot, code } = await withPassphrase(computer);
    net.sol.set(owner, 5_000_000);
    const asked = await wallet(computer, "restore", { code });
    expect(asked).toMatchObject({ ok: true, data: { state: "asked" } });
    expect(words(asked)).toContain("\nIt is the same wallet, as it was at that time.\nThe one that is here has 0.005 SOL.\nIt stays on this computer, in a folder of its own, and its backup and its passphrase open it again.\n");
    expect(await say(computer, asked)).toMatchObject({ ok: true, data: { state: "done", address: bot } });
    await ready(computer);
    expect(configOf(computer)).toMatchObject({ owner, bot });
    expect(inPlace(computer, "secret", "owner.key")).toBe(true);
    expect(earlier(computer)).toHaveLength(1);
    // What lies in the person's own wallet beside the bot's is seen with the first look, and asked about.
    expect((await computer.tool("market_status", {}, CHAT)).data.asks).toMatchObject([{ kind: "gather", title: "Bring over the person's 0.005 SOL" }]);
    // Its new passphrase is AgenC's own, and it opens what only an owner may do.
    expect(await wallet(computer, "backup")).toMatchObject({ ok: true, data: { state: "made" } });
  });

  it.each(STEPS)("is a whole one, the old or the new, when the process is killed while %s", async (_name, there) => {
    const computer = newComputer();
    await wallet(computer, "show");
    const before = configOf(computer)!;
    await killedAt(computer, there, () => wallet(computer, "new"));
    await ready(computer);
    const now = configOf(computer)!;
    expect(staged(computer)).toEqual([]);
    expect(earlier(computer)).toHaveLength(now.owner === before.owner ? 0 : 1);
    expect(words(await wallet(computer, "show"))).toContain(now.bot);
    expect(await wallet(computer, "backup")).toMatchObject({ ok: true });
  });

  it.each(FIRST)("is made once when the first setup is killed while %s", async (_name, there) => {
    const computer = newComputer();
    await killedAt(computer, there, () => wallet(computer, "show"));
    await wallet(computer, "show");
    await ready(computer);
    const { bot } = configOf(computer)!;
    expect(staged(computer)).toEqual([]);
    expect(earlier(computer)).toEqual([]);
    expect(words(await wallet(computer, "show"))).toContain(bot);
    expect(await wallet(computer, "backup")).toMatchObject({ ok: true, data: { state: "made" } });
  });

  it("goes into a whole backup after one that was killed, and the code finds that one", async () => {
    const computer = newComputer(), files = () => existsSync(join(computer.home, "backups")) ? readdirSync(join(computer.home, "backups")).filter((name) => name.endsWith(".agencbackup")) : [];
    await wallet(computer, "show");
    await killedAt(computer, () => files().length > 0, () => wallet(computer, "backup"));
    await ready(computer);
    const made = await wallet(computer, "backup"), next = newComputer();
    expect(made).toMatchObject({ ok: true });
    for (const name of files()) bring(join(computer.home, "backups", name), next);
    expect(await wallet(next, "restore", { code: made.data.code })).toMatchObject({ ok: true, data: { address: configOf(computer)!.bot } });
  });

  it("stays as it is while nobody said which wallet of a backup is the bot's, and takes the one that is named", async () => {
    // As AgenC Desktop writes one: agents without a mark of whose they are.
    const desktop = new Home(botPaths(join(base, "desktop", ".agenc-market"))), code = newRecoveryCode(), file = join(base, "AgenC-KQRT-backup-2026-12-22.agencbackup");
    desktop.prepare();
    const open = openService({ argv: [process.execPath, programs.service], line: { rpcUrl: net.url } });
    const link = await open({ paths: desktop.paths, network: "mainnet", unlockSecret: makeKey(desktop.paths.machineKey), onEvent: () => {}, log: () => {} });
    const { main } = await link.owner.call("overview", { localOnly: true }), secret = (await ownerSecret(Buffer.from(PASS), saltOf(main.address))).toString("base64");
    await guard(link.owner, "owner.enroll", { secret });
    const [, second] = await Promise.all(["Agent 1", "Agent 2"].map((name) => guard(link.owner, "owner.run", { secret, method: "agents.create", params: { name } }))) as { address: string }[];
    await guard(link.owner, "owner.run", { secret, method: "backup.export", params: { password: code, file } });
    await link.close();

    const computer = newComputer();
    await wallet(computer, "show");
    bring(file, computer);
    const before = configOf(computer), asked = await wallet(computer, "restore", { code });
    expect(asked).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^This backup holds several wallets beside the person's own\. Nothing was changed\. /) });
    const names = asked.data.wallets as string[];
    expect(names.map((row) => row.slice(3, 10)).sort()).toEqual(["Agent 1", "Agent 2"]);
    expect(configOf(computer)).toEqual(before);
    expect([staged(computer), earlier(computer)]).toEqual([[], []]);
    await ready(computer);
    expect(await wallet(computer, "backup")).toMatchObject({ ok: true });
    // Its own number in that list, or its name.
    expect(await wallet(computer, "restore", { code, which: "agent 2" })).toMatchObject({ ok: true, data: { state: "done", address: second!.address } });
    await ready(computer);
    expect(configOf(computer)).toMatchObject({ owner: main.address, bot: second!.address });
  });

  it("stays as it is after a wrong code, and says so", async () => {
    const computer = newComputer(), other = newComputer();
    await wallet(other, "show");
    const { file } = (await wallet(other, "backup")).data as { file: string }, code = newRecoveryCode();
    bring(file, computer);
    await wallet(computer, "show");
    const before = configOf(computer);
    expect(await wallet(computer, "restore", { file: `~/Downloads/${basename(file)}`, code })).toMatchObject({ ok: false, error: "bad_input", message: expect.stringMatching(/^This code does not open this file\. Nothing was changed\./) });
    expect(configOf(computer)).toEqual(before);
    expect(await computer.tool("market_status", {}, CHAT)).toMatchObject({ data: { setup: true, ready: true } });
  });
});
