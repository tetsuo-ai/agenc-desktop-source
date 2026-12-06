/**
 * Live, off by default: every agent's own add and remove, with the real CLIs,
 * each in a throwaway home (never the person's own settings). No sign-in, no
 * model turn, no wallet.
 *
 *   AGENC_CONNECT_REGISTRY_LIVE=all (or a list: grok,gemini,...)
 *   AGENC_CONNECT_REGISTRY_PATH=<folders with the CLIs, PATH style> (put first on PATH)
 *   AGENC_CONNECT_REGISTRY_LOG=<file>  (what each step did)
 */
import { describe, expect, it } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { CONNECT_AGENT_IDS, detectConnectAgent, type ConnectAgentId } from "./agentRegistry.js";
import { MarketConnections, runCliCommand } from "./marketConnections.js";

const LIVE = process.env.AGENC_CONNECT_REGISTRY_LIVE ?? "";
const wanted = (id: ConnectAgentId): boolean => LIVE === "all" || LIVE.split(",").includes(id);
const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const log = (line: string): void => {
  const file = process.env.AGENC_CONNECT_REGISTRY_LOG;
  if (file !== undefined) appendFileSync(file, `${new Date().toISOString()} ${line}\n`);
};

/** A throwaway home with every agent's config variable pointed into it. */
function throwawayEnv(home: string): NodeJS.ProcessEnv {
  const extra = process.env.AGENC_CONNECT_REGISTRY_PATH ?? "";
  return {
    PATH: [extra, process.env.PATH ?? ""].filter(Boolean).join(delimiter),
    HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"), XDG_STATE_HOME: join(home, ".local", "state"),
    CLAUDE_CONFIG_DIR: join(home, ".claude-config"), CODEX_HOME: join(home, ".codex"), HERMES_HOME: join(home, ".hermes"),
    GROK_HOME: join(home, ".grok"), GEMINI_CLI_HOME: home, PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
    LANG: "C.UTF-8", TERM: "dumb", NO_COLOR: "1",
  };
}

/** Where each agent keeps the entry, in that home. */
function configFile(id: ConnectAgentId, home: string): string {
  switch (id) {
    case "claude-code": return join(home, ".claude-config", ".claude.json");
    case "codex": return join(home, ".codex", "config.toml");
    case "grok": return join(home, ".grok", "config.toml");
    case "antigravity": return join(home, ".gemini", "config", "mcp_config.json");
    case "gemini": return join(home, ".gemini", "settings.json");
    case "opencode": return join(home, ".config", "opencode", "opencode.jsonc");
    case "pi": return join(home, ".pi", "agent", "mcp.json");
    case "hermes": return join(home, ".hermes", "config.yaml");
  }
}

describe.skipIf(LIVE.length === 0)("each agent's own add and remove, live, throwaway homes", () => {
  for (const id of CONNECT_AGENT_IDS) {
    it.skipIf(!wanted(id))(id, async () => {
      const home = mkdtempSync(join(tmpdir(), `agenc-registry-live-${id}-`));
      const userData = mkdtempSync(join(tmpdir(), `agenc-registry-live-${id}-profile-`));
      try {
        const env = throwawayEnv(home);
        // Codex refuses a CODEX_HOME that does not exist.
        for (const dir of [env.CODEX_HOME!, env.CLAUDE_CONFIG_DIR!]) mkdirSync(dir, { recursive: true });
        const detection = await detectConnectAgent(id, env);
        log(`${id}: ${detection.installed ? `${detection.path} ${detection.version}` : "not installed"}`);
        expect(detection.installed).toBe(true);
        const connections = new MarketConnections({
          userDataPath: userData, detect: agent => detectConnectAgent(agent, env),
          bridge: () => ({ command: process.execPath, args: [BRIDGE], env: { ELECTRON_RUN_AS_NODE: "1" } }),
          baseEnv: () => env,
          marketOnlyBinding: () => { throw new Error("no bridge call in this test"); },
          agentConnection: () => async () => { throw new Error("no wallet in this test"); },
          run: async (command, runEnv) => {
            const result = await runCliCommand(command, runEnv);
            log(`${id}: ${command.args.slice(0, 2).join(" ")} -> ${result.ok ? "ok" : "failed"}: ${result.output.replace(/\s+/g, " ").trim().slice(0, 300)}`);
            return result;
          },
        });
        const state = await connections.state();
        const view = state.agents.find(agent => agent.id === id)!;
        if (view.cannotConnect !== null) {
          log(`${id}: cannot connect: ${view.cannotConnect}`);
          expect(await connections.connect(id)).toEqual({ ok: false, message: view.cannotConnect });
          return;
        }
        const connected = await connections.connect(id);
        log(`${id}: connect ${JSON.stringify(connected.ok ? "ok" : connected)}`);
        expect(connected.ok).toBe(true);
        const file = configFile(id, home);
        const written = readFileSync(file, "utf8");
        log(`${id}: ${file} has the entry: ${written.includes("agenc_market") && written.includes(userData)}`);
        expect(written).toContain("agenc_market");
        expect(written).toContain(BRIDGE);
        expect(written).toContain(userData);
        const disconnected = await connections.disconnect(id);
        log(`${id}: disconnect ${JSON.stringify(disconnected.ok ? "ok" : disconnected)}`);
        expect(disconnected.ok).toBe(true);
        const after = existsSync(file) ? readFileSync(file, "utf8") : "";
        expect(after).not.toContain(userData);
        if (id === "opencode") {
          expect((await connections.undo(id)).ok).toBe(true);
          expect(readFileSync(file, "utf8")).toBe(written);
          log(`${id}: put back: the file is as Connect left it`);
          expect((await connections.disconnect(id)).ok).toBe(true);
        }
        // Disconnect again with the entry gone: still fine.
        expect((await connections.disconnect(id)).ok).toBe(true);
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(userData, { recursive: true, force: true });
      }
    }, 180_000);
  }
});
