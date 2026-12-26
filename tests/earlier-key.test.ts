// What 0.1.18 to 0.1.38 sealed with the wrong key on a Mac (storage-before-ready.test.ts), opened again once the person
// asks for it. The profiles are written here by runs that begin the way 0.1.38 began with an agent chosen: with one
// question to secure storage before the app is ready. Every secret is invented.
import { spawnSync } from "node:child_process";
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLIER_ENTRY, EARLIER_KEY_WORDS, openSealed } from "../src/main/earlierKey.js";
import type { MarketHostState } from "../src/shared/market.js";
import { newProfile, startApp, type AppRun } from "./helpers/mac-app.js";
import { APP_ENTRY, EARLY_ENTRY, MacKeychain, openWith, sealWith } from "./helpers/mac-storage.js";

const profiles: string[] = [];
const profile = (): string => { const made = newProfile(); profiles.push(made); return made; };
afterEach(() => {
  vi.doUnmock("electron");
  vi.doUnmock("../src/main/macosKeychain.js");
  vi.resetModules();
  vi.unstubAllEnvs();
  for (const made of profiles.splice(0)) rmSync(made, { recursive: true, force: true });
});

const providerKey = "invented-provider-key-0001";
const connection = "https://rpc.test/?api-key=invented-0001";
const agentKey = "invented-grok-key-0001";

/** A start as 0.1.38 made it with an agent chosen: the whole run seals and opens with the other entry. */
const wrongStart = (folder: string, keychain: MacKeychain): Promise<AppRun> => startApp(folder, keychain, { early: true });

const files = (folder: string): string[] => ["wallet", "market-jobs", "market-jobs/.paid-room-logins", ""].flatMap((part) => {
  const place = join(folder, part);
  return existsSync(place) ? readdirSync(place, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(place, entry.name)) : [];
});
const everything = (folder: string): string => files(folder).map((file) => readFileSync(file, "utf8")).join("\n");
const earlierFiles = (folder: string): string[] => files(folder).filter((file) => file.endsWith(".earlier"));

async function saveAll(run: AppRun, folder: string): Promise<void> {
  const { saveConnection } = await import("../src/main/market/marketConnection.js");
  const { paidAgentStore } = await import("../src/main/market/paidAgent.js");
  const { marketJobRoomsDir } = await import("../src/main/market/marketRooms.js");
  run.keystore.setProviderKey("DEEPSEEK_API_KEY", providerKey);
  saveConnection({ userDataPath: folder, sealer: run.storage }, connection);
  await paidAgentStore(marketJobRoomsDir(folder), run.storage).save("grok", agentKey);
}

/** What opens in this run, read the way the app reads it. */
async function opens(run: AppRun, folder: string) {
  const { loadSavedConnection } = await import("../src/main/market/marketConnection.js");
  const { paidAgentStore } = await import("../src/main/market/paidAgent.js");
  const { marketJobRoomsDir } = await import("../src/main/market/marketRooms.js");
  let own: string | null = "locked";
  try { own = loadSavedConnection({ userDataPath: folder, sealer: run.storage }); } catch { /* locked */ }
  return { key: run.keystore.decryptProviderKeys().DEEPSEEK_API_KEY ?? "locked", own,
    agent: paidAgentStore(marketJobRoomsDir(folder), run.storage).credential() ?? "locked" };
}
const all = { key: providerKey, own: connection, agent: agentKey };

describe("the format Electron 33 seals with on a Mac", () => {
  it("opens a value sealed in Node by the published format, and nothing else", () => {
    // "v10", AES-128-CBC, 16 spaces, PBKDF2-HMAC-SHA1 of the entry's password with "saltysalt" and 1003 rounds.
    const password = "aW52ZW50ZWQgcGFzcw==";
    const cipher = createCipheriv("aes-128-cbc", pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1"), Buffer.alloc(16, 0x20));
    const sealed = Buffer.concat([Buffer.from("v10"), cipher.update("invented value"), cipher.final()]);
    expect(openSealed(password, sealed)).toBe("invented value");
    expect(openWith(password, sealed)).toBe("invented value");
    expect(sealWith(password, "invented value").equals(sealed)).toBe(true);
    expect(openSealed("another", sealed)).not.toBe("invented value");
    expect(openSealed(password, Buffer.from("v11" + "x".repeat(16)))).toBeNull();
    expect(openSealed(password, Buffer.alloc(0))).toBeNull();
  });
});

/** A copy of a profile the code of 0.1.38 wrote (fixtures/storage-0138/README.md), and its keychain. */
function written(name: string): { folder: string; keychain: MacKeychain } {
  const folder = profile();
  cpSync(join(import.meta.dirname, "fixtures", "storage-0138", name), folder, { recursive: true });
  return { folder, keychain: new MacKeychain(JSON.parse(readFileSync(join(folder, "keychain.json"), "utf8"))) };
}
/** The agent chosen for paid jobs, and whether its saved choice opens in this run. */
async function chosenAgent(run: AppRun, folder: string) {
  const { paidAgentStore, slotHolds } = await import("../src/main/market/paidAgent.js");
  const { marketJobRoomsDir } = await import("../src/main/market/marketRooms.js");
  const rooms = marketJobRoomsDir(folder), file = join(rooms, ".paid-agent.json");
  const choice = paidAgentStore(rooms, run.storage).choice();
  if (!existsSync(file)) return { choice, opens: null };
  const slot = JSON.parse(readFileSync(file, "utf8"));
  try { return { choice, opens: slotHolds(rooms, slot, run.storage.decryptString(Buffer.from(slot.sealed, "base64"))) }; }
  catch { return { choice, opens: false }; }
}

describe("a profile 0.1.38 wrote, opened by this version", () => {
  it.each([
    // The wallet opens by itself. 0.1.38 had already lost the choice, and nothing else is locked.
    ["claude", { wallet: "opened", agent: { choice: "core", opens: null }, locked: [], press: null }],
    // Issue 56: the wallet and the choice open by themselves, the key added again meanwhile after one press.
    ["dsh", { wallet: "opened", agent: { choice: "dsh", opens: true }, locked: ["DEEPSEEK_API_KEY"], press: { ok: true, opened: 1, locked: 0 } }],
    ["saved", { wallet: "opened", agent: { choice: "grok", opens: false }, locked: ["DEEPSEEK_API_KEY"], press: { ok: true, connection: true, opened: 4, locked: 0 } }],
    ["wallet", { wallet: "locked", agent: { choice: "core", opens: null }, locked: [], press: { ok: true, wallet: "opened", opened: 0, locked: 0 } }],
    // Opens on 0.1.38 today. This version needs one press, and keeps the choice.
    ["wallet-open-today", { wallet: "locked", agent: { choice: "claude-code", opens: false }, locked: [], press: { ok: true, wallet: "opened", opened: 1, locked: 0 } }],
  ] as const)("%s", async (name, expected) => {
    const { folder, keychain } = written(name);
    let run = await startApp(folder, keychain);
    const first = await run.openWallet();
    if (expected.wallet === "opened") expect(first).toBe("opened");
    else expect(run.host.state).toMatchObject({ status: "error", locked: { earlierKey: true } });
    expect(await chosenAgent(run, folder)).toEqual(expected.agent);
    expect(run.keystore.lockedProviderKeys()).toEqual(expected.locked);
    // The agent's row in Settings says so too.
    expect(run.host.earningState().paidAgent?.locked).toEqual(expected.agent.opens === false ? { earlierKey: true } : undefined);
    // Nothing asked for the other entry so far, and Electron was never let near it.
    expect(run.asks).toEqual([]);
    if (expected.press !== null) {
      expect(await run.host.openEarlierKey()).toEqual(expected.press);
      expect(run.asks).toHaveLength(1);
      expect(run.host.earningState().paidAgent?.locked).toBeUndefined();
    }
    await run.quit();
    // The next start needs nobody: everything opens, the choice stands, and no old text is left.
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("opened");
    expect(run.keystore.lockedProviderKeys()).toEqual([]);
    expect(await chosenAgent(run, folder)).toEqual({ choice: expected.agent.choice, opens: expected.agent.opens === null ? null : true });
    expect(run.asks).toEqual([]);
    expect(earlierFiles(folder)).toEqual([]);
    expect(keychain.asked).not.toContain(EARLY_ENTRY);
    await run.quit();
  }, 60_000);
});

describe("after the update from 0.1.38 on a Mac", () => {
  it("opens a wallet sealed with AgenC's own key by itself, and asks for no other entry", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await run.quit();
    run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toMatch(/key to your money/);
    await run.quit();
    keychain.asked.length = 0;
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("opened");
    expect(run.host.state.locked).toBeUndefined();
    await run.quit();
    expect(keychain.asked).not.toContain(EARLY_ENTRY);
  }, 60_000);

  it("opens a wallet sealed with the other key after one press, with no agent chosen that would tell", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await run.quit();
    const sealed = readFileSync(join(folder, "wallet", "unlock.json"), "utf8");
    expect(existsSync(join(folder, "market-jobs", ".paid-agent.json"))).toBe(false);
    keychain.asked.length = 0;

    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toMatch(/cannot open the key to your money\. Nothing was deleted, .* If you have a backup, you can restore it instead\.$/);
    expect(run.host.state).toMatchObject({ status: "error", locked: { earlierKey: true } } satisfies Partial<MarketHostState>);
    // Nothing reads the other entry before the press, however often Market tries again.
    await run.host.retry();
    expect(run.asks).toEqual([]);
    expect(readFileSync(join(folder, "wallet", "unlock.json"), "utf8")).toBe(sealed);

    const before = run.answers().length;
    expect(await run.host.openEarlierKey()).toEqual({ ok: true, wallet: "opened", opened: 0, locked: 0 });
    expect(run.asks).toEqual([`${EARLIER_ENTRY.service}/${EARLIER_ENTRY.account}`]);
    // Market starts again by itself, and the wallet program takes the secret.
    await vi.waitFor(() => expect(run.answers()).toHaveLength(before + 1), { timeout: 20_000 });
    expect(run.answers().slice(before)).toEqual(["opened"]);
    expect(run.host.state.locked).toBeUndefined();
    expect(JSON.parse(readFileSync(join(folder, "wallet", "unlock.json.earlier"), "utf8"))).toEqual(JSON.parse(sealed));
    await run.quit();

    // A later start opens it alone, and only then does the old text go.
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("opened");
    expect(earlierFiles(folder)).toEqual([]);
    expect(run.asks).toEqual([]);
    await run.quit();
  }, 60_000);

  it("opens everything else a wrong start saved with the same press", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await run.quit();
    run = await wrongStart(folder, keychain);
    await saveAll(run, folder);
    await run.quit();
    run = await startApp(folder, keychain);
    expect(await opens(run, folder)).toEqual({ key: "locked", own: "locked", agent: "locked" });
    expect(run.keystore.lockedProviderKeys()).toEqual(["DEEPSEEK_API_KEY"]);
    const opened = vi.fn();
    run.host.onKeysOpened = opened;
    // The provider key, the connection, the chosen agent's key and the same key kept for later.
    expect(await run.host.openEarlierKey()).toEqual({ ok: true, connection: true, opened: 4, locked: 0 });
    expect(opened).toHaveBeenCalledOnce();
    expect(await opens(run, folder)).toEqual(all);
    expect(run.keystore.lockedProviderKeys()).toEqual([]);
    expect(earlierFiles(folder)).toHaveLength(4);
    await run.quit();
    run = await startApp(folder, keychain);
    expect(await opens(run, folder)).toEqual(all);
    expect(await run.openWallet()).toBe("opened");
    expect(earlierFiles(folder)).toEqual([]);
    await run.quit();
  }, 60_000);

  it("changes nothing when the person refuses, when there is no such entry, and when it is another one", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await saveAll(run, folder);
    await run.quit();
    run = await startApp(folder, keychain);
    const line = await run.openWallet();
    const before = everything(folder);
    for (const [answer, words] of [["refused", "refused"], ["none", "noEntry"], ["another password", "notThis"]] as const) {
      run.answerWith(answer);
      const asked = run.asks.length;
      expect(await run.host.openEarlierKey(), answer).toEqual({ ok: false, message: EARLIER_KEY_WORDS[words] });
      // One question for one press, and the honest message stays.
      expect(run.asks.length, answer).toBe(asked + 1);
      expect(run.host.state.message, answer).toBe(line);
      expect(everything(folder), answer).toBe(before);
    }
    expect(earlierFiles(folder)).toEqual([]);
    await run.quit();
  }, 60_000);

  it("takes only a secret that opens this wallet, and still opens the rest", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    run.keystore.setProviderKey("DEEPSEEK_API_KEY", providerKey);
    await run.quit();
    // Another wallet's file is here now: the secret opens as text, but not this wallet.
    rmSync(join(folder, "wallet", "mainnet"), { recursive: true });
    const other = profile();
    const elsewhere = await startApp(other, new MacKeychain());
    expect(await elsewhere.openWallet()).toBe("made");
    await elsewhere.quit();
    cpSync(join(other, "wallet", "mainnet"), join(folder, "wallet", "mainnet"), { recursive: true });
    const sealed = readFileSync(join(folder, "wallet", "unlock.json"), "utf8");
    run = await startApp(folder, keychain);
    await run.openWallet();
    expect(await run.host.openEarlierKey()).toEqual({ ok: true, wallet: "locked", opened: 1, locked: 0 });
    expect(readFileSync(join(folder, "wallet", "unlock.json"), "utf8")).toBe(sealed);
    expect(run.host.state.locked).toEqual({ earlierKey: true });
    expect(run.keystore.decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: providerKey });
    await run.quit();
  }, 60_000);

  it("says that the wallet stays locked, also when AgenC's own key makes noise of its secret", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    run.keystore.setProviderKey("DEEPSEEK_API_KEY", providerKey);
    await run.quit();
    // A secret of another wallet, sealed with the other entry. One in about 256 does not end in an error with the wrong key.
    const own = keychain.password(APP_ENTRY), other = keychain.password(EARLY_ENTRY);
    let sealed = "";
    for (let tries = 0; sealed === "" && tries < 20_000; tries++) {
      const next = sealWith(other, randomBytes(32).toString("base64"));
      try { openWith(own, next); sealed = next.toString("base64"); } catch { /* as nearly all */ }
    }
    expect(sealed).not.toBe("");
    const file = join(folder, "wallet", "unlock.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), sealed }));
    run = await startApp(folder, keychain);
    await run.openWallet();
    expect(await run.host.openEarlierKey()).toEqual({ ok: true, wallet: "locked", opened: 1, locked: 0 });
    expect(JSON.parse(readFileSync(file, "utf8")).sealed).toBe(sealed);
    await run.quit();
  }, 60_000);

  it("asks macOS once for two presses at the same time, and names no secret anywhere", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await saveAll(run, folder);
    await run.quit();
    run = await startApp(folder, keychain);
    await run.openWallet();
    const [one, two] = await Promise.all([run.host.openEarlierKey(), run.host.openEarlierKey()]);
    expect(one).toEqual(two);
    expect(run.asks).toHaveLength(1);
    const said = run.log.join("\n") + JSON.stringify([one, run.host.state]) + everything(folder);
    for (const secret of [providerKey, agentKey, "invented-0001", keychain.entries.get(EARLY_ENTRY)!, keychain.entries.get(APP_ENTRY)!]) {
      expect(said).not.toContain(secret);
    }
    await run.quit();
  }, 60_000);

  it("keeps the old text while a later start cannot open the new one", async () => {
    const folder = profile(), keychain = new MacKeychain();
    let run = await wrongStart(folder, keychain);
    expect(await run.openWallet()).toBe("made");
    await run.quit();
    run = await startApp(folder, keychain);
    await run.openWallet();
    await run.host.openEarlierKey();
    await run.quit();
    const kept = readFileSync(join(folder, "wallet", "unlock.json.earlier"), "utf8");
    keychain.denied.add(APP_ENTRY);
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).not.toBe("opened");
    // The storage itself is refused now, which the other entry cannot help with.
    expect(run.host.state.locked).toEqual({ earlierKey: false });
    expect(readFileSync(join(folder, "wallet", "unlock.json.earlier"), "utf8")).toBe(kept);
    expect(await run.host.openEarlierKey()).toEqual({ ok: false, message: EARLIER_KEY_WORDS.storage });
    expect(run.asks).toEqual([]);
    await run.quit();
  }, 60_000);
});

// The other way in: a backup needs no key of this computer's. On 0.1.38 a restore asked for the locked one first and
// ended with the same message.
describe("a backup put back while the key to the money does not open", () => {
  const damaged = (folder: string): void => writeFileSync(join(folder, "wallet", "unlock.json"), '{"sealed":"djEw');
  const missing = (folder: string): void => rmSync(join(folder, "wallet", "unlock.json"));
  it.each([["sealed with the other key", null], ["damaged", damaged], ["missing", missing]] as const)("%s", async (_name, change) => {
    const { folder, keychain } = written("wallet");
    change?.(folder);
    const file = join(folder, "wallet", "unlock.json");
    const before = existsSync(file) ? readFileSync(file, "utf8") : null;
    const vault = readFileSync(join(folder, "wallet", "mainnet", "vault.json"), "utf8");
    let run = await startApp(folder, keychain);
    const line = await run.openWallet();
    expect(run.host.state).toMatchObject({ status: "error", locked: { earlierKey: change === null } });

    // A wrong password costs nothing.
    expect(await run.host.restoreBackup(join(folder, "a.agencbackup"), "another")).toEqual({ ok: false, message: "That password does not open this backup." });
    expect(existsSync(file) ? readFileSync(file, "utf8") : null).toBe(before);
    expect(readFileSync(join(folder, "wallet", "mainnet", "vault.json"), "utf8")).toBe(vault);
    expect(run.host.state).toMatchObject({ status: "error", message: line, locked: { earlierKey: change === null } });

    const asked = run.answers().length;
    expect(await run.host.restoreBackup(join(folder, "a.agencbackup"), "invented-password")).toMatchObject({ ok: true, info: { agents: 2 } });
    expect(run.answers().slice(asked)).toEqual(["opened"]);
    // What was here is moved aside, the wallet and the file with its key alike.
    const kept = readdirSync(join(folder, "wallet")).filter((name) => name.startsWith("unlock.json.replaced-"));
    expect(kept.map((name) => readFileSync(join(folder, "wallet", name), "utf8"))).toEqual(before === null ? [] : [before]);
    const aside = readdirSync(join(folder, "wallet", "mainnet")).filter((name) => name.startsWith("replaced-"));
    expect(aside.map((name) => readFileSync(join(folder, "wallet", "mainnet", name, "vault.json"), "utf8"))).toEqual([vault]);
    expect(run.asks).toEqual([]);
    await run.quit();
    run = await startApp(folder, keychain);
    expect(await run.openWallet()).toBe("opened");
    await run.quit();
  }, 60_000);

  it("is finished at the next start when the computer stopped before the new key was in its place", async () => {
    const { folder, keychain } = written("wallet");
    const { newUnlockSecret } = await import("../src/main/market/marketSecrets.js");
    let run = await startApp(folder, keychain);
    expect(await run.openWallet()).toMatch(/key to your money/);
    // As far as a restore gets by then: the new key is on the disk and the wallet program has put the backup back.
    const made = newUnlockSecret({ userDataPath: folder, sealer: run.storage });
    const restored = spawnSync(process.execPath, [join(folder, "wallet-program.mjs"), "restore", "--data-dir", join(folder, "wallet"), "--network", "mainnet"],
      { input: `${JSON.stringify({ unlockSecret: made.secret.toString("base64"), password: "invented-password" })}\n`, encoding: "utf8" });
    expect(restored.status, restored.stderr).toBe(0);
    const old = readFileSync(join(folder, "wallet", "unlock.json"), "utf8");
    await run.quit();
    for (const start of [1, 2]) {
      run = await startApp(folder, keychain);
      expect(await run.openWallet(), `start ${start}`).toBe("opened");
      expect(run.host.state.locked).toBeUndefined();
      expect(run.asks).toEqual([]);
      await run.quit();
    }
    const keys = readdirSync(join(folder, "wallet")).filter((name) => name.startsWith("unlock.json")).sort();
    expect(keys).toEqual(["unlock.json", expect.stringMatching(/^unlock\.json\.replaced-\d+$/)]);
    expect(readFileSync(join(folder, "wallet", keys[1]!), "utf8")).toBe(old);
  }, 60_000);

  // Once the backup is back, its secret is the only one that opens the wallet. Before this, a failure of the last step
  // dropped it, and the person read "Choose the backup again.".
  it.each([
    ["opens with the key that waits", true, undefined],
    ["does not open", false, "But the key to them could not be saved on this computer, so Market cannot open them. Check that its disk has free space, then restore the backup again."],
  ])("never drops the new key once the backup is back, and says how it went when the next start %s", async (_name, opens, note) => {
    const folder = profile();
    const program = join(folder, "restores.mjs");
    writeFileSync(program, 'process.stdin.resume(); console.log(JSON.stringify({ ok: true, main: "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid", agents: 2, createdAt: 1797000000000 })); process.exit(0);');
    const { MarketHost } = await import("../src/main/market/marketHost.js");
    const { MarketSecretsError } = await import("../src/main/market/marketSecrets.js");
    const drop = vi.fn(), log: string[] = [];
    let kept = false;
    const host = new MarketHost({
      userDataPath: folder, resolveService: () => ({ file: program, kind: "bundled" }), resolveNode: () => process.execPath,
      serviceEnv: () => ({ PATH: process.env.PATH }), earnExecutor: () => null,
      unlockSecret: () => { if (kept && opens) return Buffer.alloc(32, 7); throw new MarketSecretsError("closed", "sealed"); },
      newUnlockSecret: () => ({ secret: Buffer.alloc(32, 7), drop, keep: () => { kept = true; throw Object.assign(new Error("flush"), { code: "EIO" }); } }),
      onState: () => {}, onEvent: () => {}, log: (line: string) => log.push(line),
    } as never);
    try {
      const answer = await host.restoreBackup(join(folder, "a.agencbackup"), "invented-password");
      expect(answer).toEqual({ ok: true, info: { main: "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid", agents: 2, createdAt: 1_797_000_000_000 }, ...(note !== undefined && { note }) });
      expect(drop).not.toHaveBeenCalled();
      expect(log).toContain("market: the backup is back, but the key to it is not in its place yet (EIO)");
    } finally { await host.stop(); }
  }, 60_000);

  it("is refused where this computer cannot keep a new key either, and changes nothing", async () => {
    const { folder, keychain } = written("wallet");
    keychain.denied.add(APP_ENTRY);
    const run = await startApp(folder, keychain);
    await run.openWallet();
    const before = everything(folder);
    expect(await run.host.restoreBackup(join(folder, "a.agencbackup"), "invented-password")).toMatchObject({ ok: false, message: expect.stringMatching(/no secure storage/) });
    expect(everything(folder)).toBe(before);
    await run.quit();
  }, 60_000);
});
