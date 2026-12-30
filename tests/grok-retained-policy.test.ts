/** Inert packages in a temporary home. No programs, services or machine probes run. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkComputer, verifyPackage } from "../packaging/bot/installer.mjs";
import { ARC, LICENSES, RELAY } from "../packaging/bot/messages.mjs";
import { TOOLS } from "../scripts/check-bot-market.mjs";
import { checkGrokFile, excludeHeadlessMessages, excludeWebMessages } from "../scripts/exclude-headless-messages.mjs";
import { invented } from "../src/main/headless/bot/package/package.fixture.js";
import { placesIn } from "../src/main/headless/bot/package/places.js";
import type { Setup } from "../src/main/headless/bot/package/setup.js";
import { botPaths } from "../src/main/headless/bot/paths.js";
import { sol, usdc } from "../src/main/headless/bot/money.js";

const { machine, probe } = vi.hoisted(() => ({
  machine: vi.fn(async () => [{ id: "node", works: true, line: "Node", help: [] }]),
  probe: vi.fn(() => ({ status: 0, stdout: "arc 0.1.0\n" })),
}));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), spawnSync: probe }));
vi.mock("../src/main/headless/bot/package/computer.js", () => ({ checkComputer: machine }));

// The template above uses the plain tree verifier. Only setup and versions get the Grok verifier.
vi.doMock("../src/main/headless/bot/package/packageTree.js", async () => ({
  ...await vi.importActual<object>("../src/main/headless/bot/package/packageTree.js"), verifyPackage,
}));
const { finish, goBack, install, update } = await import("../src/main/headless/bot/package/setup.js");
const { damage, inUse } = await import("../src/main/headless/bot/package/versions.js");
const { readStep } = await import("../src/main/headless/bot/package/switchVersion.js");
const { Messages } = await import("../src/main/headless/bot/messages/desk.js");
const { Relay } = await import("../src/main/headless/bot/messages/relay.js");
const { checkLines } = await vi.importActual<typeof import("../src/main/headless/bot/package/computer.js")>(
  "../src/main/headless/bot/package/computer.js");

const legacy = "0.1.48", first = "0.1.49-preview.1", next = "0.1.49-preview.2";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const pins = (version: string) => ({
  target: "linux-x64", buildSha256: sha("arc " + version), descriptorSha256: sha("relay\n"), noticesSha256: sha("notices " + version),
});
function use(version: string) {
  vi.stubGlobal("__AGENC_MARKET_VERSION__", version);
  vi.stubGlobal("__AGENC_GROK_MESSAGES__", pins(version));
}

let home: string, setup: Setup;
function restart(): Setup {
  const places = placesIn();
  expect(places.home).toBe(home);
  expect(places.state).toBe(join(home, "sample-state"));
  return {
    places, node: join(home, "unused"), feed: null,
    background: { open: async () => null, running: vi.fn(async () => false), start: vi.fn(), stop: vi.fn() },
    tryParts: vi.fn(async (folder: string) => existsSync(join(folder, ARC)) ? ["market_answer", "market_messages"] : ["market_answer"]),
    hasWallet: () => false, keepsPassphrase: () => false, tell() {},
  };
}

// Start at the unpacked tree, as the private install-file path does after checking the archive.
async function put(version: string) {
  use(version === legacy ? first : version);
  const work = join(setup.places.programs, ".download." + version);
  const folder = join(work, "agenc-market");
  if (version === legacy) invented(folder, version);
  else {
    for (const dir of ["agenc-messages", "legal"]) mkdirSync(join(folder, dir), { recursive: true, mode: 0o700 });
    invented(folder, version, {
      "build.json": JSON.stringify({ version, messages: pins(version) }), "setup.mjs": "sample setup",
      [ARC]: "arc " + version, [RELAY]: "relay\n", [LICENSES]: "notices " + version,
    });
    chmodSync(join(folder, ARC), 0o700);
  }
  writeFileSync(join(work, "archive"), version);
  try { return await install(setup, work, sha(version)); }
  finally { rmSync(work, { recursive: true, force: true }); }
}

const session = "1".repeat(16), time = 1_800_000_000_000;
async function allowThenStop() {
  const relay = new Relay({ call: vi.fn(), stop: vi.fn() }, "a_" + "a".repeat(22), "sample_me", []);
  relay.find = async () => "a_" + "b".repeat(22);
  relay.open = async () => 7;
  relay.confirm = async () => "1".repeat(48);
  let now = time;
  const desk = new Messages(botPaths(), async () => relay, () => now);
  const run = (input: unknown) => desk.run(session, input, new AbortController().signal);
  const { ask } = await run({ action: "ask", name: "sample_peer" });
  expect(ask).toBeTruthy();
  now += 5_000;
  expect((await run({ action: "allow", ask })).failed).toBeFalsy();
  expect((await run({ action: "stop" })).aboutContacts).toEqual([{ name: "sample_peer", state: "stopped" }]);
}

// Reload the policy with fresh paths. Check what it enforces, independently of the files' bytes.
async function reopened() {
  vi.resetModules();
  const { messagesRestricted, requireUnrestricted, reserveMoney, withMoneyLock } = await import("../src/main/headless/bot/money-policy.js");
  const { messagesOnly, transaction } = await import("../src/main/headless/bot/messages/book.js");
  const paths = botPaths();
  expect(paths.home).toBe(setup.places.state);
  expect(messagesRestricted(paths)).toBe(true);
  expect(() => requireUnrestricted(paths)).toThrow(/reads messages/);
  expect(messagesOnly(paths, "")).toBe(true);
  expect(messagesOnly(paths, session)).toBe(false);
  expect(transaction(join(paths.home, "messages"), book => book.contacts[0]?.grants)).toEqual([]);
  expect(existsSync(paths.wallet)).toBe(false);
  return (ask: string, at: number, tokens: bigint, lamports: bigint) => withMoneyLock(paths, () =>
    reserveMoney(paths, { ask, quote: "sample-" + ask, at, costs: [usdc(tokens), sol(lamports)] }));
}

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("Grok retained Messages policy", () => {
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "grok-policy-")));
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGENC_MARKET_HOME", join(home, "sample-state"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    setup = restart();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("counts reservations from both private versions after stop, rollback and a fresh start", async () => {
    expect((await put(first)).ok).toBe(true);
    expect(existsSync(setup.places.state)).toBe(false);
    await allowThenStop();
    const reserve = await reopened();
    await reserve("one", time + 6_000, 4_000_000n, 20_000_000n);

    expect((await put(next)).ok).toBe(true);
    setup = restart();
    const afterUpdate = await reopened();
    await afterUpdate("two", time + 7_000, 1_000_000n, 10_000_000n);
    expect((await goBack(setup)).ok).toBe(true);
    use(first);
    setup = restart();
    expect(inUse(setup.places)).toEqual({ current: first, previous: next });
    const afterBack = await reopened();
    await expect(afterBack("one", time + 8_000, 1n, 1n)).rejects.toMatchObject({ error: "unknown_outcome" });
    await expect(afterBack("three", time + 8_000, 1n, 1n)).rejects.toMatchObject({ error: "over_limit" });
    await expect(afterBack("fee", time + 8_000, 0n, 15_000_001n)).rejects.toMatchObject({ error: "over_limit" });
    expect((await update(setup)).ok).toBe(true);
    use(next);
    expect(inUse(setup.places)).toEqual({ current: next, previous: first });
    const again = await reopened();
    await expect(again("three", time + 86_400_000 + 5_999, 1n, 1n)).rejects.toMatchObject({ error: "over_limit" });
    await again("three", time + 86_400_000 + 6_000, 4_000_000n, 35_000_000n);
  });

  it("refuses an explicit rollback to the pre-Messages version even after the contact was stopped", async () => {
    expect((await put(legacy)).ok).toBe(true);
    expect((await put(next)).ok).toBe(true);
    await allowThenStop();
    setup = restart();
    const result = await goBack(setup);
    expect(result.ok).toBe(false);
    expect(result.lines[0]).toMatch(/separate from Market/);
    expect(setup.tryParts).not.toHaveBeenCalled();
    expect(inUse(setup.places)).toEqual({ current: next, previous: legacy });
    await reopened();
  });

  // Interrupt a real switch after the links change, before the failed start can be undone.
  async function interruptedUpgrade(from: string) {
    expect((await put(from)).ok).toBe(true);
    vi.mocked(setup.background.running).mockResolvedValue(true);
    vi.mocked(setup.background.start).mockRejectedValueOnce(new Error("not ready"));
    vi.mocked(setup.background.stop).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("interrupted"));
    await expect(put(next)).rejects.toThrow("interrupted");
    setup = restart();
    expect(readStep(setup.places)).toEqual({ before: { current: from, previous: null }, to: next, ran: true });
    expect(inUse(setup.places)).toEqual({ current: next, previous: from });
  }

  it.each([true, false])("finishes an interrupted combined update with restart success = %s", async success => {
    await interruptedUpgrade(first);
    await allowThenStop();
    if (!success) vi.mocked(setup.background.start).mockRejectedValueOnce(new Error("not ready"));
    expect(await finish(setup)).toBe(true);
    const current = success ? next : first;
    expect(inUse(setup.places)).toEqual({ current, previous: success ? first : null });
    expect(readStep(setup.places)).toBeNull();
    use(current);
    expect(damage(setup.places, current)).toBeNull();
    await reopened();
    expect(await finish(setup)).toBe(true);
    expect(setup.background.start).toHaveBeenCalledTimes(success ? 1 : 2);
  });

  it("can still recover to a pre-Messages version before the first grant", async () => {
    await interruptedUpgrade(legacy);
    expect(damage(setup.places, legacy)).toBeNull();
    vi.mocked(setup.background.start).mockRejectedValueOnce(new Error("not ready"));
    expect(await finish(setup)).toBe(true);
    expect(inUse(setup.places)).toEqual({ current: legacy, previous: null });
    expect(readStep(setup.places)).toBeNull();
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it("keeps a pre-Messages version inactive if the first grant preceded recovery", async () => {
    await interruptedUpgrade(legacy);
    await allowThenStop();
    await reopened();
    expect(damage(setup.places, legacy)).toMatch(/separate from Market/);
    const starts: (string | null)[] = [];
    vi.mocked(setup.background.start).mockImplementation(async () => {
      const { current } = inUse(setup.places);
      starts.push(current);
      if (current === next) throw new Error("not ready");
    });
    await finish(setup);
    expect.soft(starts).not.toContain(legacy);
    expect(inUse(setup.places).current).not.toBe(legacy);
  });

  // Exercise the real argument dispatch, output formatter and exit status, without a CLI process.
  // The template's import of checkSystem remains the fake above. Supply the sample bundle directory.
  async function check(json: boolean, arch = "x64") {
    const folder = realpathSync(setup.places.current);
    let output = "";
    const cli = Object.create(process, {
      arch: { value: arch }, umask: { value: vi.fn() }, exitCode: { writable: true },
      argv: { value: ["node", join(folder, "setup.mjs"), "--check", ...(json ? ["--json"] : [])] },
      stdout: { value: { write: (line: string) => { output += line; } } },
      stderr: { value: { write: vi.fn() } },
    });
    vi.resetModules();
    vi.stubGlobal("process", cli);
    vi.stubGlobal("__AGENC_RELEASE_FEED__", null);
    vi.doMock("../src/main/headless/bot/package/background.js", () => ({ backgroundOf: () => setup.background }));
    vi.doMock("../src/main/headless/bot/package/computer.js", () => ({
      thisComputer: () => ({}), checkLines, checkComputer: () => checkComputer({}, folder),
    }));
    try {
      await import("../src/main/headless/bot/package/main.js");
      await vi.waitFor(() => expect(cli.exitCode).toBeDefined(), { interval: 5 });
      expect(cli.stderr.write).not.toHaveBeenCalled();
      expect(machine).toHaveBeenCalledOnce();
      expect(setup.background.start).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
      return { output, code: cli.exitCode };
    } finally {
      vi.doUnmock("../src/main/headless/bot/package/background.js");
      vi.doUnmock("../src/main/headless/bot/package/computer.js");
    }
  }

  it("--check --json retains a failed Market finding when the local helper works", async () => {
    expect((await put(first)).ok).toBe(true);
    machine.mockResolvedValueOnce([{ id: "market", works: false, line: "Offline", help: [] }]);
    const { output, code } = await check(true);
    expect(JSON.parse(output)).toMatchObject({ version: first, works: false, findings: [
      { id: "market", works: false }, { id: "messages", works: true },
    ] });
    expect(code).toBe(1);
    expect(existsSync(setup.places.state)).toBe(false);
    expect(probe).toHaveBeenCalledExactlyOnceWith(join(setup.places.programs, first, ARC), ["--version"],
      expect.objectContaining({ env: { LANG: "C" }, timeout: 3000 }));
  });

  it("--check explains a helper startup failure and exits unsuccessfully", async () => {
    expect((await put(first)).ok).toBe(true);
    probe.mockReturnValueOnce({ status: 1, stdout: "" });
    const { output, code } = await check(false);
    expect(code).toBe(1);
    expect(output).toContain("NO  The Messages helper could not start.");
    expect(output).toMatch(/Linux x64 with glibc \d+\.\d+/);
    expect(output).toContain("One thing does not work.");
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it("--check reports Market availability on another CPU without starting the Linux x64 helper", async () => {
    expect((await put(first)).ok).toBe(true);
    const { output, code } = await check(true, "arm64");
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ works: true, findings: [
      { id: "node", works: true }, { id: "messages", works: true, line: expect.stringContaining("Market can run without Messages") },
    ] });
    expect(probe).not.toHaveBeenCalled();
    expect(existsSync(setup.places.state)).toBe(false);
  });

  it("--check reads the selected version without completing an interrupted switch or changing the policy", async () => {
    await interruptedUpgrade(first);
    await allowThenStop();
    const pending = readStep(setup.places);
    const { output, code } = await check(true);
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ version: next, works: true, findings: [
      { id: "node", works: true }, { id: "messages", works: true },
    ] });
    expect(readStep(setup.places)).toEqual(pending);
    expect(inUse(setup.places)).toEqual({ current: next, previous: first });
    await reopened();
  });
});

it("keeps the Grok-only tool out of public, headless and offline Market catalogs", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { publicConnector } = await import("../src/main/headless/grokPublic.js");
  const { registerMarketTools } = await import("../src/main/market/marketTools.js");
  const { toolsOf } = await import("../src/main/headless/bot/registry.js");
  const offline = JSON.parse(readFileSync("src/main/outsideAgents/market-tools.json", "utf8"));
  const register = vi.spyOn(McpServer.prototype, "registerTool");
  const unused = vi.fn(() => { throw new Error("No service in this fixture"); });
  publicConnector(unused, first, false);
  const publicTools = register.mock.calls.map(([name]) => name);
  register.mockClear();
  registerMarketTools(new McpServer({ name: "fixture", version: first }), { agentConnection: unused }, null, { headless: true });
  for (const names of [publicTools, register.mock.calls.map(([name]) => name), offline.tools.map(({ name }: { name: string }) => name)]) {
    expect(names).toContain("market_find");
    expect(names).not.toContain("market_messages");
  }
  expect(unused).not.toHaveBeenCalled();
  const market = toolsOf().map(tool => tool.name).sort();
  expect(market).toEqual(TOOLS.filter(name => name !== "market_messages"));

  const code = JSON.stringify({ tools: [...market, "market_messages"], pins: pins(first) });
  checkGrokFile("agenc-market.mjs", code, pins(first));
  expect(() => excludeHeadlessMessages("market.mjs", code)).toThrow(/headless/);
  expect(() => excludeWebMessages.generateBundle({}, {
    chunk: { type: "chunk", fileName: "index.js", modules: {}, code },
  })).toThrow(/headless/);
});
