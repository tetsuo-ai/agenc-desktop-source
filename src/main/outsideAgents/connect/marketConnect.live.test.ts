/**
 * Live check, off by default: "Connect your agent" with the person's real
 * Claude Code and Codex, a stub wallet (no money), and never this computer's
 * own agent settings.
 *
 *   AGENC_MARKET_CONNECT_LIVE=claude-code,codex,refusal npx vitest run src/main/outsideAgents/connect/marketConnect.live.test.ts
 *
 * Connect and Disconnect run the CLIs' own `mcp add` / `mcp remove` against
 * throwaway config folders (CLAUDE_CONFIG_DIR, CODEX_HOME). The model turns
 * run with the person's own login and one-off settings that start the bridge
 * exactly as the added entry does (`claude -p --mcp-config <temp file>`,
 * `codex -c mcp_servers...`), so nothing is written to ~/.claude.json or
 * ~/.codex/config.toml. `AGENC_MARKET_CONNECT_LOG=<file>` keeps a log.
 */
import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserMcpServer, type MarketOnlyBindingHandle } from "../../browserMcp.js";
import type { WalletClient } from "../../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../../browserPane.js";
import type { DesktopControl } from "../../desktopControl.js";
import type { TerminalHost } from "../../terminal.js";
import type { ConnectAgentId } from "../../../shared/outsideAgents.js";
import { BRIDGE_SERVER_NAME, detectHarness, type HarnessId } from "../harnesses.js";
import { detectConnectAgent } from "./agentRegistry.js";
import { MarketConnections, runCliCommand } from "./marketConnections.js";
import { externalBridgeCommand } from "./connectCommands.js";

const wanted = (process.env.AGENC_MARKET_CONNECT_LIVE ?? "").split(",").map(item => item.trim()).filter(Boolean);
const LOG = process.env.AGENC_MARKET_CONNECT_LOG ?? null;
const note = (line: string): void => {
  const entry = `${new Date().toISOString()} ${line}`;
  console.log(entry);
  if (LOG !== null) appendFileSync(LOG, `${entry}\n`);
};
const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Lighthouse Poems", summary: "A stub service for a test.",
  description: "A stub service for a test.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One poem"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};
const FIND = "Call the market_find tool exactly once with the query \"poems\". Then reply with only the name of the first service it returned. Do not call any other tool.";
const ECHO = "Call the market_find tool exactly once with the query \"poems\". Then reply with only the exact text the tool returned, nothing else. Do not call any other tool.";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function run(file: string, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string, timeoutMs: number) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr, ms: Date.now() - started }); });
  });
}

/** Desktop's parts with a stub wallet, the real CLI commands, and the CLIs' config homes pointed at throwaway folders. */
async function desktop(configEnv: NodeJS.ProcessEnv) {
  const userData = temp("agenc-connect-live-");
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  const calls: Array<[string, string]> = [];
  const handles: MarketOnlyBindingHandle[] = [];
  const connections = new MarketConnections({
    userDataPath: userData,
    detect: id => detectConnectAgent(id, process.env),
    // As the app does, the bridge runs under a Node with ELECTRON_RUN_AS_NODE set (here plain Node, which ignores it).
    bridge: () => ({ command: process.execPath, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: "1" } }),
    baseEnv: () => ({ ...process.env, ...configEnv }),
    marketOnlyBinding: options => { const handle = server.marketOnlyBinding(options); handles.push(handle); return handle; },
    agentConnection: agent => async () => {
      const agentId = `agent_${agent}`;
      const client = { role: "agent", agentId, close: () => {},
        call: async (method: string) => { calls.push([agentId, method]); return { services: [STUB], total: 1, networkFee: usd(1) }; } } as unknown as WalletClient;
      return { client, agentId };
    },
    run: runCliCommand,
  });
  server.setMarketConnect(connections);
  server.onSocket(path => { if (path === null) connections.unpublishSocket(); else connections.publishSocket(path); });
  await server.start();
  cleanup.push(() => server.stop());
  return { server, connections, userData, calls, handles };
}

/** One model turn with one-off settings that start the bridge exactly like the entry Connect added. */
async function turn(agent: HarnessId, declared: string, userData: string, prompt: string) {
  const detection = await detectHarness(agent, process.env);
  const bridge = externalBridgeCommand({ command: process.execPath, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: "1" } }, declared as ConnectAgentId, userData);
  const project = temp("agenc-connect-project-");
  if (agent === "claude-code") {
    const config = join(project, "..", `${project.split("/").pop()}-mcp.json`);
    writeFileSync(config, JSON.stringify({ mcpServers: { [BRIDGE_SERVER_NAME]: { type: "stdio", command: bridge.command, args: bridge.args, env: bridge.env } } }), { mode: 0o600 });
    cleanup.push(() => rmSync(config, { force: true }));
    return run(detection.path!, ["-p", prompt, "--mcp-config", config, "--allowedTools", `mcp__${BRIDGE_SERVER_NAME}__market_find`], process.env, project, 240_000);
  }
  const toml = (value: string): string => JSON.stringify(value);
  return run(detection.path!, [
    "-c", `mcp_servers.${BRIDGE_SERVER_NAME}.command=${toml(bridge.command)}`,
    "-c", `mcp_servers.${BRIDGE_SERVER_NAME}.args=[${bridge.args.map(toml).join(", ")}]`,
    "-c", `mcp_servers.${BRIDGE_SERVER_NAME}.env={ ELECTRON_RUN_AS_NODE = "1" }`,
    "-c", `mcp_servers.${BRIDGE_SERVER_NAME}.tools.market_find.approval_mode="approve"`,
    "exec", "--skip-git-repo-check", prompt,
  ], process.env, project, 240_000);
}

describe.skipIf(wanted.length === 0)("Connect your agent, live, stub wallet, throwaway configs", () => {
  for (const agent of ["claude-code", "codex"] as const) {
    it.skipIf(!wanted.includes(agent))(`${agent}: Connect, one market_find through Desktop, Disconnect`, async () => {
      const home = temp(`agenc-connect-${agent}-config-`);
      const configEnv = agent === "codex" ? { CODEX_HOME: home } : { CLAUDE_CONFIG_DIR: home };
      const configFile = agent === "codex" ? join(home, "config.toml") : join(home, ".claude.json");
      const { connections, userData, calls, handles } = await desktop(configEnv);
      const detection = await detectHarness(agent, process.env);
      note(`${agent}: ${detection.version} at ${detection.path}`);

      const connected = await connections.connect(agent);
      expect(connected).toMatchObject({ ok: true });
      const written = readFileSync(configFile, "utf8");
      note(`${agent}: Connect ran its own mcp add; the throwaway config now has ${BRIDGE_SERVER_NAME}: ${written.includes(BRIDGE_SERVER_NAME)}`);
      expect(written).toContain(BRIDGE_SERVER_NAME);
      expect(written).toContain("--desktop-data");
      const listed = await runCliCommand({ file: detection.path!, args: ["mcp", agent === "codex" ? "list" : "list"] }, { ...process.env, ...configEnv });
      note(`${agent}: mcp list in the throwaway config:\n${listed.output.trim().split("\n").filter(line => !/^WARNING/.test(line)).join("\n")}`);

      const result = await turn(agent, agent, userData, FIND);
      note(`${agent}: model turn exit ${result.code} in ${(result.ms / 1000).toFixed(1)} s, answer: ${result.stdout.trim().split("\n").pop()}`);
      expect(result.stdout).toContain("Stub Lighthouse Poems");
      expect(calls).toEqual([[`agent_${agent}`, "market.find"]]);
      note(`${agent}: the stub wallet saw ${JSON.stringify(calls)}; last used ${connections.lastUsedAt(agent) !== null ? "recorded" : "missing"}`);
      for (const handle of handles) {
        expect(result.stdout + result.stderr).not.toContain(handle.token);
        expect(readFileSync(configFile, "utf8")).not.toContain(handle.token);
      }

      const gone = await connections.disconnect(agent);
      expect(gone).toMatchObject({ ok: true });
      const after = readFileSync(configFile, "utf8");
      note(`${agent}: Disconnect ran its own mcp remove; ${BRIDGE_SERVER_NAME} still in the throwaway config: ${after.includes(BRIDGE_SERVER_NAME)}`);
      expect(after).not.toContain(BRIDGE_SERVER_NAME);
    }, 300_000);
  }

  it.skipIf(!wanted.includes("refusal"))("an unconnected name is refused, and a closed Desktop says so (Claude Code)", async () => {
    const { connections, userData, calls, server } = await desktop({ CLAUDE_CONFIG_DIR: temp("agenc-connect-unused-") });
    // Nothing connected: Claude Code declares itself, Desktop refuses.
    const refused = await turn("claude-code", "claude-code", userData, ECHO);
    note(`refusal: exit ${refused.code} in ${(refused.ms / 1000).toFixed(1)} s, answer: ${refused.stdout.trim()}`);
    expect(refused.stdout).toContain("Connect this agent in AgenC Desktop's Market first.");
    // A name Desktop does not know at all.
    const unknown = await turn("claude-code", "unknown-agent", userData, ECHO);
    note(`unknown name "unknown-agent": exit ${unknown.code}, answer: ${unknown.stdout.trim()}`);
    expect(unknown.stdout).toContain("Connect this agent in AgenC Desktop's Market first.");
    // Desktop closed.
    void connections;
    await server.stop();
    const closed = await turn("claude-code", "claude-code", userData, ECHO);
    note(`closed Desktop: exit ${closed.code} in ${(closed.ms / 1000).toFixed(1)} s, answer: ${closed.stdout.trim()}`);
    expect(closed.stdout).toContain("Open AgenC Desktop to use Market.");
    expect(calls).toEqual([]);
  }, 600_000);
});
