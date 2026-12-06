/**
 * The renderer's two requests for outside agents: which ones this computer
 * has, and open one in a terminal tab. Off unless AGENC_DESKTOP_OUTSIDE_AGENTS=1.
 */
import { ipcMain, type IpcMainInvokeEvent } from "electron";
import type { CustomAgents } from "./customAgents.js";
import { newerThanTested } from "../../shared/agentVersions.js";
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import type {
  OutsideAgentsState, OutsideAgentLaunchResult, OutsideChatActionResult, OutsideChatCreateResult, OutsideChatInfo,
  OutsideChatModesResult, OutsideCommand, OutsideLimitResetResult, OutsideModelCatalogResult, OutsideModelChoice, OutsideSignInState,
} from "../../shared/outsideAgents.js";
import type { PickSignIn } from "./pickSignIn.js";
import type { OutsideChatHost } from "./chat/chatHost.js";
import { HARNESSES, isHarnessId, type HarnessDetection, type HarnessId } from "./harnesses.js";
import { confinementAvailable } from "./confinement.js";
import type { OutsideAgentLauncher } from "./launcher.js";

export const OUTSIDE_AGENTS_CHANNEL = "agenc:outsideAgents";
export const OUTSIDE_AGENT_LAUNCH_CHANNEL = "agenc:outsideAgentLaunch";
export const OUTSIDE_CHAT_CREATE_CHANNEL = "agenc:outsideChatCreate";
export const OUTSIDE_CHATS_CHANNEL = "agenc:outsideChats";
export const OUTSIDE_CHAT_MODELS_CHANNEL = "agenc:outsideChatModels";
export const OUTSIDE_CHAT_PICK_CHANNEL = "agenc:outsideChatPick";
export const OUTSIDE_CHAT_RESET_LIMIT_CHANNEL = "agenc:outsideChatResetLimit";
export const OUTSIDE_CHAT_OPEN_CLI_CHANNEL = "agenc:outsideChatOpenCli";
export const OUTSIDE_CHAT_BACK_CHANNEL = "agenc:outsideChatBack";
export const OUTSIDE_CHAT_TURNS_CHANNEL = "agenc:outsideChatTurns";
export const OUTSIDE_CHAT_MODES_CHANNEL = "agenc:outsideChatModes";
export const OUTSIDE_CHAT_MODE_CHANNEL = "agenc:outsideChatMode";
export const OUTSIDE_AGENTS_SIGN_IN_CHANNEL = "agenc:outsideAgentsSignIn";
export const OUTSIDE_AGENT_SIGN_IN_CHANNEL = "agenc:outsideAgentSignIn";
export const OUTSIDE_AGENT_SIGN_IN_BACK_CHANNEL = "agenc:outsideAgentSignInBack";
export const OUTSIDE_CHAT_COMMANDS_CHANNEL = "agenc:outsideChatCommands";
export const OUTSIDE_CHAT_FIRST_MESSAGES_CHANNEL = "agenc:outsideChatFirstMessages";

/** A mode from the renderer: null (the agent's usual way) or one short plain id. Undefined: refused. */
export function parseModeId(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(value) ? value : undefined;
}

/** A choice from the renderer: short plain strings or nulls (model, effort, and a speed only when given), nothing else. */
export function parseChoice(value: unknown): OutsideModelChoice | null | undefined {
  if (value === null) return null;
  if (value === undefined || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { model, effort, speed } = value as { model?: unknown; effort?: unknown; speed?: unknown };
  const field = (field: unknown): string | null | undefined =>
    field === null || field === undefined ? null : typeof field === "string" && field.length > 0 && field.length <= 100 ? field : undefined;
  const m = field(model);
  const e = field(effort);
  const s = field(speed);
  if (m === undefined || e === undefined || s === undefined) return undefined;
  return { model: m, effort: e, ...(s !== null ? { speed: s } : {}) };
}

/** The switch. Off by default; nothing about outside agents runs while it is off. */
import type { WireChatTurn } from "../../shared/chatTurn.js";
import { CONNECT_AGENTS, cannotConnect } from "./connect/agentRegistry.js";

export function outsideAgentsEnabled(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return env.AGENC_DESKTOP_OUTSIDE_AGENTS === "1";
}

export function registerOutsideAgentsIpc(options: {
  readonly customAgents?: Pick<CustomAgents, "register"> | null;
  readonly launcher: OutsideAgentLauncher | null;
  /** Chats whose agent is one of them. Null when the switch is off. */
  readonly chats?: OutsideChatHost | null;
  readonly makeWorktree?: (cwd: string, hint: string, checkPath: (folder: string) => void) => Promise<string>;
  /**
   * A chat with no project: makes its private empty folder from the chat's id (privateChats.ts), refused when the
   * wall would not take it. Absent: every chat needs a project.
   */
  readonly privateFolder?: (chat: string, checkPath: (folder: string) => void) => string;
  /** The Agent list's sign-in markers and its Sign in. Null unless both switches are on. */
  readonly signIn?: PickSignIn | null;
  readonly detect: (harness: HarnessId) => Promise<HarnessDetection>;
  /** Only the main window's main frame may ask. Returns its window id. */
  readonly trustedWindow: (event: IpcMainInvokeEvent) => number | null;
}): void {
  ipcMain.handle("agenc:addAcpAgent", (event, name: unknown, command: unknown): OutsideChatActionResult => {
    if (!options.customAgents || options.trustedWindow(event) === null) return { ok: false, message: "Unavailable." };
    if (typeof name !== "string" || typeof command !== "string") return { ok: false, message: "Invalid agent." };
    try {
      options.customAgents.register({ name: name.trim(), command: command.trim() });
      return { ok: true };
    } catch (error) { return { ok: false, message: error instanceof Error ? error.message : "Could not save agent." }; }
  });
  ipcMain.handle(OUTSIDE_AGENTS_CHANNEL, async (event): Promise<OutsideAgentsState> => {
    if (options.launcher === null || options.trustedWindow(event) === null) return { enabled: false, agents: [] };
    const confine = confinementAvailable();
    const agents = await Promise.all((Object.keys(HARNESSES) as HarnessId[]).map(id => options.detect(id)));
    return {
      enabled: true,
      ...(confine.ok ? {} : { unavailable: confine.reason }),
      agents: agents.map(agent => {
        // Inside the wall, which every start uses where one is available: shown with why it cannot start, not offered.
        const unavailable = confine.ok ? options.launcher!.unavailable(agent.id) : undefined;
        return { id: agent.id, label: agent.label, installed: agent.installed, version: agent.version,
          ...(options.customAgents ? newerThanTested(agent.id, agent.version) : {}), ...(unavailable !== undefined ? { unavailable } : {}) };
      }),
    };
  });
  // Asked when the Agent list opens; each agent's check runs at most once every few minutes (signInState.ts).
  ipcMain.handle(OUTSIDE_AGENTS_SIGN_IN_CHANNEL, async (event): Promise<OutsideSignInState> => {
    if (!options.signIn || options.trustedWindow(event) === null) return { signedOut: [], signingIn: [] };
    return options.signIn.state();
  });
  ipcMain.handle(OUTSIDE_AGENT_SIGN_IN_CHANNEL, async (event, request: unknown): Promise<OutsideChatActionResult> => {
    const windowId = options.trustedWindow(event);
    if (!options.signIn || windowId === null) return { ok: false, message: "Sign-in unavailable." };
    const { harness, cwd } = (request ?? {}) as { harness?: unknown; cwd?: unknown };
    if (typeof cwd !== "string" || cwd.length === 0 || cwd.length > 4096 || !isAbsolute(cwd)) return { ok: false, message: "Pick a project folder first." };
    try {
      if (!statSync(cwd).isDirectory()) return { ok: false, message: "Pick a project folder first." };
    } catch { return { ok: false, message: "Pick a project folder first." }; }
    return options.signIn.open(harness, windowId, cwd);
  });
  ipcMain.handle(OUTSIDE_AGENT_SIGN_IN_BACK_CHANNEL, (event, harness: unknown): OutsideChatActionResult => {
    if (!options.signIn || options.trustedWindow(event) === null) return { ok: false, message: "Sign-in unavailable." };
    return options.signIn.back(harness);
  });
  ipcMain.handle(OUTSIDE_AGENT_LAUNCH_CHANNEL, async (event, request: unknown): Promise<OutsideAgentLaunchResult> => {
    const windowId = options.trustedWindow(event);
    if (options.launcher === null || windowId === null) return { ok: false, message: "Your own agents are switched off." };
    const { harness, cwd } = (request ?? {}) as { harness?: unknown; cwd?: unknown };
    if (!isHarnessId(harness) || harness.startsWith("acp:") || typeof cwd !== "string" || cwd.length === 0 || cwd.length > 4096) {
      return { ok: false, message: "Pick an agent and a project first." };
    }
    try {
      const launch = await options.launcher.launch({ harness, windowId, cwd });
      return { ok: true, terminalId: launch.terminal.id, confinement: launch.confinement };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : `${HARNESSES[harness].label} could not be started.` };
    }
  });
  ipcMain.handle(OUTSIDE_CHATS_CHANNEL, (event): readonly OutsideChatInfo[] => {
    if (options.chats == null || options.trustedWindow(event) === null) return [];
    return options.chats.chats();
  });
  ipcMain.handle(OUTSIDE_CHAT_CREATE_CHANNEL, async (event, request: unknown): Promise<OutsideChatCreateResult> => {
    if (options.chats == null || options.launcher === null || options.trustedWindow(event) === null) {
      return { ok: false, message: "Your own agents are switched off." };
    }
    const { harness, cwd } = (request ?? {}) as { harness?: unknown; cwd?: unknown };
    // No project (null): the chat gets a private empty folder of its own, made below once the agent can start.
    const privateFolder = cwd === null && options.privateFolder !== undefined;
    if (!isHarnessId(harness) || (!privateFolder && (typeof cwd !== "string" || cwd.length === 0 || cwd.length > 4096 || !isAbsolute(cwd)))) {
      return { ok: false, message: "Pick an agent and a project first." };
    }
    if (!privateFolder) {
      try {
        if (!statSync(cwd as string).isDirectory()) return { ok: false, message: "Pick a project folder first." };
      } catch { return { ok: false, message: "Pick a project folder first." }; }
    }
    const confine = confinementAvailable();
    if (!confine.ok) return { ok: false, message: confine.reason };
    // Before any worktree is made for it.
    const unavailable = options.launcher.unavailable(harness);
    if (unavailable !== undefined) return { ok: false, message: unavailable };
    const detection = await options.detect(harness);
    if (!detection.installed) return { ok: false, message: `${HARNESSES[harness].label} is not installed on this computer.` };
    // Pi's RPC commands and events as Desktop reads them came with the same release as its MCP (0.99).
    const tooOld = harness === "pi" ? cannotConnect(CONNECT_AGENTS.pi, detection.version) : null;
    if (tooOld !== null) return { ok: false, message: tooOld.replace("cannot use Market yet", "cannot chat here yet") };
    const { worktreeHint: hint, permissionMode } = request as { worktreeHint?: unknown; permissionMode?: unknown };
    if (privateFolder) {
      // A worktree needs a project, so a chat without one never gets a worktree hint's worktree.
      const launcher = options.launcher;
      try {
        return { ok: true, session: options.chats.create({ harness, permissionMode,
          cwd: chat => options.privateFolder!(chat, folder => launcher.checkWorktreePath(harness, folder)) }) };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "Desktop could not make a private folder for this chat." };
      }
    }
    if (typeof cwd !== "string") return { ok: false, message: "Pick a project folder first." };
    if (hint === undefined) return { ok: true, session: options.chats.create({ harness, cwd, permissionMode }) };
    if (typeof hint !== "string" || hint.length > 4000 || !options.makeWorktree) return { ok: false, message: "Invalid worktree request." };
    try {
      const launcher = options.launcher;
      const tree = await options.makeWorktree(cwd, hint, folder => launcher.checkWorktreePath(harness, folder));
      return { ok: true, session: options.chats.create({ harness, cwd: tree, permissionMode }) };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "The worktree could not be created." };
    }
  });
  const owned = (event: IpcMainInvokeEvent, sessionId: unknown): string | null =>
    options.chats != null && options.trustedWindow(event) !== null && typeof sessionId === "string" && options.chats.owns(sessionId)
      ? sessionId : null;
  ipcMain.handle("agenc:outsideChatImages", async (event, sessionId: unknown) => {
    const id = owned(event, sessionId);
    return id !== null && await options.chats!.acceptsImages(id);
  });
  ipcMain.handle(OUTSIDE_CHAT_MODELS_CHANNEL, async (event, sessionId: unknown): Promise<OutsideModelCatalogResult> => {
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    try {
      return { ok: true, catalog: await options.chats!.models(id) };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "The models could not be listed." };
    }
  });
  ipcMain.handle(OUTSIDE_CHAT_MODES_CHANNEL, async (event, sessionId: unknown): Promise<OutsideChatModesResult> => {
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    try {
      return { ok: true, modes: await options.chats!.modes(id) };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "The modes could not be listed." };
    }
  });
  ipcMain.handle(OUTSIDE_CHAT_MODE_CHANNEL, async (event, request: unknown): Promise<OutsideChatActionResult> => {
    const { sessionId, mode } = (request ?? {}) as { sessionId?: unknown; mode?: unknown };
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    const parsed = parseModeId(mode);
    if (parsed === undefined) return { ok: false, message: "That mode is not one this agent offers." };
    return options.chats!.setMode(id, parsed);
  });
  ipcMain.handle(OUTSIDE_CHAT_PICK_CHANNEL, (event, request: unknown): OutsideChatActionResult => {
    const { sessionId, choice } = (request ?? {}) as { sessionId?: unknown; choice?: unknown };
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    const parsed = parseChoice(choice);
    if (parsed === undefined) return { ok: false, message: "That model or effort is not one this agent offers." };
    return options.chats!.pick(id, parsed);
  });
  ipcMain.handle(OUTSIDE_CHAT_RESET_LIMIT_CHANNEL, async (event, sessionId: unknown): Promise<OutsideLimitResetResult> => {
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    return options.chats!.resetLimit(id);
  });
  ipcMain.handle(OUTSIDE_CHAT_OPEN_CLI_CHANNEL, async (event, sessionId: unknown, signInTurn?: unknown): Promise<OutsideChatActionResult> => {
    const windowId = options.trustedWindow(event);
    const id = owned(event, sessionId);
    if (id === null || windowId === null) return { ok: false, message: "This chat is gone." };
    if (signInTurn === undefined) return options.chats!.openInCli(id, windowId);
    if (typeof signInTurn !== "string") return { ok: false, message: "Invalid turn." };
    return options.chats!.openInCli(id, windowId, signInTurn);
  });
  ipcMain.handle(OUTSIDE_CHAT_TURNS_CHANNEL, (event, sessionId: unknown): readonly WireChatTurn[] => {
    const id = owned(event, sessionId);
    return id === null ? [] : options.chats!.turns(id);
  });
  // The open chat's agent commands for the composer's "/": asked when the chat opens and when its list changes.
  ipcMain.handle(OUTSIDE_CHAT_COMMANDS_CHANNEL, (event, sessionId: unknown): readonly OutsideCommand[] | null => {
    const id = owned(event, sessionId);
    return id === null ? null : options.chats!.commands(id);
  });
  // Chats titled by an older build: their first messages, so the renderer can tell whether a saved title is the start
  // of one, which an older build made by itself (titles only; no model is asked).
  ipcMain.handle(OUTSIDE_CHAT_FIRST_MESSAGES_CHANNEL, (event, sessionIds: unknown): Record<string, string> => {
    const found: Record<string, string> = {};
    if (!Array.isArray(sessionIds)) return found;
    for (const sessionId of sessionIds.slice(0, 1000)) {
      const id = owned(event, sessionId);
      const message = id === null ? null : options.chats!.firstMessage(id);
      if (id !== null && message !== null) found[id] = message;
    }
    return found;
  });
  ipcMain.handle(OUTSIDE_CHAT_BACK_CHANNEL, (event, sessionId: unknown): OutsideChatActionResult => {
    const id = owned(event, sessionId);
    if (id === null) return { ok: false, message: "This chat is gone." };
    return options.chats!.backToChat(id);
  });
}
