/**
 * Opens a person's own agent CLI (Claude Code, Codex) in a Desktop terminal
 * tab, in the current project, with Market attached and nothing else.
 *
 * One launch:
 *   1. a market-only binding on the Desktop tool server, acting as the
 *      harness's own wallet agent, with a bearer of its own;
 *   2. a private config folder (0700, files 0600) for what the CLI must read
 *      from a file, removed when the tab ends;
 *   3. the CLI's documented options adding the stdio bridge as one MCP server
 *      and the Market instructions;
 *   4. the CLI confined (confinement.ts), in a tab no chat session owns.
 *
 * The bearer and the socket path reach the CLI, and through it the bridge,
 * only in the environment: never argv, never a file. Closing the tab, the
 * CLI exiting or the app quitting revokes the bearer and removes the folder.
 */

import { OPENCODE_CONFIG_CONTENT_ENV, opencodePermissionEnv, piPermissionLaunch } from "./agentPermissions.js";
import {stageWindowsBridge,windowsBridge,windowsCommand} from "./windowsHarness.js";
import { codexMarketToolApprovals } from "./chat/marketToolAsk.js";
import { readCliPlanWindows, type PlanCommandAgent } from "./cliPlanWindows.js";
import { privateHermesEnv, type PrivateHermes } from "./privateHermes.js";
import { readSignInState, type CheckedAgent, type SignInState } from "./signInState.js";
import { spawn as spawnChild } from "node:child_process";
import { OWN_SESSION, signalStarted } from "./ownSession.js";
import { createInterface } from "node:readline";
import { chmodSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import type { MarketToolHost } from "../market/marketTools.js";
import type { MarketOnlyBindingHandle, PermissionPromptHandler } from "../browserMcp.js";
import type { AgentProcess } from "./chat/engine.js";
import type { TerminalLogin } from "./signIn.js";
import type { TerminalInfo, TerminalProgram } from "../terminal.js";
import {
  acpMcpServers, BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV, buildHarnessLaunch, chatArgs, chatServerNames, type ChatServerNames, HARNESSES, isAcpHarness, PERMISSION_TOKEN_ENV, resumeArgs,
  type BridgeCommand, type HarnessDetection, type HarnessId,
} from "./harnesses.js";
import { antigravityKeyEnv, antigravityUnavailable, type GeminiKeySource } from "./antigravityKey.js";
import {
  assertProjectAllowed, canonicalPath, deniedPaths, bubblewrapCommand, confinementAvailable, outsideAgentEnv, seatbeltCommand,
  type ConfinementPlan,
} from "./confinement.js";

export interface OutsideAgentLauncherDeps {
  readonly marketOnlyBinding: (options: { label: string; market: MarketToolHost; chatSession?: string }) => MarketOnlyBindingHandle;
  /** Claude Code chats only: the binding for its permission prompt tool. */
  readonly permissionBinding?: (options: { label: string; ask: PermissionPromptHandler }) => MarketOnlyBindingHandle;
  /** Starts a chat's CLI with pipes (no terminal). Default: node's spawn. Tests replace it. */
  readonly spawnPiped?: (file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }) => AgentProcess;
  /**
   * The wallet connection for a harness's own agent (made on first use).
   * `place` says where its Market tools are used from: a chat here, or a
   * terminal tab, so its line in Market can say so.
   */
  readonly harnessConnection: (harness: HarnessId, place: "chat" | "terminal", project?: string) => MarketToolHost["agentConnection"];
  readonly startProgram: (windowId: number, cwd: string, program: TerminalProgram, onEnd: () => void) => TerminalInfo;
  /** Ends a program tab started by `startProgram` (its `onEnd` runs). */
  readonly killProgram?: (terminalId: string) => void;
  readonly detect: (harness: HarnessId) => Promise<HarnessDetection>;
  /** How the bridge script is run (the app's binary as Node, or a Node on PATH). */
  readonly bridge: () => BridgeCommand;
  readonly instructions: string;
  /** The environment the CLI starts from (PATH and the like), before scrubbing. */
  readonly baseEnv: () => NodeJS.ProcessEnv;
  readonly home: string;
  readonly userDataPath: string;
  readonly walletSocketDir: string;
  readonly extraDenied?: readonly string[];
  readonly tmpRoot: string;
  /** Tests: the server names a Claude Code chat launch gets. Default: new random ones (`chatServerNames`). */
  readonly chatServerNames?: () => ChatServerNames;
  readonly platform?: NodeJS.Platform;
  readonly uid?: number;
  /** Hermes Agent's homes of Desktop's own (privateHermes.ts). Absent: Hermes Agent does not start here. */
  readonly privateHermes?: Pick<PrivateHermes, "readiness" | "keyEnv" | "prepareHome" | "wall" | "endRun" | "gatewayReady" | "removeHome">;
  /** Antigravity CLI's Gemini API key (antigravityKey.ts). Absent: Antigravity does not start here. */
  readonly geminiKey?: GeminiKeySource;
  /** How long a Hermes Agent gateway may take to open its socket. */
  readonly hermesGatewayTimeoutMs?: number;
  /** Testing only: run without confinement. Never set by the app. */
  readonly unconfinedForTests?: boolean;
  /** Testing only: which confinement tool this computer has. The app always looks on disk. */
  readonly confinementToolForTests?: (platform: NodeJS.Platform) => ReturnType<typeof confinementAvailable>;
  readonly log?: (line: string) => void;
}

export interface OutsideAgentLaunch {
  readonly terminal: TerminalInfo;
  readonly harness: HarnessId;
  readonly confinement: "bubblewrap" | "sandbox-exec" | "appcontainer" | "none";
}

interface Live {
  readonly binding: MarketOnlyBindingHandle | null; readonly extra: readonly MarketOnlyBindingHandle[]; readonly configDir: string; ended: boolean;
  /** What else ends with it: a Hermes Agent chat's gateway. */
  readonly stops: Array<() => void>;
}

/**
 * How a chat's Hermes Agent gateway runs: in the foreground, owned by Desktop (`--external-supervisor`: a restart
 * from the chat exits back to Desktop instead of starting a replacement of its own), under a shell that ends it when
 * Desktop's end of its input closes, so a Desktop that stops without its teardown leaves no gateway behind.
 */
export const HERMES_GATEWAY_SCRIPT = '"$0" gateway run --external-supervisor & gateway=$!; read -r _ || :; kill -TERM "$gateway" 2>/dev/null; wait "$gateway"';

export class OutsideAgentLauncher {
  readonly #live = new Set<Live>();
  /** Hermes Agent chats whose gateway is running, by chat, and whether their home goes when it stops. */
  readonly #hermesRuns = new Map<string, { gatewayEnded: Promise<void>; removeHome: boolean }>();
  constructor(private readonly deps: OutsideAgentLauncherDeps) {}

  /** Why this agent cannot start a chat here, in words for the person, or undefined when it can. */
  unavailable(harness: HarnessId): string | undefined {
    if (harness === "antigravity") return antigravityUnavailable(this.deps.geminiKey);
    if (harness !== "hermes") return undefined;
    const hermes = this.deps.privateHermes;
    if (hermes === undefined) return "Hermes Agent cannot start in this Desktop.";
    const ready = hermes.readiness();
    return ready.ok ? undefined : ready.reason;
  }

  /** A deleted chat's Hermes Agent home goes with it, once its gateway has stopped. */
  forgetChat(chat: string): void {
    const run = this.#hermesRuns.get(chat);
    if (run !== undefined) { run.removeHome = true; return; }
    try { this.deps.privateHermes?.removeHome(chat); } catch (error) {
      this.deps.log?.(`outside agent: could not remove a Hermes home: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  planWindows(agent: PlanCommandAgent) { return readCliPlanWindows(this.deps, agent); }
  /** The CLI's own sign-in check (signInState.ts), inside the same wall. */
  signInState(harness: CheckedAgent, clientVersion: string): Promise<SignInState> {
    return readSignInState({ ...this.deps, spawnPiped: this.deps.spawnPiped ?? spawnPiped, clientVersion }, harness);
  }
  /** A copied checkout must not carry files out of a private folder. */
  checkWorktreePath(harness: HarnessId, folder: string): void {
    const real = canonicalPath(folder);
    for (const denied of deniedPaths({ ...this.deps, harness })) {
      if (real === denied || real.startsWith(denied + sep) || denied.startsWith(real.endsWith(sep) ? real : real + sep)) {
        throw new Error("Pick a project outside the private agent folders.");
      }
    }
  }

  get liveCount(): number { return this.#live.size; }

  /** A launch on this computer runs inside Desktop's wall (as `launch` and `spawnChat` decide it). */
  #walled(): boolean {
    if (this.deps.unconfinedForTests === true) return false;
    return (this.deps.confinementToolForTests ?? confinementAvailable)(this.deps.platform ?? process.platform).ok;
  }

  /**
   * Opens a chat's conversation in the CLI's own full screen, in a terminal
   * tab: the same confinement, bridge and private folder as `launch`, plus the
   * CLI's documented resume options. `onEnd` runs once, when the tab ends.
   */
  async openConversation(request: {
    harness: HarnessId; windowId: number; cwd: string; onEnd: () => void;
  } & ({ agentSessionId: string; model?: string | null; effort?: string | null } | { login: TerminalLogin })): Promise<OutsideAgentLaunch & { readonly close: () => void }> {
    const target = "login" in request ? { login: request.login } : { extraArgs: resumeArgs(request.harness, {
      agentSessionId: request.agentSessionId, model: request.model ?? null, effort: request.effort ?? null, walled: this.#walled() }) };
    const launched = await this.launch({ harness: request.harness, windowId: request.windowId, cwd: request.cwd, ...target, onEnd: request.onEnd });
    const kill = this.deps.killProgram;
    return { ...launched, close: () => { if (kill !== undefined) kill(launched.terminal.id); else throw new Error("This tab cannot be closed from here."); } };
  }

  async launch(request: { harness: HarnessId; windowId: number; cwd: string; extraArgs?: readonly string[]; login?: TerminalLogin; onEnd?: () => void }): Promise<OutsideAgentLaunch> {
    const platform = this.deps.platform ?? process.platform;
    const spec = HARNESSES[request.harness];
    if (spec === undefined) throw new Error("Unknown agent.");
    if (!isAbsolute(request.cwd) || !statSync(request.cwd).isDirectory()) throw new Error("Pick a project folder first.");
    const cwd = realpathSync(request.cwd);
    const detection = await this.deps.detect(request.harness);
    if (!detection.installed || detection.path === null) throw new Error(`${spec.label} is not installed on this computer.`);
    const confine = this.deps.unconfinedForTests === true ? null
      : (this.deps.confinementToolForTests ?? confinementAvailable)(platform);
    if (confine !== null && !confine.ok) throw new Error(confine.reason);
    // Its own login (setup) runs no chat. Its conversation screen would run in the person's own gateway: a chat's home
    // and gateway are Desktop's, and open in the chat only.
    if (request.harness === "hermes" && request.login === undefined) {
      throw new Error("Hermes Agent's own screen does not open from Desktop. Use it in your own terminal.");
    }
    // Antigravity runs only on a Gemini API key, its screen and its own sign-in included (antigravityKey.ts).
    const geminiEnv = request.harness === "antigravity" ? antigravityKeyEnv(this.deps.geminiKey) : {};

    const login = request.login;
    const binding = login ? null : this.deps.marketOnlyBinding({ label: spec.id, market: { agentConnection: this.deps.harnessConnection(request.harness, "terminal", cwd) } });
    let proxy: Awaited<ReturnType<typeof windowsBridge>> | undefined;
    let configDir: string | null = null;
    try {
      configDir = mkdtempSync(join(this.deps.tmpRoot, "agenc-oa-"));
      chmodSync(configDir, 0o700);
      const plan: ConfinementPlan = {
        harness: request.harness, home: this.deps.home, cwd, userDataPath: this.deps.userDataPath,
        ...(binding ? { controlSocketDir: dirname(binding.socketPath) } : {}), walletSocketDir: this.deps.walletSocketDir, configDir,
        ...(this.deps.extraDenied ? { extraDenied: this.deps.extraDenied } : {}),
        uid: this.deps.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0),
      };
      assertProjectAllowed(plan);
      const bridge = platform === "win32" && !login ? stageWindowsBridge(configDir,this.deps.bridge()) : this.deps.bridge();
      const launch = login ? { file: detection.path, files: [],
        args: [...(spec.id.startsWith("acp:") ? spec.acpArgs ?? [] : []), ...login.args] }
        : buildHarnessLaunch(request.harness, { cliPath: detection.path, bridge,
          configDir, instructions: this.deps.instructions, externallySandboxed: confine !== null && confine.ok });
      let program: { file: string; args: readonly string[] } = { file: launch.file, args: [...launch.args, ...(request.extraArgs ?? [])] };
      let files = [...launch.files];
      let confinement: OutsideAgentLaunch["confinement"] = "none";
      if (confine !== null && confine.ok) {
        const confined = platform === "win32" ? windowsCommand(plan,program,confine.tool) : platform === "darwin"
          ? seatbeltCommand(plan, program, join(configDir, "agenc-outside-agent.sb"))
          // A terminal tab: the tab's terminal stays the program's own.
          : bubblewrapCommand(plan, program, { bwrap: confine.tool, terminal: true });
        program = { file: confined.file, args: confined.args };
        files = [...files, ...confined.files];
        confinement = platform === "win32" ? "appcontainer" : platform === "darwin" ? "sandbox-exec" : "bubblewrap";
      }
      for (const file of files) writePrivate(join(configDir, file.name), file.content);
      if (platform === "win32" && binding) proxy = await windowsBridge(cwd,spec.id,binding,[]);
      const env = { ...outsideAgentEnv(this.deps.baseEnv(), request.harness), ...geminiEnv, ...login?.env, ...ownTerminalServers(configDir),
        ...(binding ? { [BRIDGE_SOCKET_ENV]: proxy?.socketPath ?? binding.socketPath, [BRIDGE_TOKEN_ENV]: binding.token } : {}) };
      const onEnd = request.onEnd;
      const live: Live = { binding, extra: [], configDir, ended: false, stops: proxy ? [proxy.stop] : [] };
      this.#live.add(live);
      let terminal: TerminalInfo;
      try {
        terminal = this.deps.startProgram(request.windowId, cwd, { file: program.file, args: program.args, env, title: spec.label },
          () => {
            this.#end(live);
            try { onEnd?.(); } catch (error) { this.deps.log?.(`outside agent: end listener failed: ${error instanceof Error ? error.message : String(error)}`); }
          });
      } catch (error) {
        // Not started: the outer cleanup revokes and removes, once.
        live.ended = true;
        this.#live.delete(live);
        throw error;
      }
      this.deps.log?.(`outside agent: started ${spec.id} (${confinement})`);
      return { terminal, harness: request.harness, confinement };
    } catch (error) {
      proxy?.stop();
      binding?.revoke();
      if (configDir !== null) rmSync(configDir, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * Starts the CLI as a chat's agent: the same confinement, bridge and
   * private folder as a terminal launch, with pipes instead of a terminal.
   * Claude Code also gets Desktop's permission prompt tool, answered by
   * `permission`. The bindings and the folder go when the process ends.
   */
  async spawnChat(request: {
    harness: HarnessId; cwd: string; chatPlan?: boolean; resume?: string | null; permission?: PermissionPromptHandler;
    /** Claude Code, rollback: resume only up to this message, as a new session. */
    resumeAt?: string | null;
    readonly permissionMode?: "default" | "acceptEdits" | "plan" | "bypassPermissions";
    /** Claude Code only: `--model`, `--effort` and fast mode for this process (Codex takes them per turn). */
    model?: string | null; effort?: string | null; fast?: boolean;
    /** The Desktop chat it runs for: a Hermes Agent chat's home is that chat's, and its Market cards are drawn in it. */
    chat?: string;
  }): Promise<{
    process: AgentProcess; confinement: OutsideAgentLaunch["confinement"];
    /** Claude Code: the name this launch gave Desktop's Market server, the only one its asks are answered for. */
    marketServerName?: string;
    /** ACP agents: the Market bridge, to hand on in session/new (its bearer dies with this process). */
    mcpServers: ReturnType<typeof acpMcpServers>;
  }> {
    const platform = this.deps.platform ?? process.platform;
    const spec = HARNESSES[request.harness];
    if (spec === undefined) throw new Error("Unknown agent.");
    if (!isAbsolute(request.cwd) || !statSync(request.cwd).isDirectory()) throw new Error("Pick a project folder first.");
    const cwd = realpathSync(request.cwd);
    const detection = await this.deps.detect(request.harness);
    if (!detection.installed || detection.path === null) throw new Error(`${spec.label} is not installed on this computer.`);
    const confine = this.deps.unconfinedForTests === true ? null
      : (this.deps.confinementToolForTests ?? confinementAvailable)(platform);
    if (confine !== null && !confine.ok) throw new Error(confine.reason);
    const hermes = request.harness === "hermes" ? this.#hermesRun(request.chat) : null;
    const geminiEnv = request.harness === "antigravity" ? antigravityKeyEnv(this.deps.geminiKey) : {};
    const wantsPermission = request.harness === "claude-code" && request.permission !== undefined;
    if (wantsPermission && this.deps.permissionBinding === undefined) throw new Error("Desktop cannot ask for Claude Code's permissions here.");

    // The chat's own id: each Market card this agent's calls raise is drawn in that chat (chatCards.ts).
    const binding = this.deps.marketOnlyBinding({ label: spec.id, market: { agentConnection: this.deps.harnessConnection(request.harness, "chat", cwd) },
      ...(typeof request.chat === "string" && request.chat.length > 0 ? { chatSession: request.chat } : {}) });
    const extra: MarketOnlyBindingHandle[] = [];
    let proxy: Awaited<ReturnType<typeof windowsBridge>> | undefined;
    let configDir: string | null = null;
    try {
      const permissionHandle = wantsPermission ? this.deps.permissionBinding!({ label: `${spec.id}-permissions`, ask: request.permission! }) : null;
      if (permissionHandle !== null) extra.push(permissionHandle);
      configDir = mkdtempSync(join(this.deps.tmpRoot, "agenc-oa-"));
      chmodSync(configDir, 0o700);
      // Claude Code's wall leaves writes open because Claude Code asks before it runs a command. In its bypass mode it
      // asks no one, so that run keeps its writes in the project, its own folders and the temporary folders, as Codex's.
      const asksNoOne = request.harness === "claude-code" && request.permissionMode === "bypassPermissions";
      const plan: ConfinementPlan = {
        harness: request.harness, home: this.deps.home, cwd, userDataPath: this.deps.userDataPath,
        controlSocketDir: dirname(binding.socketPath), walletSocketDir: this.deps.walletSocketDir, configDir,
        ...(this.deps.extraDenied ? { extraDenied: this.deps.extraDenied } : {}),
        ...(asksNoOne ? { writes: "project" as const } : {}),
        ...(hermes !== null ? { privateHome: hermes.wall } : {}),
        uid: this.deps.uid ?? (typeof process.getuid === "function" ? process.getuid() : 0),
      };
      assertProjectAllowed(plan);
      const bridge = platform === "win32" ? stageWindowsBridge(configDir,this.deps.bridge()) : this.deps.bridge();
      // A Claude Code chat answers its Market tools' asks by server name: new names for every launch (harnesses.ts).
      const serverNames = request.harness === "claude-code" ? (this.deps.chatServerNames ?? chatServerNames)() : undefined;
      const launch = buildHarnessLaunch(request.harness, { cliPath: detection.path, bridge,
        configDir, instructions: this.deps.instructions, externallySandboxed: confine !== null && confine.ok,
        permissionPrompt: permissionHandle !== null, chatPlan: request.harness === "codex" && request.chatPlan === true,
        ...(serverNames !== undefined ? { serverNames } : {}),
        // A Codex chat: the Market card is the one approval for its Market tools (marketToolAsk.ts).
        ...(request.harness === "codex" ? { marketToolApprovals: codexMarketToolApprovals() } : {}) });
      let program: { file: string; args: readonly string[] } = { file: launch.file,
        args: [...launch.args, ...chatArgs(request.harness, { ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}), resume: request.resume ?? null, resumeAt: request.resumeAt ?? null, model: request.model ?? null, effort: request.effort ?? null, ...(request.fast === true ? { fast: true } : {}), version: detection.version,
          walled: confine !== null && confine.ok })] };
      // Pi asks through Desktop's own extension for every choice but Full access (agentPermissions.ts).
      const piAsks = request.harness === "pi" ? piPermissionLaunch(request.permissionMode, configDir, join) : { files: [], args: [] };
      program = { file: program.file, args: [...program.args, ...piAsks.args] };
      let files = [...launch.files, ...piAsks.files];
      let confinement: OutsideAgentLaunch["confinement"] = "none";
      if (confine !== null && confine.ok) {
        const confined = platform === "win32" ? windowsCommand(plan,program,confine.tool) : platform === "darwin"
          ? seatbeltCommand(plan, program, join(configDir, "agenc-outside-agent.sb"))
          : bubblewrapCommand(plan, program, { bwrap: confine.tool });
        program = { file: confined.file, args: confined.args };
        files = [...files, ...confined.files];
        confinement = platform === "win32" ? "appcontainer" : platform === "darwin" ? "sandbox-exec" : "bubblewrap";
      }
      for (const file of files) writePrivate(join(configDir, file.name), file.content);
      if (platform === "win32") proxy = await windowsBridge(cwd,spec.id,binding,extra);
      const agentEnv = { ...outsideAgentEnv(this.deps.baseEnv(), request.harness), ...geminiEnv };
      const env = {
        ...(hermes !== null ? privateHermesEnv(agentEnv, hermes.home, hermes.wall.runtime, hermes.keyEnv) : agentEnv), ...ownTerminalServers(configDir),
        [BRIDGE_SOCKET_ENV]: proxy?.socketPath ?? binding.socketPath, [BRIDGE_TOKEN_ENV]: binding.token,
        ...(permissionHandle !== null ? { [PERMISSION_TOKEN_ENV]: permissionHandle.token } : {}),
        // OpenCode's own permission settings for the chat's choice, over every config it reads, in the variables 1.19.6
        // and 2.x read, the person's own config content kept (agentPermissions.ts).
        ...(request.harness === "opencode" && request.permissionMode !== undefined
          ? opencodePermissionEnv(request.permissionMode, agentEnv[OPENCODE_CONFIG_CONTENT_ENV]) : {}),
      };
      const live: Live = { binding, extra, configDir, ended: false, stops: proxy ? [proxy.stop] : [] };
      this.#live.add(live);
      let child: AgentProcess;
      try {
        // Hermes Agent's viewer reaches the gateway of its home: Desktop starts that one first, in the same wall.
        if (hermes !== null) {
          const gateway = { file: "/bin/sh", args: ["-c", HERMES_GATEWAY_SCRIPT, detection.path] };
          const confinedGateway = confine !== null && confine.ok && platform === "darwin"
            ? seatbeltCommand(plan, gateway, join(configDir, "agenc-outside-agent.sb")) : gateway;
          await this.#startHermesGateway(live, request.chat!, hermes.home,
            () => (this.deps.spawnPiped ?? spawnPiped)(confinedGateway.file, confinedGateway.args, { cwd, env }));
        }
        child = (this.deps.spawnPiped ?? spawnPiped)(program.file, program.args, { cwd, env });
      } catch (error) {
        live.ended = true;
        this.#live.delete(live);
        for (const stop of live.stops) stop();
        throw error;
      }
      child.onExit(() => this.#end(live));
      this.deps.log?.(`outside agent: chat started ${spec.id} (${confinement})`);
      return { process: child, confinement, ...(serverNames !== undefined ? { marketServerName: serverNames.market } : {}),
        mcpServers: isAcpHarness(request.harness) ? acpMcpServers(bridge, proxy?.socketPath ?? binding.socketPath, binding.token) : [] };
    } catch (error) {
      proxy?.stop();
      binding.revoke();
      for (const handle of extra) handle.revoke();
      if (configDir !== null) rmSync(configDir, { recursive: true, force: true });
      throw error;
    }
  }

  #end(live: Live): void {
    if (live.ended) return;
    live.ended = true;
    this.#live.delete(live);
    for (const stop of live.stops) stop();
    live.binding?.revoke();
    for (const handle of live.extra) handle.revoke();
    rmSync(live.configDir, { recursive: true, force: true });
  }

  /**
   * A Hermes Agent chat, before anything starts: whether it can, its home made ready, the provider's key for its
   * gateway (read now, kept in no file of Desktop's) and the wall around that home.
   */
  #hermesRun(chat: string | undefined): { home: string; keyEnv: Readonly<Record<string, string>>; wall: NonNullable<ConfinementPlan["privateHome"]> } {
    const host = this.deps.privateHermes;
    if (host === undefined) throw new Error("Hermes Agent cannot start in this Desktop.");
    const ready = host.readiness();
    if (!ready.ok) throw new Error(ready.reason);
    if (chat === undefined) throw new Error("Hermes Agent starts in a chat of its own here.");
    if (this.#hermesRuns.has(chat)) throw new Error("This chat's Hermes Agent is still stopping. Try again in a moment.");
    // Read again now, with the saved key's value: the list only knew it was there.
    const key = host.keyEnv(ready.model);
    if (!key.ok) throw new Error(key.reason);
    const home = host.prepareHome(chat, ready.model);
    return { home, keyEnv: key.env, wall: host.wall(home) };
  }

  /**
   * Starts a chat's Hermes Agent gateway and waits for its control socket. It stops with the chat (SIGTERM to its
   * group, SIGKILL after 5 s), and the key Hermes kept in its home goes as it stops.
   */
  async #startHermesGateway(live: Live, chat: string, home: string, start: () => AgentProcess): Promise<void> {
    const host = this.deps.privateHermes!;
    let ended!: () => void;
    const run = { gatewayEnded: new Promise<void>(resolve => { ended = resolve; }), removeHome: false };
    this.#hermesRuns.set(chat, run);
    let gateway: AgentProcess;
    try { gateway = start(); } catch (error) {
      this.#hermesRuns.delete(chat);
      host.endRun(home);
      throw error;
    }
    let exited = false;
    gateway.onExit(() => {
      exited = true;
      host.endRun(home);
      this.#hermesRuns.delete(chat);
      if (run.removeHome) this.forgetChat(chat);
      ended();
    });
    live.stops.push(() => {
      gateway.closeInput();
      gateway.kill("SIGTERM");
      const force = setTimeout(() => gateway.kill("SIGKILL"), 5_000);
      force.unref?.();
      gateway.onExit(() => clearTimeout(force));
      host.endRun(home);
    });
    const deadline = Date.now() + (this.deps.hermesGatewayTimeoutMs ?? 60_000);
    while (!host.gatewayReady(home)) {
      if (exited || Date.now() > deadline) {
        this.deps.log?.(`outside agent: the Hermes gateway did not start: ${gateway.stderrTail().slice(-400)}`);
        throw new Error("Hermes Agent's service could not start. Try again, or run hermes doctor in your terminal.");
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  /** The app is quitting: revoke every outside agent and remove its folder. */
  dispose(): void {
    for (const live of [...this.#live]) this.#end(live);
  }
}

/**
/**
 * The agent's own tmux and screen keep their servers in the launch's private folder (0700, as screen wants it): the
 * wall refuses their default folders, where the person's own servers run whatever they are sent.
 */
function ownTerminalServers(configDir: string): { TMUX_TMPDIR: string; SCREENDIR: string } {
  return { TMUX_TMPDIR: configDir, SCREENDIR: configDir };
}

/** A file only this user can read, created fresh (never through a link). */
export function writePrivate(path: string, content: string): void {
  writeFileSync(path, content, { mode: 0o600, flag: "wx" });
  const stat = lstatSync(path);
  if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o777) !== 0o600)) throw new Error("Could not write a private file.");
}

/**
 * Starts a program with pipes, one line per message, and a bounded stderr tail. On macOS it gets a session of its own
 * (ownSession.ts): no terminal of Desktop's, and a stop reaches every process it left in its group.
 */
export function spawnPiped(file: string, args: readonly string[], options: { cwd: string; env: Record<string, string> }): AgentProcess {
  const child = spawnChild(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["pipe", "pipe", "pipe"], detached: OWN_SESSION });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8000); });
  const lines = createInterface({ input: child.stdout! });
  const lineListeners: Array<(line: string) => void> = [];
  const exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  lines.on("line", line => { for (const listener of lineListeners) listener(line); });
  const finish = (code: number | null, signal: NodeJS.Signals | null) => {
    if (exited !== null) return;
    exited = { code, signal };
    // What it left running in its group goes with it, even what ignored the stop's SIGTERM.
    if (OWN_SESSION) signalStarted(child, "SIGKILL");
    for (const listener of exitListeners) listener(code, signal);
  };
  child.on("exit", (code, signal) => finish(code, signal));
  child.on("error", (error) => { stderr += `\n${error.message}`; finish(null, null); });
  child.stdin?.on("error", () => { /* the process is gone: its exit is reported */ });
  return {
    write: line => { if (exited === null && child.stdin?.writable) child.stdin.write(`${line}\n`); },
    closeInput: () => { child.stdin?.end(); },
    onLine: listener => { lineListeners.push(listener); },
    onExit: listener => { if (exited !== null) listener(exited.code, exited.signal); else exitListeners.push(listener); },
    stderrTail: () => stderr,
    kill: signal => { if (exited === null) signalStarted(child, signal ?? "SIGTERM"); },
  };
}
