/**
 * A chat with one of the person's own agents and no project (product decision, 2026-11-22): the main process makes it a private
 * empty folder, `<userData>-chats/<chat id>`, 0700 and outside userData (every outside agent is walled off from
 * userData); the chat keeps it as its folder, its agent starts there inside the same wall as any chat, and every
 * session list marks a chat that works in one, so the app says "private folder" instead of the folder's name.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("electron", () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } }));

import { makePrivateChatFolder, markPrivateChatFolders, privateChatFolders, privateChatsRoot } from "./privateChats.js";
import { OUTSIDE_CHAT_CREATE_CHANNEL, registerOutsideAgentsIpc } from "./outsideAgentsIpc.js";
import { OutsideChatHost } from "./chat/chatHost.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideModelCatalog } from "./chat/engine.js";
import { FakeProcess } from "./chat/fakeProcess.js";
import { OutsideAgentLauncher } from "./launcher.js";
import * as confinement from "./confinement.js";
import { HARNESSES } from "./harnesses.js";
import type { AgentProcess } from "./chat/engine.js";
import type { OutsideChatCreateResult } from "../../shared/outsideAgents.js";
import type { SessionInfo } from "../../shared/types.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });
/**
 * A fake home folder with Desktop's own folder where macOS keeps it; links resolved, as the wall sees paths. `outside`:
 * under the checkout instead of the temporary folder, which a wall that keeps writes in the project leaves writable.
 */
function fakeHome(outside = false) {
  const home = realpathSync(mkdtempSync(join(outside ? join(import.meta.dirname, "..", "..", "..", "tmp") : tmpdir(), "private-chats-")));
  cleanup.push(home);
  const userData = join(home, "Library", "Application Support", "AgenC");
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, "secret"), "USERDATA-SECRET");
  return { home, userData, root: privateChatsRoot(userData) };
}
const mode = (path: string) => statSync(path).mode & 0o777;

class FakeEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  readonly sent: string[] = [];
  readonly busy = false;
  readonly agentSessionId = null;
  constructor(readonly harness: "claude-code") {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send(text: string) { this.sent.push(text); }
  answer() { return false; }
  async interrupt() {}
  async stop() {}
  setChoice() {}
  async models(): Promise<OutsideModelCatalog> { return { harness: "claude-code", models: [], source: "documented", offersDefault: true }; }
}

/** The launcher as the app builds it, with this computer's wall tool named and only the CLI's start replaced. */
function launcherFor(home: string, userData: string, platform: NodeJS.Platform,
  spawnPiped: (file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }) => AgentProcess) {
  const socketDir = realpathSync(mkdtempSync(join(tmpdir(), "private-chats-socket-")));
  cleanup.push(socketDir);
  return new OutsideAgentLauncher({
    marketOnlyBinding: () => ({ socketPath: join(socketDir, "control.sock"), endpoint: "http://127.0.0.1:43117/mcp", token: "ab".repeat(32), revoke: () => {} }),
    permissionBinding: () => ({ socketPath: join(socketDir, "permissions.sock"), endpoint: "http://127.0.0.1:43118/mcp", token: "cd".repeat(32), revoke: () => {} }),
    spawnPiped,
    harnessConnection: () => async () => { throw new Error("not used"); },
    startProgram: () => { throw new Error("not used"); },
    detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: `/usr/bin/${HARNESSES[id].binary}`, version: "2.1.321" }),
    bridge: () => ({ command: "/opt/AgenC/agenc", args: ["/opt/AgenC/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } }),
    instructions: "Market instructions.",
    baseEnv: () => ({ PATH: "/usr/bin:/bin", HOME: home }),
    home, userDataPath: userData, walletSocketDir: join(socketDir, "wallet"),
    tmpRoot: realpathSync(tmpdir()), platform, uid: process.getuid!(),
    confinementToolForTests: target => confinement.confinementAvailable(target, () => true),
  });
}

const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

describe("the private folder of a chat with no project", () => {
  it("is beside Desktop's own folder, never inside it, as delegation's job worktrees are", () => {
    expect(privateChatsRoot("/Users/me/Library/Application Support/AgenC")).toBe("/Users/me/Library/Application Support/AgenC-chats");
    const { userData, root } = fakeHome();
    expect(relative(userData, root).startsWith("..")).toBe(true);
  });

  it("is made new, empty and 0700 (its root too), named by the chat", () => {
    const { root } = fakeHome();
    const folder = makePrivateChatFolder(root, "oa-3f6c1d2e-0b7a-4c11-9d2e-5b8f7a6c4d3e");
    expect(folder).toBe(join(root, "oa-3f6c1d2e-0b7a-4c11-9d2e-5b8f7a6c4d3e"));
    expect(lstatSync(folder).isDirectory()).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
    expect(mode(folder)).toBe(0o700);
    expect(mode(root)).toBe(0o700);
    expect(statSync(folder).uid).toBe(process.getuid!());
    // A second chat gets its own.
    expect(makePrivateChatFolder(root, "oa-second")).not.toBe(folder);
  });

  it("never reuses what is there, takes only a plain id, refuses a linked root, and removes a folder the wall refuses", () => {
    const { home, root } = fakeHome();
    makePrivateChatFolder(root, "oa-one");
    writeFileSync(join(root, "oa-one", "left"), "x");
    expect(() => makePrivateChatFolder(root, "oa-one")).toThrow("Desktop could not make a private folder for this chat.");
    for (const bad of ["../escape", "", ".hidden", "a/b", "x".repeat(101)]) {
      expect(() => makePrivateChatFolder(root, bad), bad).toThrow("Desktop could not make a private folder for this chat.");
    }
    expect(existsSync(join(root, "..", "escape"))).toBe(false);
    // A root that is a link (to anywhere) is not Desktop's own folder.
    const elsewhere = join(home, "elsewhere"); mkdirSync(elsewhere);
    const linked = join(home, "linked-chats"); symlinkSync(elsewhere, linked);
    expect(() => makePrivateChatFolder(linked, "oa-two")).toThrow("Desktop could not make a private folder for this chat.");
    expect(readdirSync(elsewhere)).toEqual([]);
    // The wall's own check refuses the folder: it goes again, and the person reads Desktop's sentence.
    expect(() => makePrivateChatFolder(root, "oa-three", { check: () => { throw new Error("Pick a project outside the private agent folders."); } }))
      .toThrow("Desktop could not make a private folder for this chat.");
    expect(existsSync(join(root, "oa-three"))).toBe(false);
  });

  it("is made for a chat asked for with no project, and the chat works there, with no worktree", async () => {
    const { home, userData, root } = fakeHome();
    const engines: Array<{ cwd: string }> = [];
    const chats = new OutsideChatHost({ push: () => {}, storePath: null, timeline: true,
      engine: chat => { engines.push({ cwd: chat.cwd }); return new FakeEngine("claude-code"); } });
    const launcher = launcherFor(home, userData, process.platform, () => new FakeProcess());
    // The wall's own check of the made folder (the one a worktree gets), run for real.
    const checked = vi.spyOn(launcher, "checkWorktreePath");
    const makeWorktree = vi.fn(async () => "/never");
    handlers.clear();
    registerOutsideAgentsIpc({
      launcher, chats, makeWorktree,
      privateFolder: (chat, check) => makePrivateChatFolder(root, chat, { check }),
      detect: async id => ({ id, label: HARNESSES[id].label, installed: true, path: "/usr/bin/claude", version: "2.1.321" }),
      trustedWindow: () => 1,
    });
    const available = vi.spyOn(confinement, "confinementAvailable").mockReturnValue({ ok: true, tool: "/usr/bin/sandbox-exec" });
    try {
      const create = handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!;
      // A worktree name rides along from the welcome view: there is no project to make one from.
      const made = await create({}, { harness: "claude-code", cwd: null, worktreeHint: "Fix login" }) as OutsideChatCreateResult;
      expect(made.ok).toBe(true);
      if (!made.ok) return;
      const folder = join(root, made.session.sessionId);
      expect(made.session.cwd).toBe(folder);
      expect(mode(folder)).toBe(0o700);
      expect(readdirSync(folder)).toEqual([]);
      expect(relative(userData, folder).startsWith("..")).toBe(true);
      expect(checked.mock.calls).toEqual([["claude-code", folder]]);
      expect(makeWorktree).not.toHaveBeenCalled();
      // Its first message starts the agent in that folder.
      await chats.prompt({ sessionId: made.session.sessionId, content: "reply with the word ready", operationId: "op-1", clientMessageId: "cm-1" });
      expect(engines).toEqual([{ cwd: folder }]);
      // Two chats, two folders.
      const again = await create({}, { harness: "claude-code", cwd: null }) as OutsideChatCreateResult;
      expect(again.ok && again.session.cwd !== folder && again.session.cwd?.startsWith(`${root}/`)).toBe(true);
      // Without a project and without the maker (an older wiring), nothing is made.
      handlers.clear();
      registerOutsideAgentsIpc({ launcher, chats, detect: async id => ({ id, label: "Claude Code", installed: true, path: "/usr/bin/claude", version: null }), trustedWindow: () => 1 });
      expect(await handlers.get(OUTSIDE_CHAT_CREATE_CHANNEL)!({}, { harness: "claude-code", cwd: null }))
        .toEqual({ ok: false, message: "Pick an agent and a project first." });
    } finally { available.mockRestore(); }
  });

  it.each(["darwin", "linux"] as const)("starts its agent inside the same wall on %s: the folder is the project, Desktop's folder stays out of reach", async platform => {
    const { home, userData, root } = fakeHome();
    const folder = makePrivateChatFolder(root, "oa-wall");
    const plan = { harness: "claude-code" as const, home, cwd: folder, userDataPath: userData, walletSocketDir: join(home, "wallet"),
      configDir: join(home, "config"), uid: process.getuid!() };
    expect(() => confinement.assertProjectAllowed(plan)).not.toThrow();
    expect(confinement.deniedPaths(plan)).toContain(userData);
    expect(confinement.deniedPaths(plan).some(denied => folder === denied || folder.startsWith(`${denied}/`))).toBe(false);
    const started: Array<{ file: string; args: readonly string[]; cwd: string; profile: string | null }> = [];
    const launcher = launcherFor(home, userData, platform, (file, args, options) => {
      const profile = args[0] === "-f" ? readFileSync(args[1]!, "utf8") : null;
      started.push({ file, args, cwd: options.cwd, profile });
      return new FakeProcess();
    });
    try {
      // As the chat host's engine starts it: the folder as written, resolved; a run that asks no one (Claude Code's
      // bypass) keeps its writes in the project.
      await launcher.spawnChat({ harness: "claude-code", cwd: realpathSync(folder), permissionMode: "bypassPermissions" });
    } finally { launcher.dispose(); }
    const [start] = started;
    expect(start!.cwd).toBe(folder);
    if (platform === "darwin") {
      expect(start!.file).toBe("/usr/bin/sandbox-exec");
      expect(start!.profile).toContain(`(deny file-read* file-write* (subpath "${userData}"))`);
      expect(start!.profile).toContain(`(allow file-write* (subpath "${folder}")`);
    } else {
      expect(start!.args.join(" ")).toContain(`--bind ${folder} ${folder}`);
      expect(start!.args.join(" ")).toContain(`--chdir ${folder}`);
    }
  });

  it.skipIf(!canSeatbelt)("holds in the real macOS wall: writes stay in the folder, Desktop's folder and the rest are out of reach", async () => {
    const { home, userData, root } = fakeHome(true);
    const folder = makePrivateChatFolder(root, "oa-real-wall");
    mkdirSync(join(home, "elsewhere"));
    let run: SpawnSyncReturns<string> | null = null;
    const launcher = launcherFor(home, userData, "darwin", (file, args, options) => {
      // The chat's own wall and folder; only the CLI is a stand-in.
      const cli = args.indexOf("/usr/bin/claude");
      const script = [
        "pwd", "printf ready > note.txt && cat note.txt && echo",
        `cat '${join(userData, "secret")}' 2>/dev/null || echo userdata-denied`,
        `printf x > '${join(home, "elsewhere", "made")}' 2>/dev/null || echo outside-write-denied`,
      ].join("; ");
      run = spawnSync(file, [...args.slice(0, cli), "/bin/sh", "-c", script], { cwd: options.cwd, encoding: "utf8",
        env: { PATH: "/usr/bin:/bin", HOME: home, TMPDIR: tmpdir() }, timeout: 15_000 });
      return new FakeProcess();
    });
    try {
      await launcher.spawnChat({ harness: "claude-code", cwd: realpathSync(folder), permissionMode: "bypassPermissions" });
    } finally { launcher.dispose(); }
    const lines = (run!.stdout ?? "").trim().split("\n");
    expect(lines).toEqual([folder, "ready", "userdata-denied", "outside-write-denied"]);
    expect(readFileSync(join(folder, "note.txt"), "utf8")).toBe("ready");
    expect(existsSync(join(home, "elsewhere", "made"))).toBe(false);
  });
});

describe("saying a chat works in a private folder", () => {
  const root = "/Users/me/Library/Application Support/AgenC-chats";
  const session = (sessionId: string, cwd: string | undefined, extra: Partial<SessionInfo> = {}): SessionInfo =>
    ({ sessionId, ...(cwd !== undefined ? { cwd } : {}), ...extra });

  it("marks every chat right inside the root, an outside agent's and AgenC's after a move, and nothing else", () => {
    const holds = privateChatFolders(root, () => { throw new Error("not made"); });
    const marked = markPrivateChatFolders([
      session("oa-1", `${root}/oa-1`, { outsideAgent: "claude-code" }),
      session("core-1", `${root}/oa-1`),
      session("core-2", "/Users/me/code/site"),
      session("core-3", `${root}/oa-1/inner`),
      session("core-4", root),
      session("core-5", "/Users/me/Library/Application Support/AgenC/oa-1"),
      session("core-6", undefined),
    ], holds);
    expect(marked.filter(entry => entry.privateFolder === true).map(entry => entry.sessionId)).toEqual(["oa-1", "core-1"]);
    // Everything else is passed through as it was.
    expect(marked[2]).toEqual(session("core-2", "/Users/me/code/site"));
  });

  it("knows the root through a link, as Core may report a resolved path", () => {
    const { home, userData, root: realRoot } = fakeHome();
    makePrivateChatFolder(realRoot, "oa-link");
    const linkedHome = join(home, "linked");
    symlinkSync(home, linkedHome);
    const linkedRoot = privateChatsRoot(join(linkedHome, relative(home, userData)));
    const holds = privateChatFolders(linkedRoot);
    expect(holds(join(linkedRoot, "oa-link"))).toBe(true);
    expect(holds(join(realRoot, "oa-link"))).toBe(true);
    expect(holds(join(home, "AgenC-chats-other", "oa-link"))).toBe(false);
  });
});
