import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findOnPath } from "../../../shared/commandLaunch.js";
import { claudeKeychainItem, claudeLogin, parseClaudeStore } from "./claude.js";
import { LoginRefused, RenewalNotRun } from "./types.js";
import { startOauthStandIn, type StandIn } from "./testSupport/oauthStandIn.js";

const claudeAccountId = "be792858-f908-40dc-bca7-e9400a1901ab";
const dirs: string[] = [];
const open: StandIn[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "claude-login-")); dirs.push(d); return d; };
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const official = findOnPath("claude", process.env);
const TOKEN = (n: string) => "fake-claude-access-" + n + "-0123456789";

/** A fake seller: their own HOME, CLAUDE_CONFIG_DIR and a credentials file the official binary reads. */
function seller(expiresIn: number, refresh = "fake-refresh-0") {
  const root = tmp(), home = join(root, "home"), config = join(home, ".claude");
  mkdirSync(config, { recursive: true });
  const file = join(config, ".credentials.json");
  writeFileSync(file, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN("old"), refreshToken: refresh, expiresAt: Date.now() + expiresIn, scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }), { mode: 0o600 });
  writeFileSync(join(config, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: claudeAccountId } }), { mode: 0o600 });
  return { root, home, config, file };
}
it.each(['{"oauthAccount":{}}', "null"])("checks the fallback account when the primary preferences are %s", async primary => {
  const who = seller(3600_000);
  writeFileSync(join(who.home, ".claude.json"), primary);
  let uuid = "0c5d7534-642e-4095-a4cb-bf311fc2611d";
  const login = claudeLogin({ platform: "linux", home: who.home, env: {}, binary: async () => null,
    fetchProfile: async () => Response.json({ account: { uuid } }) });
  const selected = await login.current();
  expect(selected?.subject).toBe(claudeAccountId);
  const signal = new AbortController().signal;
  await expect(login.verifyIdentity!(selected!, signal)).rejects.toBeInstanceOf(LoginRefused);
  uuid = "";
  await expect(login.verifyIdentity!(selected!, signal)).rejects.toBeInstanceOf(RenewalNotRun);
  uuid = claudeAccountId;
  await expect(login.verifyIdentity!(selected!, signal)).resolves.toBeUndefined();
});

const stand = async (refresh = "fake-refresh-0") => { const s = await startOauthStandIn({ refresh, tlsHost: "platform.claude.com" }); open.push(s); return s; };
const programEnv = (s: StandIn) => ({ HTTPS_PROXY: s.tls!.proxy, NODE_EXTRA_CA_CERTS: s.tls!.caFile });
const login0 = (who: ReturnType<typeof seller>) => claudeLogin({ platform: "linux", binary: async () => null, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home });
const login = (who: ReturnType<typeof seller>, s?: StandIn) => claudeLogin({ platform: "linux",
  binary: async () => official, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home, ...(s && { programEnv: programEnv(s) }),
});
/** The seller's own CLI, run as the seller would, on the same fake store. */
function ownCli(who: ReturnType<typeof seller>, s: StandIn, args = ["auth", "status", "--json"]) {
  return new Promise<{ code: number | null; out: string }>(resolve => {
    const child = spawn(official!, args, { env: { PATH: process.env.PATH!, HOME: who.home, CLAUDE_CONFIG_DIR: who.config, DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...programEnv(s) }, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", d => { out += d; });
    child.once("close", code => resolve({ code, out }));
  });
}
const store = (who: ReturnType<typeof seller>) => JSON.parse(readFileSync(who.file, "utf8")).claudeAiOauth as { accessToken: string; refreshToken: string; expiresAt: number };
const loggedIn = (r: { out: string }) => { try { return JSON.parse(r.out).loggedIn === true; } catch { return false; } };

describe("Claude Code's own login store", () => {
  it("returns only the access token and its expiry, with the account id", async () => {
    const who = seller(3600_000);
    const cred = await login(who).current();
    expect(cred).toEqual({ access: TOKEN("old"), expires: store(who).expiresAt, subject: claudeAccountId });
    expect(JSON.stringify(cred)).not.toContain("fake-refresh");
  });
  it.each([undefined, "claude-code", "malformed"])("withholds the login for an unverified account UUID (%s)", async accountUuid => {
    const who = seller(3600_000);
    writeFileSync(join(who.config, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid } }));
    expect(await login0(who).current()).toBeNull();
  });
  it("reads nothing from a missing, damaged or tokenless store", async () => {
    const who = seller(3600_000);
    writeFileSync(who.file, "{not json");
    expect(await login(who).current()).toBeNull();
    writeFileSync(who.file, JSON.stringify({ claudeAiOauth: { accessToken: "short", expiresAt: Date.now() + 1000 } }));
    expect(await login(who).current()).toBeNull();
    rmSync(who.file);
    expect(await login(who).current()).toBeNull();
    expect(parseClaudeStore(Buffer.from(JSON.stringify({ claudeAiOauth: { accessToken: TOKEN("hex"), expiresAt: 5 } })).toString("hex"))).toEqual({ access: TOKEN("hex"), expires: 5 });
  });
  it("never writes the store: reading leaves every file byte for byte as it was", async () => {
    const who = seller(3600_000);
    const before = digest(who.root);
    await login(who).current();
    expect(digest(who.root)).toBe(before);
  });
  it("fails closed when a test would reach the real home", async () => {
    const real = userInfo().homedir;
    const bad = claudeLogin({ platform: "linux", binary: async () => official, env: { CLAUDE_CONFIG_DIR: join(real, ".claude") }, home: real });
    await expect(bad.current()).rejects.toThrow(/real agent home/);
    const unset = claudeLogin({ platform: "linux", binary: async () => official, env: {}, home: real });
    await expect(unset.current()).rejects.toThrow(/real agent home/);
  });
  it("names the Keychain item the way Claude Code does", () => {
    expect(claudeKeychainItem("/Users/a/.claude", {}, "alice")).toEqual({ service: "Claude Code-credentials", account: "alice" });
    const dir = "/tmp/other config";
    const hash = createHash("sha256").update(dir).digest("hex").slice(0, 8);
    expect(claudeKeychainItem(dir, { CLAUDE_CONFIG_DIR: dir, USER: "bob" })).toEqual({ service: "Claude Code-credentials-" + hash, account: "bob" });
    expect(claudeKeychainItem(dir, {}, "bad name!").account).toBe("claude-code-user");
  });
  it("keys the item and the file by CLAUDE_SECURESTORAGE_CONFIG_DIR when it is set", async () => {
    const secure = "/tmp/secure \u00e9";
    const hash = createHash("sha256").update(secure.normalize("NFC")).digest("hex").slice(0, 8);
    // Set: its folder decides, whatever CLAUDE_CONFIG_DIR says.
    expect(claudeKeychainItem("/tmp/cfg", { CLAUDE_CONFIG_DIR: "/tmp/cfg", CLAUDE_SECURESTORAGE_CONFIG_DIR: secure, USER: "u" }).service).toBe("Claude Code-credentials-" + hash);
    // Set but empty: no suffix, even with a custom CLAUDE_CONFIG_DIR.
    expect(claudeKeychainItem("/tmp/cfg", { CLAUDE_CONFIG_DIR: "/tmp/cfg", CLAUDE_SECURESTORAGE_CONFIG_DIR: "", USER: "u" }).service).toBe("Claude Code-credentials");
    // The file is in that folder too.
    const who = seller(3600_000);
    const other = tmp();
    writeFileSync(join(other, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN("secure"), expiresAt: Date.now() + 3600_000 } }));
    const cred = await claudeLogin({ platform: "linux", binary: async () => null, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config, CLAUDE_SECURESTORAGE_CONFIG_DIR: other }, home: who.home }).current();
    expect(cred?.access).toBe(TOKEN("secure"));
  });
  it("says Desktop cannot read the login when the main item only points at overflow items, and takes no job on it", async () => {
    const who = seller(3600_000);
    writeFileSync(who.file, JSON.stringify({ keychainOverflow: { sections: { claudeAiOauth: "b" } }, mcpOAuth: {} }));
    const login = login0(who);
    expect(await login.current()).toBeNull();
    expect(login.hint?.()).toBe("Claude Code keeps this login in a form Desktop cannot read yet.");
    expect(parseClaudeStore(readFileSync(who.file, "utf8"))).toBe("overflow");
    // Through the job path too: the renewal says so with no sign-in.
    const refused = await claudeLogin({ platform: "linux", binary: async () => "/usr/bin/true", env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home }).renew().catch(e => e);
    expect(refused.message).toBe("Claude Code keeps this login in a form Desktop cannot read yet.");
    expect(refused.signIn).toBe(false);
    // With a readable login the line goes away.
    writeFileSync(who.file, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN("ok"), expiresAt: Date.now() + 1000 } }));
    expect(await login.current()).not.toBeNull();
    expect(login.hint?.()).toBeNull();
  });
});

function digest(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else h.update(p).update(readFileSync(p)); } };
  walk(dir);
  return h.digest("hex");
}

describe.skipIf(!official || process.platform === "darwin")("renewing through the official claude binary (stand-in OAuth server, fake store)", () => {
  it("renews an expired login once, with no model call, and rotates the stored refresh token", async () => {
    const who = seller(-60_000), s = await stand();
    const cred = await login(who, s).renew();
    expect(s.refreshes()).toBe(1);
    expect(s.seen.filter(r => r.path.endsWith("/oauth/token"))).toHaveLength(1);
    expect(s.seen.some(r => /messages|complete/.test(r.path))).toBe(false);
    expect(cred.access).toMatch(/^standin-access-1-/);
    expect(cred.expires).toBeGreaterThan(Date.now() + 3000_000);
    expect(store(who).refreshToken).toBe(s.current());
    expect(JSON.stringify(cred)).not.toContain("refresh");
  });
  it("a fresh login is not renewed by the host's read", async () => {
    const who = seller(3600_000), s = await stand();
    const cred = await login(who, s).current();
    expect(cred?.access).toBe(TOKEN("old"));
    expect(s.seen).toHaveLength(0);
  });
  it("a refused refresh token says to sign in again", async () => {
    const who = seller(-60_000, "refresh-the-server-does-not-know"), s = await stand("fake-refresh-0");
    await expect(login(who, s).renew()).rejects.toThrow(new LoginRefused("Sign in to Claude Code again."));
  });
  it("no claude program on this computer says to sign in again", async () => {
    const who = seller(-60_000);
    await expect(claudeLogin({ platform: "linux", binary: async () => null, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home }).renew()).rejects.toThrow("Sign in to Claude Code again.");
  });
  it("the seller's own CLI keeps working after AgenC's renewal, and AgenC after the CLI's", async () => {
    const who = seller(-60_000), s = await stand();
    const mine = login(who, s);
    // AgenC renews first (token expired). The seller's CLI reads the rotated store and is still signed in.
    const first = await mine.renew();
    expect(loggedIn(await ownCli(who, s))).toBe(true);
    expect(s.reused()).toBe(0);
    // The login expires again. The seller's CLI renews it on its own; AgenC reads the result and keeps working.
    const file = JSON.parse(readFileSync(who.file, "utf8")); file.claudeAiOauth.expiresAt = Date.now() - 1000; writeFileSync(who.file, JSON.stringify(file));
    expect(loggedIn(await ownCli(who, s))).toBe(true);
    const viaCli = await mine.current();
    expect(viaCli?.access).not.toBe(first.access);
    expect(viaCli!.expires).toBeGreaterThan(Date.now());
    // AgenC renews again after the CLI's own renewal and nothing was signed out.
    file.claudeAiOauth = { ...store(who), expiresAt: Date.now() - 1000 }; writeFileSync(who.file, JSON.stringify(file));
    const again = await mine.renew();
    expect(again.expires).toBeGreaterThan(Date.now());
    expect(loggedIn(await ownCli(who, s))).toBe(true);
    expect(s.reused()).toBe(0);
    expect(s.refreshes()).toBe(3);
  }, 60_000);
  it("both renewing at the same moment: neither side ends up signed out", async () => {
    const who = seller(-60_000), s = await stand();
    const [a, b] = await Promise.all([login(who, s).renew().catch(e => e as Error), ownCli(who, s)]);
    const after = await ownCli(who, s);
    const mine = await login(who, s).current();
    // Record the measurement in the test name's output for the report.
    console.log("concurrent renewal: refreshes", s.refreshes(), "reused", s.reused(), "agenc", a instanceof Error ? a.message : "ok", "cli loggedIn", loggedIn(b as { out: string }), "after loggedIn", loggedIn(after), "agenc current", !!mine);
    expect(s.reused()).toBe(0);
    expect(loggedIn(after)).toBe(true);
    expect(mine?.expires ?? 0).toBeGreaterThan(Date.now());
  }, 60_000);
});

// macOS only: this PC cannot run it. The lead runs it on the Mac. A throwaway keychain, never the login keychain.
describe.skipIf(process.platform !== "darwin")("the macOS Keychain item (throwaway keychain)", () => {
  it("reads the item Claude Code's own service and account name, through /usr/bin/security", async () => {
    const root = tmp(), keychain = join(root, "test.keychain-db"), config = join(root, "home", ".claude");
    mkdirSync(config, { recursive: true });
    const sec = (...a: string[]) => { const r = spawnSync("/usr/bin/security", a, { encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); };
    const before = spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
    try {
    sec("create-keychain", "-p", "pw", keychain);
    sec("unlock-keychain", "-p", "pw", keychain);
    const env = { CLAUDE_CONFIG_DIR: config, USER: "tester" };
    writeFileSync(join(config, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: claudeAccountId } }));
    const item = claudeKeychainItem(config, env);
    const json = JSON.stringify({ claudeAiOauth: { accessToken: TOKEN("keychain"), refreshToken: "fake-refresh", expiresAt: Date.now() + 3600_000 } });
    sec("add-generic-password", "-a", item.account, "-s", item.service, "-w", json, keychain);
    const cred = await claudeLogin({ binary: async () => null, env, home: join(root, "home"), platform: "darwin", keychain }).current();
    expect(cred?.access).toBe(TOKEN("keychain"));
    expect(existsSync(join(config, ".credentials.json"))).toBe(false);
    } finally {
      spawnSync("/usr/bin/security", ["delete-keychain", keychain]);
      const now = spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
      if (now !== before) spawnSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...before.split("\n").map(l => l.trim().replace(/^"|"$/g, "")).filter(Boolean)]);
    }
  });
});

it("refuses, under test, a macOS read that would reach the real login Keychain", async () => {
  const who = seller(3600_000);
  const real = claudeLogin({ binary: async () => null, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home, platform: "darwin" });
  await expect(real.current()).rejects.toThrow(/real Keychain/);
  // A throwaway keychain, or a stand-in for /usr/bin/security, is fine.
  const fake = claudeLogin({ binary: async () => null, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home, platform: "darwin", security: async () => ({ code: 44, out: "" }) });
  expect(await fake.current()).not.toBeUndefined();
});

// Review of 0.1.24: a renewal whose program could not start, or did not finish in time, left an expired login refused
// for good ("Sign in to Claude Code again."), as if Claude Code were signed out. Only a renewal that ran says so.
describe("a renewal whose program did not run to its end", () => {
  const renewWith = (who: ReturnType<typeof seller>, binary: string, renewTimeoutMs?: number) => claudeLogin({ platform: "linux",
    binary: async () => binary, env: { HOME: who.home, CLAUDE_CONFIG_DIR: who.config }, home: who.home, ...(renewTimeoutMs !== undefined && { renewTimeoutMs }) }).renew();
  const script = (who: ReturnType<typeof seller>, name: string, body: string) => {
    const file = join(who.root, name);
    writeFileSync(file, "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
    return file;
  };

  it("could not start, with an expired login: tried again later, never a refusal", async () => {
    const who = seller(-60_000);
    const error = await renewWith(who, join(who.root, "no-such-claude")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenewalNotRun);
    expect(error).not.toBeInstanceOf(LoginRefused);
  });

  it("did not finish in time, with an expired login: tried again later, never a refusal", async () => {
    const who = seller(-60_000);
    const error = await renewWith(who, script(who, "slow-claude", "exec sleep 5"), 200).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RenewalNotRun);
  });

  it("ran to its end and the login is still expired: Claude Code is signed out, a refusal", async () => {
    const who = seller(-60_000);
    await expect(renewWith(who, script(who, "quick-claude", "exit 0"))).rejects.toBeInstanceOf(LoginRefused);
  });
});
