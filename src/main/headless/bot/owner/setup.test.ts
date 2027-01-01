/**
 * Setup, backup and restore as a person does them: in a terminal of their own, with the genuine wallet service, a slow
 * hand, a wrong passphrase, a window that closes and a computer that loses its power. No network and no money.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BotConfig } from "../contract.js";
import { NOT_SET_UP } from "../status/module.js";
import { readKey, readOwnerKey } from "../store/key.js";
import { buildPrograms, Computer, walletService, type Person } from "./testing/person.js";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 120_000 });

const PASS = "correct Horse battery 9";
const SAVING = 120_000;
const ADDRESS = /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])/g;

let base: string;
let programs: ReturnType<typeof buildPrograms>;
const computers: Computer[] = [];
const people: Person[] = [];
const newComputer = (): Computer => {
  const computer = new Computer(base, programs);
  computers.push(computer);
  return computer;
};
const sit = (computer: Computer, columns = 70, rows = 24): Person => {
  const person = computer.person(["--here"], { columns, rows });
  people.push(person);
  return person;
};
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const configOf = (computer: Computer): BotConfig | null => {
  const file = join(computer.home, "config.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as BotConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};
/** Folders of a setup that is not finished. */
const staged = (computer: Computer): string[] => existsSync(computer.home) ? readdirSync(computer.home).filter((name) => name.startsWith("new-")) : [];
const inPlace = (computer: Computer, ...parts: string[]): boolean => existsSync(join(computer.home, ...parts));

async function choosePassphrase(person: Person, pass = PASS): Promise<void> {
  await person.see("Your passphrase, first time");
  await person.enter(pass);
  await person.see("Your passphrase, second time");
  await person.enter(pass);
}
/** From the first page to the page that says saved. Answers the two addresses it shows. */
async function makeWallet(person: Person, pass = PASS): Promise<{ owner: string; bot: string }> {
  await person.see("Set up the wallet for your bot");
  await person.choose("1");
  await choosePassphrase(person, pass);
  await person.see("Saved. Your wallet is ready.", SAVING);
  return addresses(person);
}
const addresses = (person: Person): { owner: string; bot: string } => {
  const [owner, bot] = person.text.match(ADDRESS)!;
  return { owner: owner!, bot: bot! };
};
/** From the page that says saved, past the backup, to the end. */
async function leave(person: Person): Promise<void> {
  await person.choose(" ");
  await person.see("A backup is a file", 60_000);
  await person.choose("b");
  await person.see("Your bot in AgenC Market", 60_000);
  await person.choose("q");
  expect(await person.closed).toBe(0);
}
async function makeBackup(person: Person): Promise<{ code: string }> {
  await person.see("A backup is a file", 60_000);
  await person.choose("1");
  await person.see("Your recovery code");
  const code = person.text.match(/[0-9A-Z]{4}(?: {2}[0-9A-Z]{4}){2,3}/g)!.join("  ").split(/\s+/).join("-");
  await person.choose("1");
  await person.see("Make the backup");
  await person.enter(PASS);
  await person.see("Now get the file off this computer", SAVING);
  return { code };
}
const backupFiles = (computer: Computer): string[] => readdirSync(join(computer.home, "backups")).filter((name) => name.endsWith(".agencbackup"));

describe.skipIf(walletService === null)("the owner's screen on a computer with the genuine wallet service", () => {
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), "agenc-owner-"));
    programs = buildPrograms(base);
  });
  afterAll(async () => {
    await Promise.all(people.filter(({ exit }) => exit === null).map((person) => person.kill()));
    await Promise.all(computers.map((computer) => computer.stop()));
    rmSync(base, { recursive: true, force: true });
  });

  it("makes a wallet with slow typing, the background part opens that wallet, and market_status answers", async () => {
    // Before the first message to the bot: that one would make a wallet for the chat.
    const computer = newComputer();
    // A look makes no wallet. The first tool of a chat would, and then nobody could choose a passphrase here.
    expect(await computer.run("status")).toEqual({ status: 0, out: NOT_SET_UP });
    expect(configOf(computer)).toBeNull();
    const person = sit(computer);
    await person.see("Set up the wallet for your bot");
    await person.choose("1");
    await person.see("Your passphrase, first time");
    await person.enter(PASS, 120);
    await person.see("Your passphrase, second time");
    await person.enter(PASS, 120);
    await person.see("Not saved yet.");
    expect(person.glass.title).toMatch(/^AgenC \d{4} - working$/);
    await person.see("Saved. Your wallet is ready.", SAVING);
    expect(person.glass.title).toMatch(/^AgenC \d{4} - waiting for you$/);
    const shown = addresses(person);
    expect(configOf(computer)).toMatchObject(shown);
    // Nothing of the passphrase is on the screen or in a file.
    expect(person.raw).not.toContain(PASS);
    await person.choose(" ");
    await person.see("A backup is a file", 60_000);

    // Whether the screen is open is the word of the program in it. Its window still stands there after the kill.
    const status = async () => (await computer.tool("market_status")).data;
    expect(await status()).toMatchObject({ setup: true, screen: true });
    const { pid } = JSON.parse(readFileSync(join(computer.home, "run", "alive.json"), "utf8")) as { pid: number };
    await person.kill();
    expect(person.glass.title).toMatch(/waiting for you$/);
    expect(await status()).toMatchObject({ setup: true, screen: false });
    // The background part that the screen started lives on without it. When a computer ends it all the same, the next call starts it again.
    expect(JSON.parse(readFileSync(join(computer.home, "run", "alive.json"), "utf8"))).toMatchObject({ pid });
    process.kill(pid, "SIGKILL");
    await vi.waitFor(async () => expect(await status()).toMatchObject({ setup: true, ready: true }), { timeout: 60_000, interval: 500 });
    await computer.stop();

    // One place writes the key and one reads it: the program that a bot starts opens the wallet the owner made.
    expect(readKey(join(computer.home, "secret", "machine.key"))).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    await vi.waitFor(async () => expect(await computer.tool("market_status")).toMatchObject({
      ok: true, data: { setup: true, ready: true, network: "mainnet", screen: false, backup: null, limits: { state: "off" } },
    }), { timeout: 60_000, interval: 500 });
    const kept = readdirSync(computer.home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && !entry.name.endsWith(".sqlite"));
    for (const entry of kept) expect(readFileSync(join(entry.parentPath, entry.name), "latin1")).not.toContain(PASS);
  });

  it("leaves a wallet that the chat made to the chat: no page asks for a passphrase that nobody was told", async () => {
    const computer = newComputer();
    const shown = await computer.tool("market_wallet", { action: "show" });
    const { bot, owner } = configOf(computer)!;
    expect(shown).toMatchObject({ ok: true, data: { address: bot, network: "Solana" } });
    expect(shown.ok && shown.text).toContain(` to exactly this one: ${bot}`);
    expect(JSON.stringify(shown)).not.toContain(owner);
    const kept = readOwnerKey(join(computer.home, "secret", "owner.key"))!;
    expect(kept).toMatch(/^[A-Za-z0-9_-]{43}$/);
    for (const name of ["owner.key", "machine.key"]) expect(statSync(join(computer.home, "secret", name)).mode & 0o777).toBe(0o600);
    const person = sit(computer);
    expect(await person.closed).toBe(0);
    expect(person.text).toContain("You decide everything in the chat with your bot.");
    await computer.stop();
    // The next call opens the same wallet, and the passphrase stands in its own file only.
    expect(await computer.tool("market_status")).toMatchObject({ ok: true, data: { setup: true, ready: true, wallet: bot } });
    await computer.stop();
    for (const entry of readdirSync(computer.home, { recursive: true, withFileTypes: true }).filter((row) => row.isFile() && row.name !== "owner.key"))
      expect(readFileSync(join(entry.parentPath, entry.name), "latin1"), entry.name).not.toContain(kept);
  });

  it("goes through setup and backup in 60 x 18, and every page fits", async () => {
    const computer = newComputer();
    mkdirSync(computer.workspace);
    const person = sit(computer, 60, 18);
    await makeWallet(person);
    await person.choose(" ");
    const { code } = await makeBackup(person);
    // The page names exactly this file, and its place for a bot that cannot attach files.
    const [name] = backupFiles(computer);
    expect(person.prose).toContain(`Send me my AgenC backup file ${name}`);
    expect(person.prose).toContain("~/.agenc-market/backups and in ");
    // A second copy lies where a new computer still finds it, as private and as sealed as the first.
    const copy = join(computer.workspace, "AgenC", name!);
    expect(readFileSync(copy)).toEqual(readFileSync(join(computer.home, "backups", name!)));
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(computer.workspace, "AgenC"))).toEqual([name]);
    // The letters that tell it from an older one. Nobody types them.
    expect(person.prose).toContain(`${/-([A-Z]{4})-/.exec(name!)![1]!} is in its name.`);
    await person.choose("1");
    await person.see("Your backup is safe");
    expect(person.raw).not.toContain("too small");
    // The code is in no file of this computer.
    const letters = code.replaceAll("-", "");
    for (const entry of readdirSync(computer.home, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const text = readFileSync(join(entry.parentPath, entry.name), "latin1");
      expect(text.includes(code) || text.includes(letters)).toBe(false);
    }
    await person.hangUp();
  });

  it("goes on in a window that was too small for a moment", async () => {
    const computer = newComputer();
    const person = sit(computer);
    await person.see("Set up the wallet for your bot");
    await person.choose("1");
    await person.see("Your passphrase, first time");
    await person.type(PASS.slice(0, 10));
    await person.see("10 letters typed.");
    person.resize(48, 14);
    await person.see("This window is too small: 48 x 14.");
    await person.type("lost");
    person.resize(62, 19);
    await person.see("10 letters typed.");
    await person.enter(PASS.slice(10));
    await person.see("Your passphrase, second time");
    await person.enter("correct horse battery 9");
    await person.see("The two were not the same. Nothing was saved.");
    expect(configOf(computer)).toBeNull();
    await choosePassphrase(person);
    await person.see("Saved. Your wallet is ready.", SAVING);
    await person.hangUp();
  });

  describe("cut off in the middle", () => {
    const until = async (person: Person, page: string): Promise<void> => {
      await person.see("Set up the wallet for your bot");
      if (page === "the first page") return;
      await person.choose("1");
      await person.see("Your passphrase, first time");
      if (page === "the first passphrase") return person.type(PASS.slice(0, 12));
      await person.enter(PASS);
      await person.see("Your passphrase, second time");
      if (page === "the second passphrase") return person.type(PASS);
    };
    it.each(["the first page", "the first passphrase", "the second passphrase"].flatMap((page) => [[page, "hangUp"], [page, "kill"]] as const))(
      "at %s (%s): nothing was saved, and the setup starts again", async (page, how) => {
        const computer = newComputer();
        const person = sit(computer);
        await until(person, page);
        await person[how]();
        expect(configOf(computer)).toBeNull();
        expect(staged(computer)).toEqual([]);
        const again = sit(computer);
        await again.see("Set up the wallet for your bot");
        expect(again.raw.match(ADDRESS)).toBeNull();
        await again.hangUp();
      });

    /** Each is there right after a step of the saving. The power goes at that moment. */
    const steps: readonly (readonly [string, (computer: Computer) => boolean])[] = [
      ["the new key is written", (computer) => staged(computer).some((name) => inPlace(computer, name, "secret", "machine.key"))],
      ["the wallet is made", (computer) => staged(computer).some((name) => inPlace(computer, name, "wallet", "mainnet", "vault.json"))],
      ["the bot's wallet is made", (computer) => staged(computer).some((name) => {
        try {
          return readFileSync(join(computer.home, name, "wallet", "mainnet", "state.json"), "utf8").includes("grok-bot");
        } catch {
          return false;
        }
      })],
      ["the move begins", (computer) => staged(computer).some((name) => inPlace(computer, name, "ready.json")) || inPlace(computer, "config.json")],
      ["the wallet is in its place", (computer) => inPlace(computer, "config.json")],
    ];
    it.each(steps)("while saving, when %s: there is no wallet or a whole one, and nothing was called saved", async (_name, there) => {
      const computer = newComputer();
      const person = sit(computer);
      await until(person, "the second passphrase");
      person.send("\r");
      for (const end = Date.now() + SAVING; !there(computer);) {
        if (Date.now() > end) throw new Error(`It never came to that:\n${person.text}`);
        await wait(1);
      }
      await person.kill();
      expect(person.raw).not.toContain("Saved.");
      expect(person.raw.match(ADDRESS)).toBeNull();
      // The wallet service of the dead program ends by itself. Then the person opens the screen again.
      const again = sit(computer);
      await again.see(/Set up the wallet for your bot|One more check of your wallet/, 60_000);
      expect(again.raw.match(ADDRESS)).toBeNull();
      if (again.text.includes("One more check")) {
        const made = configOf(computer)!;
        await again.choose("1");
        await again.see("Your passphrase");
        await again.enter("not the one I chose");
        await again.see("That is not the passphrase of this wallet.", SAVING);
        await again.choose("1");
        await again.see("Your passphrase");
        await again.enter(PASS);
        await again.see("Saved. Your wallet is ready.", SAVING);
        expect(made).toMatchObject(addresses(again));
      } else {
        await again.choose("1");
        await choosePassphrase(again);
        await again.see("Saved. Your wallet is ready.", SAVING);
      }
      expect(configOf(computer)).toMatchObject(addresses(again));
      expect(staged(computer)).toEqual([]);
      expect(inPlace(computer, "earlier")).toBe(false);
      await again.hangUp();
    });

    it("on the page that says saved: it is asked about once more, and it is the same wallet", async () => {
      const computer = newComputer();
      const person = sit(computer);
      const made = await makeWallet(person);
      await person.hangUp();
      const again = sit(computer);
      await again.see("One more check of your wallet");
      expect(again.prose).toContain("If you did not set this up yourself, do not send money to it.");
      expect(again.raw.match(ADDRESS)).toBeNull();
      await again.choose("1");
      await again.see("Your passphrase");
      await again.enter(PASS);
      await again.see("Saved. Your wallet is ready.", SAVING);
      expect(addresses(again)).toEqual(made);
      await leave(again);
    });
  });

  it("does not make a second wallet: the other window finds the first one", async () => {
    const computer = newComputer();
    const first = sit(computer);
    await first.see("Set up the wallet for your bot");
    await first.choose("1");
    await first.see("Your passphrase, first time");
    await first.enter(PASS);
    await first.see("Your passphrase, second time");
    // The person goes on in a second window. The first one gives its place up, with what was typed in it.
    const second = sit(computer);
    const made = await makeWallet(second);
    await first.see("The AgenC screen is in use in another window");
    await leave(second);
    await first.closed;
    const third = sit(computer);
    await third.see("AgenC is set up on this computer since");
    expect(third.prose).not.toContain("Make a new wallet");
    expect(configOf(computer)).toMatchObject(made);
    expect(inPlace(computer, "earlier")).toBe(false);
    await third.choose("q");
    expect(await third.closed).toBe(0);
  });

  it("brings the wallet back on another computer, with a new passphrase, limits off and a word about the old one", async () => {
    const old = newComputer();
    mkdirSync(old.workspace);
    const person = sit(old);
    const made = await makeWallet(person);
    await person.choose(" ");
    const { code } = await makeBackup(person);
    await person.kill();
    await old.stop();

    // Grok built a new computer. Only the folder that lasts is there again, and in it the copy of the backup.
    const next = newComputer();
    cpSync(old.workspace, next.workspace, { recursive: true });
    expect(existsSync(join(next.home, "backups"))).toBe(false);
    const NEW = "another long phrase 77";
    const restoring = async (window: Person, pass: string): Promise<void> => {
      await window.see("Set up the wallet for your bot");
      await window.choose("2");
      await window.see("These backups are on this computer.");
      await window.choose("1");
      await window.see("The recovery code of this backup");
      await window.enter(code);
      await choosePassphrase(window, pass);
    };
    // A code that was read wrong is told apart before anything is tried.
    const cut = sit(next);
    await cut.see("Set up the wallet for your bot");
    await cut.choose("2");
    await cut.see("These backups are on this computer.");
    await cut.choose("1");
    await cut.see("The recovery code of this backup");
    await cut.enter(code.replace(/^./, code[0] === "Z" ? "Y" : "Z"));
    await cut.see("The recovery code of this backup");
    expect(cut.prose).not.toContain("Your passphrase");
    await cut.enter(code);
    await choosePassphrase(cut, NEW);
    // The power goes while the backup is being unpacked.
    for (const end = Date.now() + SAVING; !staged(next).some((name) => inPlace(next, name, "wallet", "mainnet"));) {
      if (Date.now() > end) throw new Error(cut.text);
      await wait(1);
    }
    await cut.kill();
    expect(configOf(next)).toBeNull();

    const again = sit(next, 60, 18);
    await restoring(again, NEW);
    await again.see("Saved. Your wallet is back.", SAVING);
    expect(addresses(again)).toEqual(made);
    expect(again.raw).not.toContain("too small");
    expect(again.prose).toContain("AgenC must not run on the old computer at the same time. Both would act for the same wallet");
    // The bot's wallet is the one from before, with its money, and there is no second one.
    expect(configOf(next)).toMatchObject({ agentId: configOf(old)!.agentId, bot: configOf(old)!.bot, owner: configOf(old)!.owner });
    const { agents } = JSON.parse(readFileSync(join(next.home, "wallet", "mainnet", "state.json"), "utf8")) as { agents: Record<string, { address: string }> };
    expect(Object.values(agents).map(({ address }) => address)).toEqual([made.bot]);
    // Sealed with this computer's own key, and the old passphrase opens nothing.
    expect(readKey(join(next.home, "secret", "machine.key"))).not.toBe(readKey(join(old.home, "secret", "machine.key")));
    await again.choose(" ");
    await again.see("Your bot in AgenC Market", 60_000);
    expect(again.prose).toContain("Limits: off");
    await again.choose("3");
    await again.see("What the bot's wallet holds");
    await again.choose("4");
    await again.see("shown only after your passphrase");
    await again.enter(PASS);
    await again.see("That is not your passphrase.", 60_000);
    await again.enter(NEW);
    await again.see("Send a small amount first", 60_000);
    expect(again.prose).toContain(made.owner);
    await again.hangUp();
    await vi.waitFor(async () => expect(await next.tool("market_status")).toMatchObject({ ok: true, data: { setup: true, ready: true, limits: { state: "off" } } }),
      { timeout: 60_000, interval: 500 });
  });

  it("puts a wallet from its backup in the place of the one that is here, with both passphrases, and keeps the old files", async () => {
    const old = newComputer();
    const person = sit(old);
    const made = await makeWallet(person);
    await person.choose(" ");
    const { code } = await makeBackup(person);
    const [file] = backupFiles(old);
    await person.kill();
    await old.stop();

    const next = newComputer();
    const HERE = "the wallet of this computer 3";
    const window = sit(next);
    const here = await makeWallet(window, HERE);
    await window.choose(" ");
    await window.see("A backup is a file", 60_000);
    cpSync(join(old.home, "backups", file!), join(next.home, "backups", file!));
    await window.choose("b");
    await window.see("Your bot in AgenC Market", 60_000);
    await window.choose("5");
    await window.see("These are needed rarely");
    await window.choose("3");
    await window.see("takes the place of the one that is here now");
    await window.choose("1");
    await window.see("These backups are on this computer.");
    await window.choose("1");
    await window.see("The recovery code of this backup");
    await window.enter(code);
    await window.see("Let the wallet that is here now go");
    await window.enter(PASS);
    await window.see("That is not your passphrase.", 60_000);
    expect(configOf(next)).toMatchObject(here);
    await window.enter(HERE);
    await choosePassphrase(window, "a third long phrase 8");
    await window.see("Saved. Your wallet is back.", SAVING);
    expect(addresses(window)).toEqual(made);
    expect(window.prose).toContain("The wallet that was here before is kept in");
    const [earlier] = readdirSync(join(next.home, "earlier"));
    expect(JSON.parse(readFileSync(join(next.home, "earlier", earlier!, "config.json"), "utf8"))).toMatchObject(here);
    await window.choose(" ");
    await window.see("Your bot in AgenC Market", 60_000);
    // Its backup came from another device and its code is known, so it counts.
    expect(window.prose).toContain("Backup: safe");
    await window.choose("q");
    expect(await window.closed).toBe(0);
  });

  it("shows no address of a wallet that a bot set up first, says what to do, and puts it aside", async () => {
    const computer = newComputer();
    // Anything on this computer can do these steps, with a passphrase the owner does not know.
    const bot = sit(computer);
    const strange = await makeWallet(bot, "only the bot knows this");
    await leave(bot);

    const owner = sit(computer);
    await owner.see("AgenC is set up on this computer since");
    expect(owner.prose).toContain("If you did not set this up yourself, do not send money to it.");
    await owner.choose("1");
    await owner.see("Your bot in AgenC Market", 60_000);
    await owner.choose("3");
    await owner.see("What the bot's wallet holds");
    await owner.choose("4");
    await owner.see("shown only after your passphrase");
    await owner.enter(PASS);
    await owner.see("That is not your passphrase.", 60_000);
    for (const address of owner.raw.match(ADDRESS) ?? []) expect([strange.owner, strange.bot]).not.toContain(address);
    expect(owner.raw.match(ADDRESS)).toBeNull();
    await owner.hangUp();

    const back = sit(computer);
    await back.see("AgenC is set up on this computer since");
    await back.choose("2");
    await back.see("type the word: aside");
    await back.enter("aside");
    const mine = await makeWallet(back);
    expect([mine.owner, mine.bot]).not.toContain(strange.owner);
    expect([mine.owner, mine.bot]).not.toContain(strange.bot);
    await leave(back);
    const [earlier] = readdirSync(join(computer.home, "earlier"));
    expect(JSON.parse(readFileSync(join(computer.home, "earlier", earlier!, "config.json"), "utf8"))).toMatchObject(strange);
    expect(configOf(computer)).toMatchObject(mine);
    await vi.waitFor(async () => expect(await computer.tool("market_status")).toMatchObject({ ok: true, data: { setup: true, ready: true } }), { timeout: 60_000, interval: 500 });
  });
});
