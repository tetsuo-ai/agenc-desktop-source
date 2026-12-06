/**
 * The agent registry: each entry's own add and remove commands (as their
 * `--help` shows them), detection, the plain line for an agent that cannot use
 * Market, and the settings-file edit with its copy and undo (OpenCode has no
 * `mcp remove`).
 */
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONNECT_AGENT_IDS, CONNECT_AGENTS, cannotConnect, connectSentence, detectConnectAgent, disconnectSentence,
  externalBridgeCommand, isConnectAgentId, parseVersion, type ConnectAgentId,
} from "./agentRegistry.js";
import { connectCommand, disconnectCommand } from "./connectCommands.js";
import { addEntryToJsonFile, parseJsonc, removeEntryFromJsonFile, removeJsoncMember, undoFileChange } from "./configFileEdit.js";
import { MarketConnections, type RunCommand } from "./marketConnections.js";
import { isRetiredAgent } from "../../../shared/outsideAgents.js";

const NODE_BRIDGE = { command: "/opt/AgenC/agenc", args: ["/opt/AgenC/resources/outside-agents/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };
const PROFILE = "/home/p/.config/AgenC";
const tail = (agent: ConnectAgentId) => [NODE_BRIDGE.args[0], "--agent", agent, "--desktop-data", PROFILE];
const add = (agent: ConnectAgentId) => connectCommand(agent, `/bin/${agent}`, externalBridgeCommand(NODE_BRIDGE, agent, PROFILE));

const temps: string[] = [];
const temp = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); temps.push(dir); return dir; };
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("agent registry", () => {
  it("lists the eight agents in Market's order, Claude Code and Codex first", () => {
    expect([...CONNECT_AGENT_IDS]).toEqual(["claude-code", "codex", "grok", "antigravity", "gemini", "opencode", "pi", "hermes"]);
    for (const id of CONNECT_AGENT_IDS) {
      expect(CONNECT_AGENTS[id].id).toBe(id);
      expect(CONNECT_AGENTS[id].scope).toBe(`agenc-desktop:outside-agent:${id}`);
      expect(CONNECT_AGENTS[id].checked.sources.length).toBeGreaterThan(0);
    }
    expect(isConnectAgentId("hermes")).toBe(true);
    expect(isConnectAgentId("../codex")).toBe(false);
    expect(isConnectAgentId("toString")).toBe(false);
  });

  it("builds each agent's own add command", () => {
    expect(add("claude-code").args).toEqual(["mcp", "add", "--scope", "user", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--",
      "/opt/AgenC/agenc", ...tail("claude-code")]);
    expect(add("codex").args).toEqual(["mcp", "add", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--", "/opt/AgenC/agenc", ...tail("codex")]);
    expect(add("grok").args).toEqual(["mcp", "add", "--scope", "user", "--env", "ELECTRON_RUN_AS_NODE=1", "agenc_market", "--",
      "/opt/AgenC/agenc", ...tail("grok")]);
    // agy: flags before the name.
    expect(add("antigravity").args).toEqual(["mcp", "add", "--env", "ELECTRON_RUN_AS_NODE=1", "agenc_market", "--",
      "/opt/AgenC/agenc", ...tail("antigravity")]);
    // gemini (yargs): the command is a positional before `--`, the bridge's own flags after it.
    expect(add("gemini").args).toEqual(["mcp", "add", "--scope", "user", "--env", "ELECTRON_RUN_AS_NODE=1", "agenc_market",
      "/opt/AgenC/agenc", "--", ...tail("gemini")]);
    expect(add("opencode").args).toEqual(["mcp", "add", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--", "/opt/AgenC/agenc", ...tail("opencode")]);
    expect(add("pi").args).toEqual(["mcp", "add", "agenc_market", "--env", "ELECTRON_RUN_AS_NODE=1", "--exposure", "direct", "--",
      "/opt/AgenC/agenc", ...tail("pi")]);
    // hermes: --args must be last; its prompt is answered yes.
    expect(add("hermes")).toEqual({ file: "/bin/hermes", input: "y\n", args: ["mcp", "add", "agenc_market", "--command", "/opt/AgenC/agenc",
      "--env", "ELECTRON_RUN_AS_NODE=1", "--args", ...tail("hermes")] });
    const bare = { ...NODE_BRIDGE, env: {} };
    expect(connectCommand("hermes", "/bin/hermes", bare).args).not.toContain("--env");
  });

  it("builds each agent's own remove command; OpenCode has none", () => {
    const remove = (agent: ConnectAgentId) => disconnectCommand(agent, `/bin/${agent}`);
    expect(remove("claude-code")!.args).toEqual(["mcp", "remove", "--scope", "user", "agenc_market"]);
    expect(remove("codex")!.args).toEqual(["mcp", "remove", "agenc_market"]);
    expect(remove("grok")!.args).toEqual(["mcp", "remove", "--scope", "user", "agenc_market"]);
    expect(remove("antigravity")!.args).toEqual(["mcp", "remove", "agenc_market"]);
    expect(remove("gemini")!.args).toEqual(["mcp", "remove", "--scope", "user", "agenc_market"]);
    expect(remove("pi")!.args).toEqual(["mcp", "remove", "agenc_market"]);
    expect(remove("hermes")).toEqual({ file: "/bin/hermes", args: ["mcp", "remove", "agenc_market"], input: "y\n" });
    expect(remove("opencode")).toBeNull();
  });

  it("refuses an environment value that could smuggle a line, for every agent", () => {
    for (const id of CONNECT_AGENT_IDS) {
      expect(() => connectCommand(id, "/bin/x", { ...NODE_BRIDGE, env: { A: "x\ny" } })).toThrow();
      expect(() => connectCommand(id, "/bin/x", { ...NODE_BRIDGE, env: { "a b": "x" } })).toThrow();
    }
  });

  it("knows each agent's way of saying the entry is already gone", () => {
    const gone = [
      "No MCP server named 'agenc_market' in user config", // grok
      "Error: MCP server \"agenc_market\" not found", // agy
      "Server \"agenc_market\" not found in user settings.", // gemini
      "No global MCP server named \"agenc_market\" in /h/.pi/agent/mcp.json.", // pi
      "✗ Server 'agenc_market' not found in config.", // hermes
    ];
    for (const line of gone) {
      const spec = CONNECT_AGENTS.grok.mcp;
      expect(spec.kind === "cli" && spec.alreadyGone.test(line)).toBe(true);
    }
  });

  it("Hermes counts as added only when it says it saved the entry", () => {
    const mcp = CONNECT_AGENTS.hermes.mcp;
    expect(mcp.kind === "cli" && mcp.addedWhen?.test("✓ Saved 'agenc_market' to ~/.hermes/config.yaml (4/4 tools enabled)")).toBe(true);
    expect(mcp.kind === "cli" && mcp.addedWhen?.test("Enable all 4 tools? [Y/n/select]:\n  Cancelled.")).toBe(false);
  });

  it("says plainly when an installed agent cannot use Market yet", () => {
    expect(parseVersion("grok 1.0.88 (2fe3608f7398)")).toEqual([1, 0, 88]);
    expect(parseVersion("Hermes Agent v0.23.2 (2026.9.24) · stable")).toEqual([0, 23, 2]);
    expect(cannotConnect(CONNECT_AGENTS.pi, "0.73.1")).toBe("Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later.");
    expect(cannotConnect(CONNECT_AGENTS.pi, "1.5.2")).toBeNull();
    expect(cannotConnect(CONNECT_AGENTS.pi, null)).toBe("Pi on this computer cannot use Market yet: update it to 0.99.0 or later.");
    expect(cannotConnect({ ...CONNECT_AGENTS.pi, mcp: { kind: "none", reason: "X cannot use Market yet: it has no MCP support." } }, "1.0.0"))
      .toBe("X cannot use Market yet: it has no MCP support.");
    for (const id of CONNECT_AGENT_IDS.filter(id => id !== "pi")) expect(cannotConnect(CONNECT_AGENTS[id], "0.0.1")).toBeNull();
  });

  it("says in one plain sentence what changes, without Market's forbidden words", () => {
    expect(connectSentence("grok")).toBe("Adds AgenC Market to Grok Build's tools for your user.");
    expect(disconnectSentence("hermes")).toBe("Removes AgenC Market from Hermes Agent's tools and closes its access.");
    expect(disconnectSentence("opencode")).toBe("Removes AgenC Market from OpenCode's settings file, keeping a copy you can put back, and closes its access.");
    for (const id of CONNECT_AGENT_IDS) {
      for (const text of [connectSentence(id), disconnectSentence(id), CONNECT_AGENTS[id].label]) {
        expect(text).not.toMatch(/—|escrow|lamport|transaction|signature/i);
      }
    }
  });

  it("detects an agent by its binary on PATH and asks only its version", async () => {
    const bin = temp("agenc-registry-bin-");
    const agy = join(bin, "agy");
    writeFileSync(agy, "#!/bin/sh\necho 1.5.10\n");
    chmodSync(agy, 0o755);
    const asked: Array<[string, readonly string[]]> = [];
    const found = await detectConnectAgent("antigravity", { PATH: bin }, async (file, args) => { asked.push([file, args]); return "1.5.10\n"; });
    expect(found).toEqual({ id: "antigravity", installed: true, path: agy, version: "1.5.10" });
    expect(asked).toEqual([[agy, ["--version"]]]);
    expect(await detectConnectAgent("hermes", { PATH: bin })).toEqual({ id: "hermes", installed: false, path: null, version: null });
    // Really run: the script answers.
    expect((await detectConnectAgent("antigravity", { PATH: bin })).version).toBe("1.5.10");
  });
});

describe("settings-file edit (no remove command of its own)", () => {
  const OPENCODE = `{
  // my own note
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "mine": { "type": "local", "command": ["mine"] },
    "agenc_market": {
      "type": "local",
      "command": ["/opt/AgenC/agenc", "/x/bridge.mjs", "--agent", "opencode"],
      "environment": { "ELECTRON_RUN_AS_NODE": "1" }
    },
    /* after */
    "other": { "type": "remote", "url": "https://x" },
  }
}
`;

  it("reads JSON with comments and trailing commas", () => {
    expect(parseJsonc(OPENCODE)).toMatchObject({ mcp: { mine: { type: "local" }, other: { url: "https://x" } } });
  });

  it("removes only Desktop's entry and keeps every other byte, comments included", () => {
    const after = removeJsoncMember(OPENCODE, ["mcp", "agenc_market"])!;
    expect(after).toContain("// my own note");
    expect(after).toContain("/* after */");
    expect(after).not.toContain("agenc_market");
    expect(parseJsonc(after)).toEqual({ $schema: "https://opencode.ai/config.json", mcp: {
      mine: { type: "local", command: ["mine"] }, other: { type: "remote", url: "https://x" } } });
    expect(removeJsoncMember(OPENCODE, ["mcp", "servers", "agenc_market"])).toBeNull();
    expect(removeJsoncMember(OPENCODE, ["nothing"])).toBeNull();
  });

  it("removes the last member, the only member, and one with a key that looks like the name inside a string", () => {
    const last = `{"mcp": {"a": 1, "agenc_market": {"x": "}"}}}`;
    expect(JSON.parse(removeJsoncMember(last, ["mcp", "agenc_market"])!)).toEqual({ mcp: { a: 1 } });
    const only = `{"mcp": {"agenc_market": {"command": ["a,b"]}}, "z": "\\"agenc_market\\""}`;
    expect(JSON.parse(removeJsoncMember(only, ["mcp", "agenc_market"])!)).toEqual({ mcp: {}, z: "\"agenc_market\"" });
    const nested = `{"mcp": {"servers": {"agenc_market": {}, "b": 2}}}`;
    expect(JSON.parse(removeJsoncMember(nested, ["mcp", "servers", "agenc_market"])!)).toEqual({ mcp: { servers: { b: 2 } } });
  });

  it("keeps a copy, and puts the file back on undo while nobody changed it", () => {
    const dir = temp("agenc-registry-file-");
    const file = join(dir, "opencode.jsonc");
    writeFileSync(file, OPENCODE);
    const change = removeEntryFromJsonFile(file, ["mcp", "agenc_market"])!;
    expect(change.backup).toBe(`${file}.agenc-backup`);
    expect(readFileSync(change.backup!, "utf8")).toBe(OPENCODE);
    expect(statSync(change.backup!).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain("agenc_market");
    expect(removeEntryFromJsonFile(file, ["mcp", "agenc_market"])).toBeNull();
    expect(undoFileChange(change)).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe(OPENCODE);
  });

  it("does not undo over the person's own later change, nor follow a link", () => {
    const dir = temp("agenc-registry-file-");
    const file = join(dir, "opencode.json");
    writeFileSync(file, OPENCODE);
    const change = removeEntryFromJsonFile(file, ["mcp", "agenc_market"])!;
    writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
    expect(undoFileChange(change)).toEqual({ ok: false, message: "The settings file changed since, so it was left as it is." });
    const link = join(dir, "link.json");
    symlinkSync(file, link);
    expect(() => removeEntryFromJsonFile(link, ["mcp", "agenc_market"])).toThrow(/link/);
  });

  it("adds an entry to a plain JSON file with a copy, refuses one with comments, and undoes a file it made", () => {
    const dir = temp("agenc-registry-file-");
    const file = join(dir, "config", "mcp_config.json");
    const made = addEntryToJsonFile(file, ["mcpServers", "agenc_market"], { command: "/x" });
    expect(made.created).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpServers: { agenc_market: { command: "/x" } } });
    expect(undoFileChange(made)).toEqual({ ok: true });
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(file, `{"mcpServers": {"mine": {"command": "m"}}, "theme": "dark"}`);
    const changed = addEntryToJsonFile(file, ["mcpServers", "agenc_market"], { command: "/x" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpServers: { mine: { command: "m" }, agenc_market: { command: "/x" } }, theme: "dark" });
    expect(changed.backup).not.toBeNull();
    writeFileSync(file, `{ // mine\n "mcpServers": {} }`);
    expect(() => addEntryToJsonFile(file, ["mcpServers", "agenc_market"], {})).toThrow(/comments/);
  });
});

describe("connection store with the new agents", () => {
  async function store(options: { userData?: string; env?: NodeJS.ProcessEnv; version?: string; output?: string } = {}) {
    const userData = options.userData ?? temp("agenc-registry-store-");
    const commands: Array<{ file: string; args: readonly string[]; input?: string }> = [];
    const run: RunCommand = async command => { commands.push(command); return { ok: true, output: options.output ?? "" }; };
    const connections = new MarketConnections({
      userDataPath: userData,
      detect: async id => ({ id, installed: true, path: `/bin/${id}`, version: options.version ?? "9.9.9" }),
      bridge: () => NODE_BRIDGE, baseEnv: () => options.env ?? {},
      marketOnlyBinding: () => { throw new Error("unused"); },
      agentConnection: () => async () => { throw new Error("no wallet in this test"); },
      run,
    });
    return { connections, commands, userData };
  }

  it("lists every agent with its version and whether it can use Market", async () => {
    const { connections } = await store({ version: "0.73.1" });
    const state = await connections.state();
    // Gemini CLI is retired: listed only while connected (marketConnect.test.ts).
    expect(state.agents.map(agent => agent.id)).toEqual(CONNECT_AGENT_IDS.filter(id => !isRetiredAgent(id)));
    expect(state.agents.find(agent => agent.id === "pi")).toMatchObject({ installed: true, version: "0.73.1",
      cannotConnect: "Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later.", undoSentence: null });
    expect(state.agents.find(agent => agent.id === "grok")).toMatchObject({ cannotConnect: null, connected: false });
  });

  it("does not run anything for an agent that cannot use Market", async () => {
    const { connections, commands } = await store({ version: "0.73.1" });
    expect(await connections.connect("pi")).toEqual({ ok: false, message: "Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later." });
    expect(commands).toEqual([]);
  });

  it("a Hermes add that saved nothing leaves it unconnected", async () => {
    const { connections } = await store({ output: "  Enable all 4 tools? [Y/n/select]:\n  Cancelled.\n" });
    expect(await connections.connect("hermes")).toEqual({ ok: false, message: "Hermes Agent said: Cancelled." });
    expect(connections.isConnected("hermes")).toBe(false);
    const saved = await store({ output: "  ✓ Saved 'agenc_market' to ~/.hermes/config.yaml (4/4 tools enabled)\n" });
    expect((await saved.connections.connect("hermes")).ok).toBe(true);
    expect(saved.commands[0]!.input).toBe("y\n");
  });

  it("OpenCode: Connect runs its add; Disconnect takes the entry out of its settings file with a copy; Put it back restores both", async () => {
    const home = temp("agenc-registry-home-");
    const config = join(home, ".config", "opencode");
    mkdirSync(config, { recursive: true });
    const file = join(config, "opencode.jsonc");
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
    const { connections, commands, userData } = await store({ env });
    expect((await connections.connect("opencode")).ok).toBe(true);
    expect(commands[0]!.args.slice(0, 3)).toEqual(["mcp", "add", "agenc_market"]);
    // What opencode mcp add 1.19.6 writes, next to the person's own entry.
    const written = `{\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": {\n    "mine": { "type": "local", "command": ["m"] },\n`
      + `    "agenc_market": {\n      "type": "local",\n      "command": ["/opt/AgenC/agenc"]\n    }\n  }\n}\n`;
    writeFileSync(file, written);
    const off = await connections.disconnect("opencode");
    expect(off.ok).toBe(true);
    expect(commands).toHaveLength(1); // no remove command was run
    expect(parseJsonc(readFileSync(file, "utf8"))).toEqual({ $schema: "https://opencode.ai/config.json", mcp: { mine: { type: "local", command: ["m"] } } });
    expect(readFileSync(`${file}.agenc-backup`, "utf8")).toBe(written);
    if (off.ok) expect(off.state.agents.find(agent => agent.id === "opencode")!.undoSentence)
      .toBe("Puts OpenCode's settings file back as it was and opens its access again.");
    // The undo survives a restart.
    const again = await store({ env, userData });
    expect((await again.connections.state()).agents.find(agent => agent.id === "opencode")!.undoSentence).not.toBeNull();
    const back = await again.connections.undo("opencode");
    expect(back.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(written);
    expect(again.connections.isConnected("opencode")).toBe(true);
    expect(await again.connections.undo("opencode")).toEqual({ ok: false, message: "There is nothing to put back." });
  });

  it("OpenCode: Disconnect with the entry already gone is fine, and v2's mcp.servers is found too", async () => {
    const home = temp("agenc-registry-home-");
    mkdirSync(join(home, ".config", "opencode"), { recursive: true });
    const file = join(home, ".config", "opencode", "opencode.json");
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
    const { connections } = await store({ env });
    await connections.connect("opencode");
    writeFileSync(file, `{"mcp": {"servers": {"agenc_market": {"type": "local"}, "b": {"type": "local"}}}}`);
    expect((await connections.disconnect("opencode")).ok).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcp: { servers: { b: { type: "local" } } } });
    await connections.connect("opencode");
    const second = await connections.disconnect("opencode");
    expect(second.ok).toBe(true);
    // A new Connect dropped the old undo, and this Disconnect found nothing to take out.
    if (second.ok) expect(second.state.agents.find(agent => agent.id === "opencode")!.undoSentence).toBeNull();
  });
});
