import { describe, expect, it, vi } from "vitest";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } }));
import { outsideAgentsEnabled, registerOutsideAgentsIpc, OUTSIDE_AGENTS_CHANNEL, OUTSIDE_AGENT_LAUNCH_CHANNEL, OUTSIDE_CHAT_COMMANDS_CHANNEL, OUTSIDE_CHAT_CREATE_CHANNEL,
  OUTSIDE_CHAT_FIRST_MESSAGES_CHANNEL } from "./outsideAgentsIpc.js";
import type { OutsideAgentLauncher } from "./launcher.js";

import type { OutsideChatHost } from "./chat/chatHost.js";
import * as confinement from "./confinement.js";
import type { OutsideAgentsState } from "../../shared/outsideAgents.js";

const detect = async (id: import("../../shared/outsideAgents.js").OutsideAgentId) => ({ id, label: id === "codex" ? "Codex" : "Claude Code", installed: id === "claude-code",
  path: id === "claude-code" ? "/usr/bin/claude" : null, version: null });

describe("outside agents switch and IPC", () => {
  it("is off unless AGENC_DESKTOP_OUTSIDE_AGENTS=1, and never on Windows", () => {
    expect(outsideAgentsEnabled({})).toBe(false);
    expect(outsideAgentsEnabled({ AGENC_DESKTOP_OUTSIDE_AGENTS: "true" }, "linux")).toBe(false);
    expect(outsideAgentsEnabled({ AGENC_DESKTOP_OUTSIDE_AGENTS: "1" }, "linux")).toBe(true);
    expect(outsideAgentsEnabled({ AGENC_DESKTOP_OUTSIDE_AGENTS: "1" }, "darwin")).toBe(true);
    expect(outsideAgentsEnabled({ AGENC_DESKTOP_OUTSIDE_AGENTS: "1" }, "win32")).toBe(true);
  });

  it("says disabled and launches nothing while off", async () => {
    handlers.clear();
    registerOutsideAgentsIpc({ launcher: null, detect, trustedWindow: () => 1 });
    expect(await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({})).toEqual({ enabled: false, agents: [] });
    expect(await handlers.get(OUTSIDE_AGENT_LAUNCH_CHANNEL)!({}, { harness: "codex", cwd: "/p" })).toEqual({ ok: false, message: "Your own agents are switched off." });
  });

  it("starts the outside chat in the created worktree and stops when its path is refused", async () => {
    const available = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: true, tool: "bubblewrap" });
    try {
      const checkWorktreePath = vi.fn();
      const create = vi.fn();
      const cwd = process.cwd();
      const tree = cwd + "-worktree";
      const makeWorktree = vi.fn(async (_cwd: string, _hint: string, check: (path: string) => void) => {
        check(tree);
        return tree;
      });
      registerOutsideAgentsIpc({ detect, launcher: { checkWorktreePath, unavailable: () => undefined } as unknown as OutsideAgentLauncher,
        chats: { create } as unknown as OutsideChatHost, makeWorktree, trustedWindow: () => 1 });
      const start = () => handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!({}, { harness: "claude-code", cwd, worktreeHint: "Fix login" });
      expect(await start()).toMatchObject({ ok: true });
      expect(makeWorktree).toHaveBeenCalledWith(cwd, "Fix login", expect.any(Function));
      expect(checkWorktreePath).toHaveBeenCalledWith("claude-code", tree);
      expect(create).toHaveBeenCalledWith({ harness: "claude-code", cwd: tree });
      checkWorktreePath.mockImplementationOnce(() => { throw Error("Private folder"); });
      expect(await start()).toEqual({ ok: false, message: "Private folder" });
      expect(create).toHaveBeenCalledTimes(1);
    } finally { available.mockRestore(); }
  });

  it("shows an agent that cannot start as unavailable with the launcher's reason, and makes no chat or worktree for it", async () => {
    handlers.clear();
    const reason = "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers.";
    const installed = async (id: import("../../shared/outsideAgents.js").OutsideAgentId) => ({ id, label: id, installed: true, path: `/usr/bin/${id}`, version: null });
    const create = vi.fn();
    const makeWorktree = vi.fn(async () => "/tree");
    let hermesReason: string | undefined = reason;
    const launcher = { checkWorktreePath: vi.fn(), unavailable: (id: string) => id === "hermes" ? hermesReason : undefined };
    registerOutsideAgentsIpc({ detect: installed, launcher: launcher as unknown as OutsideAgentLauncher,
      chats: { create } as unknown as OutsideChatHost, makeWorktree, trustedWindow: () => 1 });
    const walled = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: true, tool: "/usr/bin/sandbox-exec" });
    try {
      let state = await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({}) as OutsideAgentsState;
      expect(state.agents.find(agent => agent.id === "hermes")).toMatchObject({ installed: true, unavailable: reason });
      expect(state.agents.filter(agent => agent.unavailable !== undefined).map(agent => agent.id)).toEqual(["hermes"]);
      for (const worktreeHint of [undefined, "Fix login"]) {
        expect(await handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!({}, { harness: "hermes", cwd: process.cwd(), worktreeHint }))
          .toEqual({ ok: false, message: reason });
      }
      expect(create).not.toHaveBeenCalled();
      expect(makeWorktree).not.toHaveBeenCalled();
      // With a key, it is offered and its chat starts.
      hermesReason = undefined;
      state = await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({}) as OutsideAgentsState;
      expect(state.agents.find(agent => agent.id === "hermes")!.unavailable).toBeUndefined();
      expect(await handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!({}, { harness: "hermes", cwd: process.cwd() })).toMatchObject({ ok: true });
      expect(create).toHaveBeenCalledWith({ harness: "hermes", cwd: process.cwd(), permissionMode: undefined });
    } finally { walled.mockRestore(); }
    // Where nothing can be walled, the list's own line says why for every agent instead.
    hermesReason = reason;
    const none = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: false, reason: "This Mac has no sandbox-exec." });
    try {
      const state = await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({}) as OutsideAgentsState;
      expect(state.unavailable).toBe("This Mac has no sandbox-exec.");
      expect(state.agents.some(agent => agent.unavailable !== undefined)).toBe(false);
    } finally { none.mockRestore(); }
  });

  it("registers a command only from the trusted window with the custom registry enabled", () => {
    const add = () => handlers.get("agenc:addAcpAgent")!({}, " Peer ", " peer --acp ");
    registerOutsideAgentsIpc({ launcher: null, detect, trustedWindow: () => 1 });
    expect(add()).toMatchObject({ ok: false });
    const register = vi.fn();
    let trusted: number | null = null;
    registerOutsideAgentsIpc({ launcher: {} as OutsideAgentLauncher, customAgents: { register }, detect, trustedWindow: () => trusted });
    expect(add()).toMatchObject({ ok: false });
    expect(register).not.toHaveBeenCalled();
    trusted = 1;
    expect(add()).toEqual({ ok: true });
    expect(register).toHaveBeenCalledWith({ name: "Peer", command: "peer --acp" });
  });

  it("answers only the main window, checks the request, and hands the launcher the trusted window id", async () => {
    handlers.clear();
    const launch = vi.fn(async () => ({ terminal: { id: "t1" }, harness: "claude-code", confinement: "bubblewrap" }));
    let trusted: number | null = null;
    registerOutsideAgentsIpc({ launcher: { launch, unavailable: () => undefined } as unknown as OutsideAgentLauncher, detect, trustedWindow: () => trusted });
    expect(await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({})).toEqual({ enabled: false, agents: [] });
    trusted = 7;
    const state = await handlers.get(OUTSIDE_AGENTS_CHANNEL)!({}) as { enabled: boolean; agents: unknown[] };
    expect(state.enabled).toBe(true);
    expect(state.agents.slice(0, 2)).toEqual([
      { id: "claude-code", label: "Claude Code", installed: true, version: null },
      { id: "codex", label: "Codex", installed: false, version: null },
    ]);
    // The ACP agents follow, each detected the same way.
    expect((state.agents as Array<{ id: string }>).map(agent => agent.id)).toEqual(["claude-code", "codex", "grok", "antigravity", "gemini", "opencode", "hermes", "pi"]);
    expect(JSON.stringify(state)).not.toContain("/usr/bin/claude");
    expect(await handlers.get(OUTSIDE_AGENT_LAUNCH_CHANNEL)!({}, { harness: "cursor", cwd: "/p" })).toMatchObject({ ok: false });
    expect(await handlers.get(OUTSIDE_AGENT_LAUNCH_CHANNEL)!({}, { harness: "codex" })).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    expect(await handlers.get(OUTSIDE_AGENT_LAUNCH_CHANNEL)!({}, { harness: "claude-code", cwd: "/p", windowId: 99 }))
      .toEqual({ ok: true, terminalId: "t1", confinement: "bubblewrap" });
    expect(launch).toHaveBeenCalledWith({ harness: "claude-code", windowId: 7, cwd: "/p" });
  });

  it("hands the open chat its agent's commands only for a chat it owns, to the trusted window", async () => {
    handlers.clear();
    let trusted: number | null = 3;
    const listed = [{ name: "context", description: "Show current context usage" }];
    const chats = { owns: (id: unknown) => id === "oa-1", commands: (id: string) => id === "oa-1" ? listed : null } as unknown as OutsideChatHost;
    registerOutsideAgentsIpc({ launcher: null, detect, chats, trustedWindow: () => trusted });
    const ask = (id: unknown) => handlers.get(OUTSIDE_CHAT_COMMANDS_CHANNEL)!({}, id);
    expect(await ask("oa-1")).toEqual(listed);
    expect(await ask("oa-2")).toBeNull();
    expect(await ask({ sessionId: "oa-1" })).toBeNull();
    trusted = null;
    expect(await ask("oa-1")).toBeNull();
  });

  it("hands the trusted window the first messages of the chats it owns, for titles older builds made", async () => {
    handlers.clear();
    let trusted: number | null = 3;
    const chats = { owns: (id: unknown) => id === "oa-1" || id === "oa-2",
      firstMessage: (id: string) => id === "oa-1" ? "Create a file named notes.txt" : null } as unknown as OutsideChatHost;
    registerOutsideAgentsIpc({ launcher: null, detect, chats, trustedWindow: () => trusted });
    const ask = (ids: unknown) => handlers.get(OUTSIDE_CHAT_FIRST_MESSAGES_CHANNEL)!({}, ids);
    expect(await ask(["oa-1", "oa-2", "core-1", 7])).toEqual({ "oa-1": "Create a file named notes.txt" });
    expect(await ask("oa-1")).toEqual({});
    trusted = null;
    expect(await ask(["oa-1"])).toEqual({});
  });
});
