import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, constants, mkdirSync, openSync, mkdtempSync, readSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, openSync: vi.fn(fs.openSync), readSync: vi.fn(fs.readSync) };
});
vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => "/nonexistent" } }));
import { findOnPath } from "../../../shared/commandLaunch.js";
import { spawnPathEnv } from "../../daemon/cli.js";
import { CODEX_KEYRING_LINE, codexLogin, codexStoreMode } from "./codex.js";
import { loginEnv, setProgramEnv } from "./home.js";
import { hostLogins } from "./index.js";
import { LoginRefused, RenewalNotRun } from "./types.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "round2-")); dirs.push(d); return d; };
const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
afterEach(() => {
  process.env.PATH = saved.PATH; process.env.HOME = saved.HOME;
  setProgramEnv(() => process.env);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = () => b({ alg: "none" }) + "." + b({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }) + ".sig";
const codexHome = (config?: string) => {
  const h = tmp();
  writeFileSync(join(h, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: jwt(), refresh_token: "r", account_id: "acct-1" } }));
  if (config !== undefined) writeFileSync(join(h, "config.toml"), config);
  return h;
};

describe("Codex's credential store setting", () => {
  it.each(["keyring", "auto", "ephemeral"])("does not read auth.json when the store is %s", async mode => {
    const home = codexHome(`cli_auth_credentials_store = "${mode}"\n`);
    const login = codexLogin({ home: () => home, binaries: async () => ["/nonexistent"] });
    expect(await codexStoreMode(home)).toBe(mode);
    expect(await login.current()).toBeNull();
    expect(await login.hint?.()).toBe(CODEX_KEYRING_LINE);
    const refused = await login.renew().catch(e => e);
    expect(refused).toBeInstanceOf(LoginRefused);
    expect(refused.signIn).toBe(false);
  });
  it.each([
    ["embedded instructions", 'developer_instructions = """' + "z".repeat(8 * 1024 * 1024) + '"""'],
    ["many settings", Array.from({length:100_000}, (_, i) => `setting_${i} = 1`).join("\n")],
  ])("keeps the paid account selected after oversized %s", async (_label, config) => {
    const home = codexHome(config + '\ncli_auth_credentials_store = "file"\n');
    const login = codexLogin({home: () => home, binaries: async () => []});
    expect((await login.current())?.subject).toBe("acct-1");
    expect(readSync).not.toHaveBeenCalled();
    expect((await login.renew()).subject).toBe("acct-1");
    writeFileSync(join(home, "config.toml"), config + '\ncli_auth_credentials_store = "keyring"\n');
    expect(await login.current()).toBeNull();
    expect(await login.hint?.()).toBe(CODEX_KEYRING_LINE);
  });

  it("retries when a large config exceeds the worker byte limit or cannot be parsed", async () => {
    const home = codexHome("# " + "x".repeat(1024 * 1024) + '\ncli_auth_credentials_store = "file"\n[');
    const login = codexLogin({ home: () => home, binaries: async () => [] });
    await expect(login.current()).rejects.toBeInstanceOf(RenewalNotRun);
    const path = join(home, "config.toml");
    writeFileSync(path, 'cli_auth_credentials_store = "file"\n#');
    const chunk = "x".repeat(1024 * 1024);
    for (let i = 0; i < 32; i++) appendFileSync(path, chunk);
    await expect(login.current()).rejects.toBeInstanceOf(RenewalNotRun);
    writeFileSync(join(home, "config.toml"), 'cli_auth_credentials_store = "file"');
    expect((await login.current())?.subject).toBe("acct-1");
  });

  it("times out a large config read and checks the same config again on retry", async () => {
    const home = codexHome("# " + "x".repeat(1024 * 1024));
    vi.useFakeTimers();
    try {
      const result = expect(codexStoreMode(home)).rejects.toBeInstanceOf(RenewalNotRun);
      vi.advanceTimersByTime(3_000);
      await result;
    } finally { vi.useRealTimers(); }
    expect(await codexStoreMode(home)).toBe("file");
  });

  it.skipIf(process.platform === "win32")("refuses a config pipe with no writer", async () => {
    const home = codexHome();
    execFileSync("mkfifo", [join(home, "config.toml")]);
    await expect(codexStoreMode(home)).rejects.toBeInstanceOf(RenewalNotRun);
  });

  it.skipIf(typeof constants.O_NONBLOCK !== "number")("requests a nonblocking descriptor before it knows the config file type", async () => {
    const home = codexHome('cli_auth_credentials_store = "auto"');
    expect(await codexStoreMode(home)).toBe("auto");
    const flags = vi.mocked(openSync).mock.calls.find(([file]) => file === join(home, "config.toml"))?.[1];
    expect(typeof flags).toBe("number");
    expect(Number(flags) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
  });

  it.skipIf(process.platform === "win32")("requires the opened config descriptor to be a regular file", async () => {
    const home = codexHome();
    symlinkSync("/dev/null", join(home, "config.toml"));
    await expect(codexStoreMode(home)).rejects.toThrow(RenewalNotRun);
  });

  it("retries an unreadable selector without using a stale file login", async () => {
    const home = codexHome('cli_auth_credentials_store = "keyring"');
    const config = join(home, "config.toml");
    const login = codexLogin({ home: () => home, binaries: async () => [] });
    expect(await login.current()).toBeNull();
    rmSync(config);
    mkdirSync(config);
    await expect(login.current()).rejects.toThrow("Codex could not read its credential store setting.");
    await expect(login.renew()).rejects.toThrow("Codex could not read its credential store setting.");
    rmSync(config, { recursive: true });
    writeFileSync(config, 'cli_auth_credentials_store = "file"');
    expect((await login.current())?.subject).toBe("acct-1");
  });
  it.each([undefined, 'model = "x"\n', 'cli_auth_credentials_store = "file"\n'])("reads auth.json when the store is the file (%s)", async config => {
    const home = codexHome(config);
    expect((await codexLogin({ home: () => home, binaries: async () => [] }).current())?.subject).toBe("acct-1");
  });
});

describe("a launchd-like PATH (an app opened from the Dock)", () => {
  it("still finds the seller's own programs and gives them the merged PATH", () => {
    const home = tmp();
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    for (const name of ["claude", "agy", "codex"]) { writeFileSync(join(home, ".local", "bin", name), "#!/bin/sh\n"); chmodSync(join(home, ".local", "bin", name), 0o755); }
    process.env.HOME = home;
    process.env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
    expect(findOnPath("claude", process.env)).toBeNull();
    hostLogins(home, false, spawnPathEnv);
    for (const name of ["claude", "agy", "codex"]) expect(findOnPath(name, spawnPathEnv())).toBe(join(home, ".local", "bin", name));
    const path = loginEnv({}).PATH!.split(":");
    expect(path).toContain(join(home, ".local", "bin"));
    expect(path).toContain("/opt/homebrew/bin");
  });
});

describe("Codex keyring and auto stores, read through the seller's own codex", () => {
  const standin = join(__dirname, "../../../../tests/fixtures/codex-room/standin-codex.mjs");
  it.each(["keyring", "auto"])("hands over the token of a %s store from the seller's codex app server, and never reads auth.json", async mode => {
    const home = codexHome(`cli_auth_credentials_store = "${mode}"\n`);
    const kr = join(home, "..", "keyring-" + mode + ".json");
    writeFileSync(kr, JSON.stringify({ tokens: { access_token: jwt() } }));
    const login = codexLogin({ home: () => home, binaries: async () => [], ownBinary: () => standin, env: { STANDIN_KEYRING_FILE: kr } });
    process.env.AGENC_HOST_LOGIN_CODEX_BINARY = standin;
    try {
      const cred = await login.current();
      expect(cred?.subject).toBe("acct-1");
      expect(await login.hint?.()).toBeNull();
      expect((await login.renew()).subject).toBe("acct-1");
    } finally { delete process.env.AGENC_HOST_LOGIN_CODEX_BINARY; rmSync(kr, { force: true }); }
  });
  it("shows the line for ephemeral and when the seller has no codex of their own", async () => {
    const eph = codexHome('cli_auth_credentials_store = "ephemeral"\n');
    expect(await codexLogin({ home: () => eph, binaries: async () => [], ownBinary: () => standin }).hint?.()).toBe(CODEX_KEYRING_LINE);
    const none = codexHome('cli_auth_credentials_store = "keyring"\n');
    const login = codexLogin({ home: () => none, binaries: async () => [], ownBinary: () => null });
    expect(await login.current()).toBeNull();
    expect(await login.hint?.()).toBe(CODEX_KEYRING_LINE);
  });
});

describe("Codex's store setting in TOML", () => {
  // Shapes from https://developers.openai.com/codex/config-sample/ plus the review's instructions block.
  it.each([
    ["multiline instructions", 'developer_instructions = """\n[Style]\nUse short sentences.\n"""'],
    ["literal multiline instructions", "developer_instructions = '''\ncli_auth_credentials_store = 'file'\n[Style]\n'''"],
    ["multiline list", 'project_doc_fallback_filenames = [\n  "README.md", # next fallback\n  "HACKING.md",\n]'],
    ["multiline inline table", 'approval_policy = { granular = {\n  rules = true, # require review\n  sandbox_approval = false,\n} }'],
    ["signed 64-bit limit", 'model_context_window = 9_223_372_036_854_775_807'],
    ["nested inline tables", 'approval_policy = { granular = { rules = true, sandbox_approval = false } }'],
    ["dotted keys", 'mcp_servers.docs.args = ["--stdio"]\nmcp_servers.docs.env = { MODE = "local" }'],
    ["comments and scalars", '# [profile]\nmodel = "x#1"\nhide_agent_reasoning = false\nproject_doc_max_bytes = 32_768'],
  ])("reads the root selector after %s", async (_shape, prefix) => {
    const home = codexHome(prefix + '\ncli_auth_credentials_store = "auto" # use the configured store\n');
    expect(await codexStoreMode(home)).toBe("auto");
    expect(await codexLogin({ home: () => home, binaries: async () => [] }).current()).toBeNull();
  });

  it.each([
    ["unfinished string", 'developer_instructions = """\n[Style]'],
    ["unfinished array", 'notify = ["notify-send"'],
    ["duplicate root key", 'cli_auth_credentials_store = "file"\n"cli_auth_credentials_store" = "auto"'],
    ["invalid table after the selector", 'cli_auth_credentials_store = "file"\n[profiles.work'],
    ["invalid later assignment", 'cli_auth_credentials_store = "file"\n[features]\nfast_mode ='],
    ["conflicting table", 'model = "x"\n[model]'],
    ["unknown store", 'cli_auth_credentials_store = "unknown"'],
    ["non-string store", 'cli_auth_credentials_store = ["file"]'],
    ["excess array nesting", "setting = " + "[".repeat(1010) + "0" + "]".repeat(1010)],
    ["invalid calendar date", 'last_checked = 2026-02-30T12:00:00Z'],
    ["integer outside the signed 64-bit range", 'model_context_window = 9_223_372_036_854_775_808'],
    ["invalid UTF-8", Buffer.from([35, 32, 255, 10])],
  ] as const)("retries %s before reading the file login", async (_shape, broken) => {
    const home = codexHome();
    const config = join(home, "config.toml");
    writeFileSync(config, broken);
    const login = codexLogin({ home: () => home, binaries: async () => [] });
    await expect(login.current()).rejects.toBeInstanceOf(RenewalNotRun);
    await expect(login.renew()).rejects.toBeInstanceOf(RenewalNotRun);
    writeFileSync(config, 'cli_auth_credentials_store = "file"');
    expect((await login.current())?.subject).toBe("acct-1");
  });

  it.each([
    ["single quotes", "cli_auth_credentials_store = 'keyring'\n", "keyring"],
    ["a table later in the file", "model = \"x\"\n[profiles.work]\ncli_auth_credentials_store = \"keyring\"\n", "file"],
    ["a top-level key before a table", "cli_auth_credentials_store = \"auto\"\n[profiles.work]\nmodel = \"y\"\n", "auto"],
    ["quoted project name", '[projects."/workspace/demo"]\ncli_auth_credentials_store = "auto"', "file"],
    ["array of tables", '[[skills.config]]\npath = "demo"\nenabled = true\ncli_auth_credentials_store = "auto"', "file"],
    ["escaped key and value", String.raw`"cli_auth_credentials_stor\u0065" = "k\u0065yring"`, "keyring"],
    ["an indented key", "  cli_auth_credentials_store = \"ephemeral\"\n", "ephemeral"],
  ])("%s", async (_n, text, mode) => { expect(await codexStoreMode(codexHome(text))).toBe(mode); });
});
