/**
 * Each outside agent's own modes, as the composer's "+" lists them (timeline
 * switch on), and a picked mode reaching that agent through its own
 * mechanism:
 *
 *   Claude Code: plan mode is its `--permission-mode plan` (claude --help,
 *     2.1.326), picked as the chat's permission mode.
 *   Codex: the presets `collaborationMode/list` answered on codex-cli 0.167.1
 *     ("Plan", "Default"), sent as `collaborationMode` on `turn/start`. The
 *     list needs the app server's experimental API (without it the app server
 *     answers "collaborationMode/list requires experimentalApi capability").
 *   ACP: the session modes the agent advertised, here OpenCode's own
 *     session/new answer (fixtures/acp-opencode-handshake.jsonl: a config
 *     option of the mode category, build and plan), set with
 *     session/set_config_option; and the `modes` form, set with session/set_mode.
 *   Pi: none (its RPC commands, docs/rpc-commands.md 1.5.2, have no mode).
 *
 * Then the rows the "+" draws from those answers, per harness.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { ClaudeEngine, CLAUDE_PLAN_MODE } from "./claudeEngine.js";
import { CodexEngine, codexPresets } from "./codexEngine.js";
import { PiEngine } from "./piEngine.js";
import { OutsideChatHost } from "./chatHost.js";
import { chatArgs, HARNESSES } from "../harnesses.js";
import type { OutsideAgentEngine } from "./engine.js";
import { FakeProcess } from "./fakeProcess.js";
import { acpAgent, acpModesEngine, antigravitySession, codexModesEngine, codexServer, grokSession, opencodeSession, recordedModes } from "./modeReplay.js";
import { AcpEngine } from "./acpEngine.js";
import { NO_OUTSIDE_MODES, outsidePermissionChoices, type OutsideAgentId, type OutsideChatModes } from "../../../shared/outsideAgents.js";
import { agentAddEmpty, agentAddRows, agentModeAfterPick } from "../../../renderer/src/components/agentAddMenu.js";
import { COMPOSER_ADD_MODES } from "../../../renderer/src/components/composerModes.js";

type Json = Record<string, unknown>;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async () => { for (let i = 0; i < 6; i += 1) await flush(); };
const written = (process: FakeProcess) => process.written as Json[];
const codexEngine = codexModesEngine;
const acpEngine = acpModesEngine;
const turnStarts = (process: FakeProcess) => written(process).filter(message => message.method === "turn/start").map(message => message.params as Json);
/** Ends Codex's turn, as its app server does, so the engine takes the next message. */
const endCodexTurn = (process: FakeProcess, id: string) => process.emit({ method: "turn/completed", params: { threadId: "thread-1", turn: { id, status: "completed" } } });

describe("Claude Code: plan mode is its plan permission mode", () => {
  it("offers its plan mode, on when the chat's permission mode is plan", async () => {
    const engine = new ClaudeEngine({ spawn: async () => new FakeProcess() });
    engine.setPermissionMode("acceptEdits");
    expect(await engine.modes()).toEqual({ modes: [{ id: "plan", label: "Plan mode" }], current: null, toggles: true, asPermission: true });
    engine.setPermissionMode("plan");
    expect((await engine.modes()).current).toBe("plan");
    // The flag the CLI documents for it.
    expect(chatArgs("claude-code", { permissionMode: CLAUDE_PLAN_MODE.id })).toEqual(expect.arrayContaining(["--permission-mode", "plan"]));
  });

  it("a pick becomes the chat's permission mode (the chip shows it), reaches the next process, and switching it off goes back", async () => {
    const spawns: Json[] = [];
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: () => {},
      engine: () => new ClaudeEngine({ spawn: async (options) => { spawns.push({ ...options }); return new FakeProcess(); } }) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "acceptEdits" });
    expect(await host.modes(sessionId)).toMatchObject({ modes: [{ id: "plan", label: "Plan mode" }], current: null, asPermission: true });
    expect(await host.setMode(sessionId, "plan")).toEqual({ ok: true });
    expect(host.sessions().find(session => session.sessionId === sessionId)?.permissionMode).toBe("plan");
    expect((await host.modes(sessionId)).current).toBe("plan");
    await host.prompt({ sessionId, content: "Look around first", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    expect(spawns.at(-1)).toMatchObject({ permissionMode: "plan" });
    // Not a mode it offers, and never "bypass" through this door.
    expect(await host.setMode(sessionId, "bypassPermissions")).toMatchObject({ ok: false });
    await host.dispose();
  });

  it("bypass from the permission chip runs Claude Code in bypassPermissions only inside the app's wall", async () => {
    for (const [externallySandboxed, launched] of [[true, "bypassPermissions"], [false, "acceptEdits"]] as const) {
      const spawns: Json[] = [];
      const host = new OutsideChatHost({ timeline: true, storePath: null, push: () => {},
        engine: () => new ClaudeEngine({ externallySandboxed, spawn: async (options) => { spawns.push({ ...options }); return new FakeProcess(); } }) });
      const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "acceptEdits" });
      expect(host.setPermissionMode({ sessionId, mode: "bypassPermissions" })).toMatchObject({ applied: true });
      expect(host.sessions().find(session => session.sessionId === sessionId)?.permissionMode).toBe("bypassPermissions");
      await host.prompt({ sessionId, content: "Go", operationId: "op-b", clientMessageId: "cm-b" });
      await settle();
      expect(spawns.at(-1)).toMatchObject({ permissionMode: launched });
      await host.dispose();
    }
  });

  it("an approved plan ends plan mode: the chat goes back to its mode and Claude Code goes on in it, not in its own default", async () => {
    for (const [before, inProcess, restarts] of [["bypassPermissions", "acceptEdits", true], ["acceptEdits", "acceptEdits", false], ["default", "default", false]] as const) {
      const spawns: Json[] = [];
      const processes: FakeProcess[] = [];
      const asks: string[] = [];
      let engine!: ClaudeEngine;
      const host = new OutsideChatHost({ timeline: true, storePath: null, push: event => { if (event.kind === "permission-request") asks.push(event.permission.pendingId); },
        engine: () => (engine = new ClaudeEngine({ externallySandboxed: true,
          spawn: async (options) => { spawns.push({ ...options }); const process = new FakeProcess(); processes.push(process); return process; } })) });
      const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: before });
      // Plan from the permission chip: the chat remembers what it was on.
      expect(host.setPermissionMode({ sessionId, mode: "plan" })).toMatchObject({ applied: true });
      await host.prompt({ sessionId, content: "Plan it", operationId: "op-1", clientMessageId: "cm-1" });
      await settle();
      expect(spawns.at(-1)).toMatchObject({ permissionMode: "plan" });
      const result = engine.askPermission({ tool_name: "ExitPlanMode", input: { plan: "1. Change it" }, tool_use_id: "toolu_plan" });
      await settle();
      expect(host.respondPermission(asks.at(-1)!, { behavior: "allow", scope: "once", exitPlan: { action: "approve" } })).toBe(true);
      // Claude Code is told the mode it goes on in, in the same answer (bypass only in a process started in bypass).
      expect(await result).toEqual({ behavior: "allow", updatedInput: { plan: "1. Change it" },
        updatedPermissions: [{ type: "setMode", mode: inProcess, destination: "session" }] });
      expect(host.sessions().find(session => session.sessionId === sessionId)?.permissionMode).toBe(before);
      processes.at(-1)!.emit({ type: "result", subtype: "success", is_error: false, result: "Done." });
      await settle();
      await host.prompt({ sessionId, content: "Next", operationId: "op-2", clientMessageId: "cm-2" });
      await settle();
      expect(spawns.length).toBe(restarts ? 2 : 1);
      if (restarts) expect(spawns.at(-1)).toMatchObject({ permissionMode: "bypassPermissions" });
      await host.dispose();
    }
  });

  it("a plan sent back for more planning keeps plan mode", async () => {
    const asks: string[] = [];
    let engine!: ClaudeEngine;
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: event => { if (event.kind === "permission-request") asks.push(event.permission.pendingId); },
      engine: () => (engine = new ClaudeEngine({ spawn: async () => new FakeProcess() })) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "acceptEdits" });
    await host.setMode(sessionId, "plan");
    await host.prompt({ sessionId, content: "Plan it", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    const result = engine.askPermission({ tool_name: "ExitPlanMode", input: { plan: "1. Change it" } });
    await settle();
    host.respondPermission(asks.at(-1)!, { behavior: "allow", scope: "once", exitPlan: { action: "revise", feedback: "Smaller" } });
    expect(await result).toEqual({ behavior: "deny", message: "Smaller" });
    expect(host.sessions().find(session => session.sessionId === sessionId)?.permissionMode).toBe("plan");
    await host.dispose();
  });

  it("switching plan mode off returns to the permission mode the chat had", async () => {
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: () => {},
      engine: () => new ClaudeEngine({ spawn: async () => new FakeProcess() }) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "acceptEdits" });
    await host.setMode(sessionId, "plan");
    expect(await host.setMode(sessionId, null)).toEqual({ ok: true });
    expect(host.sessions().find(session => session.sessionId === sessionId)?.permissionMode).toBe("acceptEdits");
    expect((await host.modes(sessionId)).current).toBeNull();
    await host.dispose();
  });
});

describe("Codex: its collaboration presets", () => {
  it("asks the app server for its experimental API with the switch on, and lists its presets beside its usual mode", async () => {
    const process = codexServer();
    const engine = codexEngine(process);
    expect(await engine.modes()).toEqual({ modes: [{ id: "plan", label: "Plan" }], current: null, toggles: true });
    expect(written(process)[0]).toMatchObject({ method: "initialize", params: { capabilities: { experimentalApi: true } } });
    expect(written(process).map(message => message.method)).toContain("collaborationMode/list");
  });

  it("with the switch off: the stable API as before, no modes, and a mode never rides on a turn", async () => {
    const process = codexServer();
    const engine = codexEngine(process, false);
    expect(await engine.modes()).toEqual(NO_OUTSIDE_MODES);
    engine.setMode("plan");
    await engine.send("hello");
    expect(written(process)[0]).toMatchObject({ method: "initialize", params: { capabilities: null } });
    expect(turnStarts(process)[0]).not.toHaveProperty("collaborationMode");
    expect(written(process).some(message => message.method === "collaborationMode/list")).toBe(false);
  });

  it("sends nothing until a preset is picked, then the picked one on every turn, and Default once it is switched off", async () => {
    const process = codexServer();
    const engine = codexEngine(process);
    await engine.send("first");
    expect(turnStarts(process)[0]).not.toHaveProperty("collaborationMode");
    endCodexTurn(process, "turn-1");
    engine.setMode("plan");
    await engine.send("plan it");
    expect(turnStarts(process)[1]).toMatchObject({ collaborationMode: { mode: "plan",
      settings: { model: "gpt-6-astra", reasoning_effort: "high", developer_instructions: null } } });
    endCodexTurn(process, "turn-2");
    expect((await engine.modes()).current).toBe("plan");
    // The person's own model and effort go with the preset.
    engine.setChoice({ model: "gpt-6-astra", effort: "low" });
    await engine.send("again");
    expect(turnStarts(process)[2]).toMatchObject({ effort: "low", collaborationMode: { mode: "plan", settings: { model: "gpt-6-astra", reasoning_effort: "low" } } });
    endCodexTurn(process, "turn-3");
    engine.setMode(null);
    await engine.send("now build it");
    expect(turnStarts(process)[3]).toMatchObject({ collaborationMode: { mode: "default" } });
    expect((await engine.modes()).current).toBeNull();
  });

  it("an app server that does not offer presets: no modes, and a kept pick is not sent", async () => {
    const process = codexServer({ presets: "refuse" });
    const engine = codexEngine(process);
    expect(await engine.modes()).toEqual({ modes: [], current: null, toggles: true });
    engine.setMode("plan");
    await engine.send("hello");
    expect(turnStarts(process)[0]).not.toHaveProperty("collaborationMode");
  });

  it("names the mode Codex reports for a resumed thread", async () => {
    const process = codexServer({ resume: { collaborationMode: { mode: "plan", settings: { model: "gpt-6-astra", reasoning_effort: null, developer_instructions: null } } } });
    const engine = codexEngine(process, true, "thread-1");
    await engine.send("where were we");
    expect((await engine.modes()).current).toBe("plan");
  });

  it("reads presets plainly: one per mode, names without long dashes", () => {
    expect(codexPresets({ data: [{ name: "Plan \u2014 read first", mode: "plan", reasoning_effort: "medium" }, { name: "Again", mode: "plan" }, { mode: "bad mode" }] }))
      .toEqual([{ name: "Plan, read first", mode: "plan", model: null, effort: "medium" }]);
  });
});

describe("ACP: the session modes the agent advertised", () => {
  it("OpenCode: its config option of the mode category (build, plan), set with session/set_config_option before the prompt", async () => {
    const process = acpAgent(opencodeSession.session);
    const engine = acpEngine("opencode", process);
    expect(await engine.modes()).toEqual({ modes: [{ id: "build", label: "build" }, { id: "plan", label: "plan" }], current: "build", toggles: false });
    engine.setMode("plan");
    await engine.send("look first");
    await settle();
    const methods = written(process).map(message => message.method);
    expect(methods.indexOf("session/set_config_option")).toBeLessThan(methods.indexOf("session/prompt"));
    expect(written(process).find(message => message.method === "session/set_config_option")?.params)
      .toEqual({ sessionId: opencodeSession.session.sessionId, configId: "mode", value: "plan" });
    expect((await engine.modes()).current).toBe("plan");
    // Already in plan: the next prompt sets nothing again.
    await engine.send("go on");
    await settle();
    expect(written(process).filter(message => message.method === "session/set_config_option")).toHaveLength(1);
  });

  it("an agent's `modes` state: session/set_mode once, then the agent's own current_mode_update is the mode it is in", async () => {
    const process = acpAgent({ sessionId: "s-1", modes: { currentModeId: "default",
      availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }, { id: "yolo", name: "Auto \u2013 no asks" }] } },
      { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } });
    const engine = acpEngine("gemini", process);
    expect(await engine.modes()).toEqual({ modes: [{ id: "default", label: "Default" }, { id: "plan", label: "Plan" }, { id: "yolo", label: "Auto, no asks" }],
      current: "default", toggles: false });
    engine.setMode("plan");
    expect((await engine.modes()).current).toBe("plan");
    await engine.send("plan it");
    await settle();
    expect(written(process).find(message => message.method === "session/set_mode")?.params).toEqual({ sessionId: "s-1", modeId: "plan" });
    // The agent leaves plan by itself: that is where it is, and the next prompt does not put it back.
    process.emit({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s-1", update: { sessionUpdate: "current_mode_update", currentModeId: "yolo" } } });
    expect((await engine.modes()).current).toBe("yolo");
    await engine.send("go on");
    await settle();
    expect(written(process).filter(message => message.method === "session/set_mode")).toHaveLength(1);
  });

  it("never sends a mode the agent did not advertise", async () => {
    const process = acpAgent({ sessionId: "s-2" }, { protocolVersion: 1, agentCapabilities: {} });
    const engine = acpEngine("grok", process);
    expect(await engine.modes()).toEqual({ modes: [], current: null, toggles: false });
    engine.setMode("plan");
    await engine.send("hello");
    await settle();
    expect(written(process).some(message => message.method === "session/set_mode" || message.method === "session/set_config_option")).toBe(false);
  });
});

describe("Grok Build and Antigravity CLI: Ask, and Bypass through what each documents", () => {
  /** An ACP agent on its recorded answers, whose input closing ends it as a real one's does. */
  const agentOn = (recorded: { initialize: Json; session: Json }, processes: FakeProcess[] = []) => {
    const process = acpAgent(recorded.session, recorded.initialize);
    process.closeInput = () => { process.inputClosed = true; queueMicrotask(() => process.exit(0)); };
    processes.push(process);
    return process;
  };
  // As the app wires it: Grok Build takes the choice as its session option (harnesses.ts `acpYoloMode`).
  const hostFor = (harness: "grok" | "antigravity", spawns: Json[], timeline = true, processes: FakeProcess[] = []) => new OutsideChatHost({ timeline,
    storePath: null, push: () => {},
    engine: () => new AcpEngine({ harness, label: harness, cwd: "/work/project", clientVersion: "0.0.0", timeline,
      ...(HARNESSES[harness].acpYoloMode === true ? { yoloMeta: true } : {}),
      spawn: async (options) => { spawns.push({ ...options });
        return { process: agentOn(harness === "antigravity" ? antigravitySession : grokSession, processes), mcpServers: [] }; } }) });

  it("offers Ask and Bypass, refuses what the agent has no setting for, and applies the pick before the next message", async () => {
    for (const [harness, label] of [["grok", "Grok Build"], ["antigravity", "Antigravity CLI"]] as const) {
      const spawns: Json[] = [];
      const processes: FakeProcess[] = [];
      const host = hostFor(harness, spawns, true, processes);
      const { sessionId } = host.create({ harness, cwd: "/work/project" });
      const mode = () => host.sessions().find(session => session.sessionId === sessionId)?.permissionMode;
      expect(mode()).toBe("default");
      // No mode of its own (its recorded session answer): Desktop's choice is the only one.
      expect(await host.modes(sessionId)).toEqual({ modes: [], current: null, toggles: false });
      for (const refused of ["acceptEdits", "plan"] as const) {
        expect(host.setPermissionMode({ sessionId, mode: refused })).toEqual({ applied: false, summary: `${label} has no such setting.` });
      }
      expect(host.setPermissionMode({ sessionId, mode: "bypassPermissions" })).toMatchObject({ applied: true });
      expect(mode()).toBe("bypassPermissions");
      await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
      await settle();
      if (harness === "grok") {
        // Opened on Ask with yoloMode false, then the same session again with yoloMode true before the message.
        expect(spawns).toEqual([{ permissionMode: "default" }]);
        const opens = written(processes[0]!).filter(message => message.method === "session/new" || message.method === "session/resume");
        expect(opens.map(message => [message.method, (message.params as Json)._meta])).toEqual([
          ["session/new", { yoloMode: false }], ["session/resume", { yoloMode: true }]]);
      } else {
        // Started for the modes on Ask, then again with the pick before the message.
        expect(spawns).toEqual([{ permissionMode: "default" }, { permissionMode: "bypassPermissions" }]);
      }
      await host.dispose();
    }
  });

  it("starts a new chat on Ask when the chosen mode is one the agent has no setting for", async () => {
    const host = hostFor("grok", []);
    const started = (permissionMode: string) => host.create({ harness: "grok", cwd: "/work/project", permissionMode }).permissionMode;
    expect([started("acceptEdits"), started("plan"), started("default"), started("bypassPermissions")])
      .toEqual(["default", "default", "default", "bypassPermissions"]);
    await host.dispose();
  });

  it("OpenCode and Pi: Ask, Edits and Full access, kept with the chat; no Plan", async () => {
    const own = new OutsideChatHost({ timeline: true, storePath: null, push: () => {}, engine: () => new PiEngine({ spawn: async () => new FakeProcess() }) });
    for (const harness of ["opencode", "pi"] as const) {
      expect(outsidePermissionChoices(harness)).toEqual(["default", "acceptEdits", "bypassPermissions"]);
      const { sessionId, permissionMode } = own.create({ harness, cwd: "/work/project", permissionMode: "bypassPermissions" });
      expect(permissionMode).toBe("bypassPermissions");
      expect(own.setPermissionMode({ sessionId, mode: "acceptEdits" })).toEqual({ applied: true, summary: "Permissions updated." });
      expect(own.setPermissionMode({ sessionId, mode: "plan" })).toMatchObject({ applied: false });
      expect(own.sessions().find(row => row.sessionId === sessionId)?.permissionMode).toBe("acceptEdits");
      // Plan is not one of theirs: a new chat asked for it starts on Ask.
      expect(own.create({ harness, cwd: "/work/project", permissionMode: "plan" }).permissionMode).toBe("default");
    }
    await own.dispose();
  });

  it("offers nothing where Desktop can change nothing (Hermes Agent), and nothing with the switch off", async () => {
    const own = new OutsideChatHost({ timeline: true, storePath: null, push: () => {}, engine: () => new PiEngine({ spawn: async () => new FakeProcess() }) });
    for (const harness of ["hermes"] as const) {
      const { sessionId, permissionMode } = own.create({ harness, cwd: "/work/project", permissionMode: "bypassPermissions" });
      expect(permissionMode).toBeUndefined();
      expect(own.setPermissionMode({ sessionId, mode: "bypassPermissions" })).toEqual({ applied: false, summary: "This chat uses your own agent's settings." });
    }
    await own.dispose();
    const spawns: Json[] = [];
    const off = hostFor("grok", spawns, false);
    const { sessionId, permissionMode } = off.create({ harness: "grok", cwd: "/work/project", permissionMode: "bypassPermissions" });
    expect(permissionMode).toBeUndefined();
    expect(off.setPermissionMode({ sessionId, mode: "bypassPermissions" })).toMatchObject({ applied: false });
    await off.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    expect(spawns).toEqual([{}]);
    await off.dispose();
  });
});

describe("the host keeps a picked mode with the chat", () => {
  class ModeEngine extends CodexEngine {
    readonly picks: Array<string | null> = [];
    override setMode(id: string | null): void { this.picks.push(id); super.setMode(id); }
  }

  it("validates a pick against what the agent offers, keeps it across a restart and hands it to the next engine", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "outside-modes-"));
    try {
      const engines: ModeEngine[] = [];
      const make = () => new OutsideChatHost({ timeline: true, storePath: join(dir, "chats.json"), push: () => {},
        engine: () => { const engine = new ModeEngine({ spawn: async () => codexServer(), cwd: "/work/project", externallySandboxed: true,
          clientVersion: "0.0.0", timeline: true }); engines.push(engine); return engine; } });
      const host = make();
      const { sessionId } = host.create({ harness: "codex", cwd: "/work/project" });
      expect(await host.setMode(sessionId, "ultra")).toMatchObject({ ok: false });
      expect(await host.setMode(sessionId, "plan")).toEqual({ ok: true });
      expect(engines[0]!.picks).toEqual(["plan"]);
      await host.dispose();
      const again = make();
      expect((await again.modes(sessionId)).current).toBe("plan");
      expect(engines[1]!.picks).toEqual(["plan"]);
      await again.dispose();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to switch an ACP agent's mode off: one of its modes is always on", async () => {
    const host = new OutsideChatHost({ timeline: true, storePath: null, push: () => {},
      engine: () => acpEngine("opencode", acpAgent(opencodeSession.session)) });
    const { sessionId } = host.create({ harness: "opencode", cwd: "/work/project" });
    expect(await host.setMode(sessionId, null)).toMatchObject({ ok: false });
    expect(await host.setMode(sessionId, "plan")).toEqual({ ok: true });
    expect((await host.modes(sessionId)).current).toBe("plan");
    await host.dispose();
  });

  it("offers nothing with the switch off, and nothing for an agent without modes (Pi)", async () => {
    const off = new OutsideChatHost({ timeline: false, storePath: null, push: () => {},
      engine: () => new ClaudeEngine({ spawn: async () => new FakeProcess() }) });
    expect(await off.modes(off.create({ harness: "claude-code", cwd: "/work/project" }).sessionId)).toEqual(NO_OUTSIDE_MODES);
    const pi = new OutsideChatHost({ timeline: true, storePath: null, push: () => {},
      engine: (): OutsideAgentEngine => new PiEngine({ spawn: async () => new FakeProcess() }) });
    const { sessionId } = pi.create({ harness: "pi", cwd: "/work/project" });
    expect(await pi.modes(sessionId)).toEqual(NO_OUTSIDE_MODES);
    expect(await pi.setMode(sessionId, "plan")).toMatchObject({ ok: false });
    await off.dispose();
    await pi.dispose();
  });
});

describe("the + rows each agent gets", () => {
  const labels = (files: boolean | null, modes: OutsideChatModes | null) => agentAddRows({ files, modes })
    .map(row => `${row.group === "mode" ? "mode: " : ""}${row.label}${row.checked ? " (on)" : ""}${row.waiting !== undefined ? " (waiting)" : ""}`);

  it("Core keeps its own: files and folders, Goal, Swarm and Plan mode", () => {
    expect(COMPOSER_ADD_MODES.map(mode => mode.label)).toEqual(["Goal", "Swarm", "Plan mode"]);
  });

  it("Claude Code: files and pictures, and its plan mode", async () => {
    const engine = new ClaudeEngine({ spawn: async () => new FakeProcess() });
    engine.setPermissionMode("default");
    expect(labels(true, await engine.modes())).toEqual(["Files and pictures", "Plan mode"]);
    engine.setPermissionMode("plan");
    expect(labels(true, await engine.modes())).toEqual(["Files and pictures", "Plan mode (on)"]);
  });

  it("Codex: files and pictures while its model sees them, and its Plan preset", async () => {
    const engine = codexEngine(codexServer());
    expect(labels(true, await engine.modes())).toEqual(["Files and pictures", "Plan"]);
    expect(labels(false, await engine.modes())).toEqual(["Plan"]);
  });

  it("OpenCode (ACP): files and pictures, then its session modes as a set with one on", async () => {
    const engine = acpEngine("opencode", acpAgent(opencodeSession.session));
    expect(await engine.acceptsImages()).toBe(true);
    expect(labels(true, await engine.modes())).toEqual(["Files and pictures", "mode: build (on)", "mode: plan"]);
  });

  it("Pi: files and pictures only when its model takes them, never a mode; with neither, no +", () => {
    expect(labels(true, NO_OUTSIDE_MODES)).toEqual(["Files and pictures"]);
    expect(labels(false, NO_OUTSIDE_MODES)).toEqual([]);
    expect(agentAddEmpty({ files: false, modes: NO_OUTSIDE_MODES })).toBe(true);
    // Still asking: the + stays, the files row waits.
    expect(agentAddEmpty({ files: null, modes: null })).toBe(false);
    expect(labels(null, null)).toEqual(["Files and pictures (waiting)"]);
  });

  it("in one table, from each engine's own answer (what the renderer test draws)", async () => {
    const modes = await recordedModes();
    // Where Desktop has no permission choice, a set of the agent's own modes is the composer's control, not the "+"'s.
    expect(Object.fromEntries(Object.entries(modes).map(([harness, answer]) =>
      [harness, agentAddRows({ files: harness !== "pi", modes: answer, setInComposer: outsidePermissionChoices(harness as OutsideAgentId) === null })
        .map(row => row.label)])))
      .toEqual({ "claude-code": ["Files and pictures", "Plan mode"], codex: ["Files and pictures", "Plan"], opencode: ["Files and pictures", "Build", "Plan"], pi: [],
        grok: ["Files and pictures"], antigravity: ["Files and pictures"], hermes: ["Files and pictures"] });
    // Their sets, as the control lists them.
    expect(modes.hermes).toEqual({ modes: [{ id: "ask", label: "Default" }, { id: "workspace_session", label: "Accept Edits" }, { id: "session", label: "Don't Ask" }],
      current: "ask", toggles: false });
    expect(modes.opencode).toEqual({ modes: [{ id: "build", label: "Build" }, { id: "plan", label: "Plan" }], current: "build", toggles: false });
  });

  it("a set the composer draws is left out of the +, and the + of an agent with only that set and no files is not drawn", () => {
    const set: OutsideChatModes = { modes: [{ id: "build", label: "Build" }, { id: "plan", label: "Plan" }], current: "build", toggles: false };
    expect(agentAddRows({ files: true, modes: set, setInComposer: true }).map(row => row.label)).toEqual(["Files and pictures"]);
    expect(agentAddRows({ files: true, modes: set }).map(row => row.label)).toEqual(["Files and pictures", "Build", "Plan"]);
    expect(agentAddEmpty({ files: false, modes: set, setInComposer: true })).toBe(true);
    expect(agentAddEmpty({ files: false, modes: set })).toBe(false);
    // Switches stay in the + wherever the set goes.
    const toggles: OutsideChatModes = { modes: [{ id: "plan", label: "Plan" }], current: null, toggles: true };
    expect(agentAddRows({ files: false, modes: toggles, setInComposer: true }).map(row => row.label)).toEqual(["Plan"]);
  });

  it("a switch turns on and off; in a set, picking the one already on changes nothing", () => {
    const toggles: OutsideChatModes = { modes: [{ id: "plan", label: "Plan" }], current: null, toggles: true };
    expect(agentModeAfterPick(toggles, "plan")).toBe("plan");
    expect(agentModeAfterPick({ ...toggles, current: "plan" }, "plan")).toBeNull();
    const set: OutsideChatModes = { modes: [{ id: "build", label: "build" }, { id: "plan", label: "plan" }], current: "build", toggles: false };
    expect(agentModeAfterPick(set, "plan")).toBe("plan");
    expect(agentModeAfterPick(set, "build")).toBeUndefined();
  });
});
