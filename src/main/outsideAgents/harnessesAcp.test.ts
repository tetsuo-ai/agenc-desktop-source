/** The ACP agents' launch entries: their ACP mode, the bridge in session/new, their own screen, their own folders. */
import { describe, expect, it } from "vitest";
import { acpMcpServers, buildHarnessLaunch, chatArgs, HARNESSES, isAcpHarness, isHarnessId, resumeArgs, type HarnessId } from "./harnesses.js";
import { deniedPaths } from "./confinement.js";
import { CONNECT_AGENTS } from "./connect/agentRegistry.js";

const ACP = ["grok", "antigravity", "gemini", "opencode", "hermes"] as const;

describe("ACP agents in the chat", () => {
  it("start each agent's own ACP mode, as its help and the registry say", () => {
    expect(ACP.map(id => [id, chatArgs(id)])).toEqual([
      ["grok", ["agent", "--no-leader", "stdio"]], ["antigravity", ["acp"]], ["gemini", ["--acp"]], ["opencode", ["acp"]], ["hermes", ["acp"]],
    ]);
    for (const id of ACP) {
      expect(isAcpHarness(id)).toBe(true);
      const registry = CONNECT_AGENTS[id];
      expect(registry.chat.route).toBe("acp");
      expect(registry.chat.how).toContain(`${HARNESSES[id].binary} ${chatArgs(id).join(" ")}`);
    }
    expect(isAcpHarness("claude-code") || isAcpHarness("codex")).toBe(false);
    // Pi is driven through its RPC mode, continuing a session by its id; no project resources loaded.
    expect(isHarnessId("pi") && !isAcpHarness("pi")).toBe(true);
    expect(chatArgs("pi")).toEqual(["--mode", "rpc", "--no-approve"]);
    expect(chatArgs("pi", { resume: "01a1ea2c-0000-7000-8000-000000000000" })).toEqual(["--mode", "rpc", "--no-approve", "--session", "01a1ea2c-0000-7000-8000-000000000000"]);
    expect(resumeArgs("pi", { agentSessionId: "01a1ea2c-0000" })).toEqual(["--session", "01a1ea2c-0000"]);
    expect(() => chatArgs("pi", { resume: "--x" })).toThrow();
    expect(isHarnessId("cursor")).toBe(false);
  });

  it("start Antigravity CLI on Bypass with the option its ACP mode documents, Grok Build always plainly, and nothing else ever", () => {
    // agy acp --help (1.4.12): --dangerously-skip-permissions; agy's --mode is no `acp` option.
    expect(chatArgs("antigravity", { permissionMode: "bypassPermissions" })).toEqual(["acp", "--dangerously-skip-permissions"]);
    for (const permissionMode of ["default", "acceptEdits", "plan"] as const) expect(chatArgs("antigravity", { permissionMode })).toEqual(["acp"]);
    // Grok Build takes the choice as its documented session option `_meta.yoloMode`, which can also make it ask; its
    // launch option could only stop it asking, so every choice starts it plainly.
    for (const permissionMode of ["default", "acceptEdits", "plan", "bypassPermissions"] as const) {
      expect(chatArgs("grok", { permissionMode })).toEqual(["agent", "--no-leader", "stdio"]);
    }
    expect(Object.values(HARNESSES).filter(spec => spec.acpYoloMode === true).map(spec => spec.id)).toEqual(["grok"]);
    expect(Object.values(HARNESSES).filter(spec => spec.acpBypassArgs !== undefined).map(spec => spec.id)).toEqual(["antigravity"]);
    // The others document no such option for their ACP mode: Bypass adds nothing, never a guessed flag.
    expect(["opencode", "hermes"].map(id => chatArgs(id as HarnessId, { permissionMode: "bypassPermissions" }))).toEqual([["acp"], ["acp"]]);
    expect(chatArgs("gemini", { permissionMode: "bypassPermissions", version: "0.68.0" })).toEqual(["--acp"]);
    expect(chatArgs("pi", { permissionMode: "bypassPermissions" })).toEqual(["--mode", "rpc", "--no-approve"]);
  });

  it("start Gemini CLI with --acp from 0.33.0, and with --experimental-acp before it and in the previews that lacked --acp", () => {
    const args = (version: string | null) => chatArgs("gemini", { version });
    expect(args("0.29.3")).toEqual(["--experimental-acp"]);
    expect(args("0.32.1")).toEqual(["--experimental-acp"]);
    expect(args("0.33.0-preview.2")).toEqual(["--experimental-acp"]);
    expect(args("0.34.0-nightly.20260305.348103298")).toEqual(["--experimental-acp"]);
    expect(args("0.33.0")).toEqual(["--acp"]);
    expect(args("0.33.1")).toEqual(["--acp"]);
    expect(args("0.35.0-nightly.20260320.0")).toEqual(["--acp"]);
    expect(args("0.68.0")).toEqual(["--acp"]);
    expect(args("1.0.0")).toEqual(["--acp"]);
    // A version it did not say: the current name.
    expect(args(null)).toEqual(["--acp"]);
    expect(args("unknown")).toEqual(["--acp"]);
  });

  it("put nothing on the command line: the bridge goes in session/new with its bearer, never in argv or a file", () => {
    for (const id of ACP) {
      expect(buildHarnessLaunch(id, { cliPath: "/bin/x", bridge: { command: "/app", args: ["/b.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } },
        configDir: "/c", instructions: "i" })).toEqual({ file: "/bin/x", args: [], files: [] });
    }
    expect(acpMcpServers({ command: "/app", args: ["/b.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } }, "/s.sock", "tok")).toEqual([{
      name: "agenc_market", command: "/app", args: ["/b.mjs"],
      env: [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }, { name: "AGENC_MARKET_BRIDGE_SOCKET", value: "/s.sock" }, { name: "AGENC_MARKET_BRIDGE_TOKEN", value: "tok" }],
    }]);
  });

  it("open a saved conversation in the agent's own screen with its own resume option; odd ids refused", () => {
    expect(ACP.map(id => resumeArgs(id, { agentSessionId: "ses_e1608add4ffeZvb8" }))).toEqual([
      ["--resume", "ses_e1608add4ffeZvb8"], ["--conversation", "ses_e1608add4ffeZvb8"], ["--resume", "ses_e1608add4ffeZvb8"],
      ["--session", "ses_e1608add4ffeZvb8"], ["--resume", "ses_e1608add4ffeZvb8"],
    ]);
    expect(() => resumeArgs("grok", { agentSessionId: "--yolo" })).toThrow();
    expect(() => resumeArgs("opencode", { agentSessionId: "a b" })).toThrow();
  });

  it("keep each agent out of the others' folders, and its own open to it", () => {
    const plan = (harness: HarnessId) => ({ harness, home: "/h", cwd: "/h/p", userDataPath: "/h/.config/AgenC", controlSocketDir: "/tmp/c",
      walletSocketDir: "/tmp/w", configDir: "/tmp/cfg", uid: 1000 });
    const claude = deniedPaths(plan("claude-code"));
    expect(claude).toEqual(expect.arrayContaining(["/h/.grok", "/h/.gemini", "/h/.hermes", "/h/.config/opencode", "/h/.codex"]));
    const gemini = deniedPaths(plan("gemini"));
    expect(gemini).not.toContain("/h/.gemini");
    expect(gemini).toEqual(expect.arrayContaining(["/h/.claude", "/h/.grok"]));
    // Antigravity and Gemini CLI share ~/.gemini (Antigravity keeps its MCP file there): neither is denied it.
    expect(deniedPaths(plan("antigravity"))).not.toContain("/h/.gemini");
    expect(deniedPaths(plan("opencode"))).not.toContain("/h/.local/share/opencode");
  });
});
