import { keepProviderAdmission, paidAgentStore } from "./paidAgent.js";
import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasKeyFor, jobKeyLine, serveJobKeys, type JobKeysDoor } from "./jobKeys.js";
import { JOB_KEYS_SOCKET, JOB_KEYS_TOKEN, keysForProvider, onlyKeyNames, readJobKeys, reportKeyFailure } from "./jobRoom/jobKeysClient.js";

const doors: JobKeysDoor[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const door of doors.splice(0)) await door.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function base(): string {
  const dir = mkdtempSync(join(tmpdir(), "job-keys-"));
  dirs.push(dir);
  return dir;
}

async function open(folder: string, env: () => Record<string, string>, more: Partial<Parameters<typeof serveJobKeys>[0]> = {}) {
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(), folder, sessionEnv: env, ...more });
  doors.push(door);
  return door;
}

/** One raw line on the door, as any process on this computer could send it. */
function raw(path: string, line: string): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const socket = connect(path, () => socket.write(line));
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (got += chunk));
    socket.on("close", () => resolve(got));
    socket.on("error", () => resolve(got));
  });
}

const KEYS = { DEEPSEEK_API_KEY: "sk-test-deepseek", DEEPSEEK_BASE_URL: "http://127.0.0.1:1/v1" };
const ON_DEEPSEEK = { jobModel: () => ({ provider: "deepseek", model: null }) };
/** A person with keys for several providers and a sign-in chosen for Grok and OpenAI. */
const MANY = {
  ...KEYS, XAI_API_KEY: "xai-secret", OPENAI_API_KEY: "sk-openai-secret", OPENAI_ORGANIZATION: "org-1",
  ANTHROPIC_API_KEY: "sk-ant-secret", GROK_AUTH_MODE: "oauth", OPENAI_AUTH_MODE: "oauth",
};

describe("the provider key door", () => {
  it("makes its folder 0700, its socket and its token 0600, and a new 32-byte token each start", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => KEYS);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(door.socketPath).mode & 0o777).toBe(0o600);
    expect(statSync(door.tokenPath).mode & 0o777).toBe(0o600);
    const first = readFileSync(door.tokenPath, "utf8").trim();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await door.close();
    doors.splice(0);
    expect(existsSync(door.tokenPath)).toBe(false);
    expect(existsSync(door.socketPath)).toBe(false);
    const again = await open(folder, () => KEYS);
    expect(readFileSync(again.tokenPath, "utf8").trim()).not.toBe(first);
  });

  it("closes a folder others could open before it serves", async () => {
    const folder = join(base(), "market-jobs");
    mkdirSync(folder, { mode: 0o755 });
    chmodSync(folder, 0o755);
    await open(folder, () => KEYS);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it("hands the program the chosen provider's key only, and only provider names", async () => {
    const folder = join(base(), "market-jobs");
    await open(folder, () => ({ ...MANY, PATH: "/usr/bin", AGENC_WALLET_SECRET: "never", HOME: "/home/x" }), ON_DEEPSEEK);
    const answer = await readJobKeys(join(folder, "agent_1"));
    expect(answer).toEqual({ env: KEYS, missing: null, model: { provider: "deepseek", model: null } });
  });

  it("never answers with every key: one provider's, on the wire too", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => MANY, ON_DEEPSEEK);
    const token = readFileSync(door.tokenPath, "utf8").trim();
    const reply = await raw(door.socketPath, JSON.stringify({ token, method: "keys" }) + "\n");
    expect(JSON.parse(reply).env).toEqual(KEYS);
    for (const secret of ["xai-secret", "sk-openai-secret", "sk-ant-secret", "oauth", "org-1"]) expect(reply).not.toContain(secret);
  });

  it("sets the chosen provider's sign-in choice to its key for a stranger's job, and keeps the person's for their own", async () => {
    const folder = join(base(), "market-jobs");
    let own = false;
    await open(folder, () => MANY, { readLaunch: async () => roomLaunch("core", own), jobModel: () => ({ provider: "grok", model: null }) });
    expect((await readJobKeys(join(folder, "agent_1")))?.env).toEqual({ XAI_API_KEY: "xai-secret", GROK_AUTH_MODE: "api-key" });
    expect((await readJobKeys(join(folder, "agent_1"), undefined, true))?.env.GROK_AUTH_MODE).toBe("api-key");
    own = true;
    expect((await readJobKeys(join(folder, "agent_1"), undefined, true))?.env.GROK_AUTH_MODE).toBe("oauth");
    expect(keysForProvider(MANY, "openai")).toEqual({ OPENAI_API_KEY: "sk-openai-secret", OPENAI_ORGANIZATION: "org-1", OPENAI_AUTH_MODE: "api-key" });
    expect(keysForProvider(MANY, "openai", true)).toEqual({ OPENAI_API_KEY: "sk-openai-secret", OPENAI_ORGANIZATION: "org-1", OPENAI_AUTH_MODE: "oauth" });
    expect(keysForProvider({ ...MANY, OPENAI_AUTH_MODE: "auto" }, "openai", true)).toEqual({ OPENAI_API_KEY: "sk-openai-secret", OPENAI_ORGANIZATION: "org-1" });
    expect(keysForProvider(MANY, "deepseek")).toEqual(KEYS);
    expect(keysForProvider(MANY, null)).toEqual({});
    expect(keysForProvider(MANY, "not-a-provider")).toEqual({});
  });

  it("returns metadata only for checks and releases a job credential once before expiry", async () => {
    const folder = join(base(), "market-jobs");
    const job = roomLaunch("claude-code");
    let launch: typeof job | null = null;
    const credential = { access: "fixture-credential", subject: "70c7084f-f685-47b6-9c18-b5de39732cc7", expires: Date.now() + 3_600_000 };
    const store = paidAgentStore(folder, { isEncryptionAvailable: () => true,
      encryptString: s => Buffer.from(s), decryptString: b => b.toString() }, {
      claude: { id: "claude", current: async () => credential, renew: async () => credential },
    });
    await store.saveHost("claude-code", credential);
    const door = await open(folder, () => MANY, { readLaunch: async () => launch, roomAgent: store.doorLogin });
    const token = readFileSync(door.tokenPath, "utf8").trim();
    const ask = (more: object = {}) => raw(door.socketPath, JSON.stringify({ token, method: "keys", ...more }) + "\n");
    expect(await ask({ check: true })).not.toContain("fixture-credential");
    expect(JSON.parse(await ask({ check: true })).roomAgent.ready).toBe(true);
    expect(JSON.parse(await ask({ source: "own" })).ok).toBe(false);
    launch = { ...job, deadline: 0 };
    expect(JSON.parse(await ask()).ok).toBe(false);
    launch = { ...roomLaunch("core") };
    expect(JSON.parse(await ask()).ok).toBe(false);
    keepProviderAdmission(folder, store.roomLogin()!.version!, credential.access);
    launch = job;
    expect(JSON.parse(await ask()).roomAgent.token).toBe("fixture-credential");
    expect(JSON.parse(await ask()).ok).toBe(false);
  });

  it("verifies a provider only for a wallet-launched check of the selected generation", async () => {
    const folder = join(base(), "market-jobs");
    const version = "a".repeat(64);
    let check = false;
    const verifyProvider = vi.fn(async () => null);
    const door = await open(folder, () => ({}), {
      readLaunch: async () => check ? { check: true } : roomLaunch("codex-api"),
      roomAgent: () => ({ id: "codex-api", version, token: "fixture-credential" }),
      verifyProvider,
    });
    const token = readFileSync(door.tokenPath, "utf8").trim();
    const verify = (generation: string) => raw(door.socketPath, JSON.stringify({ token, method: "verify", version: generation }) + "\n");
    expect(JSON.parse(await verify(version)).ok).toBe(false);
    check = true;
    expect(JSON.parse(await verify("b".repeat(64))).ok).toBe(false);
    expect(verifyProvider).not.toHaveBeenCalled();
    expect(JSON.parse(await verify(version))).toEqual({ ok: true, problem: null });
    expect(verifyProvider).toHaveBeenCalledOnce();
  });

  it("returns no Core keys for readiness", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => MANY, ON_DEEPSEEK);
    const token = readFileSync(door.tokenPath, "utf8").trim();
    const reply = JSON.parse(await raw(door.socketPath, JSON.stringify({ token, method: "keys", check: true }) + "\n"));
    expect(reply.env).toEqual({});
    expect(reply.model.provider).toBe("deepseek");
  });

  it("hands nothing when no provider is chosen", async () => {
    const folder = join(base(), "market-jobs");
    let own = false;
    await open(folder, () => MANY, { readLaunch: async () => roomLaunch("core", own), jobModel: () => null });
    expect(await readJobKeys(join(folder, "agent_1"))).toEqual({ env: {}, missing: null, model: null });
  });

  it("refuses a caller without the token, with a wrong one, or with no request", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => KEYS, ON_DEEPSEEK);
    const token = readFileSync(door.tokenPath, "utf8").trim();
    const wrong = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
    for (const line of [
      JSON.stringify({ method: "keys" }) + "\n",
      JSON.stringify({ token: wrong, method: "keys" }) + "\n",
      JSON.stringify({ token: token.slice(0, 10), method: "keys" }) + "\n",
      JSON.stringify({ token: 1, method: "keys" }) + "\n",
      "not json\n",
    ]) {
      const reply = await raw(door.socketPath, line);
      expect(JSON.parse(reply)).toEqual({ ok: false, error: "refused" });
      expect(reply).not.toContain("sk-test");
    }
    const unknown = JSON.parse(await raw(door.socketPath, JSON.stringify({ token, method: "wallet" }) + "\n"));
    expect(unknown.ok).toBe(false);
    expect(JSON.parse(await raw(door.socketPath, JSON.stringify({ token, method: "keys" }) + "\n")).env).toEqual(KEYS);
  });

  it("cuts off a line that never ends", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => KEYS);
    expect(await raw(door.socketPath, "x".repeat(70 * 1024))).toBe("");
  });

  it("the program refuses a token file others may read, or one in an open folder", async () => {
    const folder = join(base(), "market-jobs");
    const door = await open(folder, () => KEYS);
    chmodSync(door.tokenPath, 0o644);
    expect(await readJobKeys(join(folder, "agent_1"))).toBeNull();
    chmodSync(door.tokenPath, 0o600);
    chmodSync(folder, 0o750);
    expect(await readJobKeys(join(folder, "agent_1"))).toBeNull();
    chmodSync(folder, 0o700);
    expect(await readJobKeys(join(folder, "agent_1"))).not.toBeNull();
  });

  it("the program gets null when Desktop is not there", async () => {
    const folder = join(base(), "market-jobs");
    mkdirSync(folder, { mode: 0o700 });
    expect(await readJobKeys(join(folder, "agent_1"))).toBeNull();
    // A token left from a start that is gone, with no socket.
    writeFileSync(join(folder, JOB_KEYS_TOKEN), "a".repeat(64), { mode: 0o600 });
    expect(await readJobKeys(join(folder, "agent_1"), 2_000)).toBeNull();
    expect(existsSync(join(folder, JOB_KEYS_SOCKET))).toBe(false);
  });

  it("notes a key a job's model call was refused for, until a key for it is there", async () => {
    const folder = join(base(), "market-jobs");
    let env: Record<string, string> = {};
    const onKeyFailure = vi.fn();
    const onKeyFound = vi.fn();
    const door = await open(folder, () => env, { onKeyFailure, onKeyFound, ...ON_DEEPSEEK });
    const room = join(folder, "agent_1");
    expect(await reportKeyFailure(room, "deepseek")).toBe(true);
    expect(onKeyFailure).toHaveBeenCalledWith("deepseek");
    expect(door.missing()).toBe("deepseek");
    expect((await readJobKeys(room))?.missing).toBe("deepseek");
    expect(onKeyFound).not.toHaveBeenCalled();
    env = { DEEPSEEK_API_KEY: "sk-new" };
    expect(await readJobKeys(room)).toEqual({ env, missing: null, model: { provider: "deepseek", model: null } });
    expect(onKeyFound).toHaveBeenCalledWith("deepseek");
    expect(door.missing()).toBeNull();
    expect(await reportKeyFailure(room, "Not A Provider; rm")).toBe(false);
  });

  it("refuses a key failure for a provider paid jobs do not run on", async () => {
    const folder = join(base(), "market-jobs");
    const onKeyFailure = vi.fn();
    const door = await open(folder, () => KEYS, { onKeyFailure, ...ON_DEEPSEEK });
    expect(await reportKeyFailure(join(folder, "agent_1"), "grok")).toBe(false);
    expect(onKeyFailure).not.toHaveBeenCalled();
    expect(door.missing()).toBeNull();
  });

  it("knows which names are a provider's key, and says which key in plain words", () => {
    expect(hasKeyFor("deepseek", { DEEPSEEK_API_KEY: "k" })).toBe(true);
    expect(hasKeyFor("deepseek", { DEEPSEEK_BASE_URL: "http://x" })).toBe(false);
    expect(hasKeyFor("grok", { GROK_API_KEY: " " })).toBe(false);
    expect(onlyKeyNames({ XAI_API_KEY: "a", LD_PRELOAD: "/x.so", NODE_OPTIONS: "--require x", GROK_AUTH_MODE: "oauth", BAD: 1 }))
      .toEqual({ XAI_API_KEY: "a", GROK_AUTH_MODE: "oauth" });
    expect(onlyKeyNames({ XAI_API_KEY: "a\nb" })).toEqual({});
    expect(jobKeyLine("deepseek")).toBe("Paid jobs need a DeepSeek API key. A job could not reach the AI model without one. Add it in Settings > Providers.");
    expect(jobKeyLine("grok")).not.toMatch(/—/);
  });
});
