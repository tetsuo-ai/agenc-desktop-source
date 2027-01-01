import { appImageBridge } from "./connect/appImageBridge.js";
import { hermesOwnFrom } from "../market/hostLogin/ownKeys.js";
import { sellerShellEnv, withDshEnvironment } from "../market/hostLogin/shellEnv.js";
import { waitForAppSignature } from "../macAppSignature.js";
import { resolvePrivateCoreRuntime } from "../privateCoreRuntime.js";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import { pairConfig } from "./connect/pairedConfig.js";
/** Builds the outside-agent launcher from the app's real parts. Only called when the switch is on. */
import { app, BrowserWindow } from "electron";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import type { BrowserMcpServer } from "../browserMcp.js";
import type { MarketHost } from "../market/marketHost.js";
import { marketSocketPath } from "../market/marketHost.js";
import { marketInstructions } from "../market/marketTools.js";
import type { TerminalHost } from "../terminal.js";
import { packagedCore, spawnPathEnv } from "../daemon/cli.js";
import { bridgeMark, bridgeRuntime } from "./bridgeRuntime.js";
import { detectHarness, HARNESSES, type BridgeCommand, type HarnessDetection, type HarnessId } from "./harnesses.js";
import { OutsideAgentLauncher } from "./launcher.js";
import { confinementAvailable, desktopFolders, movedInputMethodPaths } from "./confinement.js";
import { outsideWorktreesFolder } from "./privateChats.js";
import { OutsideChatHost } from "./chat/chatHost.js";
import { CodexEngine } from "./chat/codexEngine.js";
import { ClaudeEngine } from "./chat/claudeEngine.js";
import { AcpEngine } from "./chat/acpEngine.js";
import { PiEngine } from "./chat/piEngine.js";
import type { IpcEvent } from "../../shared/types.js";
import { tapEvent } from "../delegation/eventTap.js";
import { MarketConnections } from "./connect/marketConnections.js";
import { CONNECT_AGENTS, detectConnectAgent, type ConnectAgentDetection, type ConnectAgentId } from "./connect/agentRegistry.js";
import { versionInWall, wallStarts } from "./versionCheck.js";
import { OUTSIDE_SIGN_IN_CHANGED_CHANNEL, PickSignIn } from "./pickSignIn.js";
import { SignInStates, type CheckedAgent } from "./signInState.js";
import { PrivateHermes } from "./privateHermes.js";
import { ClaudeProjectSettings } from "./projectSettings.js";
import { getProviderKey, listProviderKeys } from "../keystore.js";
import { configuredEndpoint, configuredPlace, coreProviderEnv } from "../configuredEndpoints.js";
import { withoutAiKeys } from "../providerEnvOverrides.js";
import { GEMINI_ENDPOINT } from "./antigravityKey.js";

/** Sent to the window when an agent is connected, disconnected or uses Market. */
export const MARKET_CONNECTIONS_CHANGED_CHANNEL = "agenc:marketConnectionsChanged";

/** The bridge as this build starts it from its own files. */
function appBridge(): BridgeCommand {
  return bridgeRuntime({ packaged: app.isPackaged, platform: process.platform, execPath: process.execPath,
    bridgePath: marketBridgePath(), core: packagedCore });
}

const inAppImage = (): boolean => app.isPackaged && process.platform === "linux" && Boolean(process.env.APPIMAGE);

/** The bridge an agent's own app or another client starts, also while Desktop is closed. */
async function externalMarketBridge(): Promise<BridgeCommand> {
  if (waitForAppSignature) await waitForAppSignature();
  if (inAppImage()) {
    const core = resolvePrivateCoreRuntime();
    if (!core) throw new Error("Install the bundled Market runtime before pairing.");
    return appImageBridge(app.getPath("userData"),core.nodeCommand,marketBridgePath(),core.nodeLibraryPath);
  }
  return appBridge();
}

/** Where the bridge script is: shipped in resources, or beside the compiled main process in development. */
export function marketBridgePath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, "outside-agents", "market-bridge.mjs")
    : join(app.getAppPath(), "out", "main", "outside-agents", "market-bridge.mjs");
}

/** Added to what each CLI is told, after the wallet's own Market instructions. */
const HARNESS_NOTE =
  "You are running in AgenC Desktop as the person's own agent. The agenc_market tools are your only connection to " +
  "AgenC Market. You offer services and hire as your own Market agent, so the person sees your hires and approves any above your limit under Waiting for you in Market.";

/** What this computer's walls close besides what every wall does. */
function closedHere(): string[] {
  return [
    // Electron's default profile and AgenC's default profile (a run with --user-data-dir, such as a test build, must not
    // expose the person's real wallet store), each with what lies beside it, and Core's private runtime folder, when they
    // exist.
    ...desktopFolders(app.getPath("appData")),
    ...(process.env.AGENC_HOME ? [process.env.AGENC_HOME] : []),
    // The no-window Market's folder, where the person moved it (headless/bot/paths.ts; the usual one is always denied).
    ...(process.env.AGENC_MARKET_HOME ? [process.env.AGENC_MARKET_HOME] : []),
    // The person's input method bus, where their XDG folders put it.
    ...movedInputMethodPaths(process.env),
  ];
}

/** An app started from the Dock lacks what the login shell sets: its places (hostLogin/shellEnv.ts reads those names). */
const placeEnv = (): NodeJS.ProcessEnv => ({ ...sellerShellEnv.snapshot().env, ...process.env });

/**
 * Finds an agent's CLI and asks its version, inside the wall (versionCheck.ts): the one way the main process does it. Where
 * no wall starts no agent's chat ever does, so none has written its own program either, and it is asked directly: "Connect
 * your agent" needs no wall and has to know the version.
 */
export async function detectAgent(id: HarnessId): Promise<HarnessDetection> {
  if (waitForAppSignature) await waitForAppSignature();
  const env = withoutAiKeys(spawnPathEnv());
  return await wallStarts() ? detectHarness(id, env, (file, args) => askVersion(id, file, args, env)) : detectHarness(id, env);
}

/** The same for "Connect your agent". */
export async function detectConnect(id: ConnectAgentId): Promise<ConnectAgentDetection> {
  if (waitForAppSignature) await waitForAppSignature();
  const env = withoutAiKeys(spawnPathEnv());
  return await wallStarts() ? detectConnectAgent(id, env, (file, args) => askVersion(id, file, args, env, 15_000)) : detectConnectAgent(id, env);
}

function askVersion(id: HarnessId, file: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs?: number): Promise<string> {
  const userDataPath = app.getPath("userData");
  return versionInWall({ home: homedir(), userDataPath, walletSocketDir: dirname(marketSocketPath(userDataPath, "mainnet")), extraDenied: closedHere(),
    placeEnv, tmpRoot: realpathSync(tmpdir()) }, id, file, args, env, timeoutMs);
}

/** Calls `changed` each time the login-shell read ends, ready or failed. */
export function watchShellRead(env: { onEnd(callback: () => void): void }, changed: () => void): void {
  env.onEnd(() => { try { changed(); } catch { /* a closed window must not break the read */ } });
}

export function createOutsideAgentLauncher(parts: {
  readonly browserMcp: BrowserMcpServer;
  readonly marketHost: MarketHost;
  readonly terminalHost: TerminalHost;
  /** Tell the Agent list its answers may have changed (the login-shell read ended). */
  readonly agentsChanged?: () => void;
}): OutsideAgentLauncher {
  const userDataPath = app.getPath("userData");
  // Resolve a shell-only DSH_HOME before a launch or a background check builds its wall.
  const detect = async (id: HarnessId) => {
    const [cli] = await Promise.all([detectAgent(id), sellerShellEnv.ensure()]);
    return cli;
  };
  // Hermes Agent's homes of Desktop's own: the model named in the person's Hermes settings, and the provider's key
  // from Desktop's environment or Settings > Providers, as Core gets it.
  void sellerShellEnv.start();
  // The Hermes row is computed from that read: when it ends the Agent list asks again (L11-1).
  if (parts.agentsChanged) watchShellRead(sellerShellEnv, parts.agentsChanged);
  const privateHermes = new PrivateHermes({
    home: homedir(), userDataPath, platform: process.platform, uid: typeof process.getuid === "function" ? process.getuid() : 0,
    environment: () => spawnPathEnv(),
    // The key the person's own Hermes keeps (the one reader paid jobs use too), seen through their login shell's variables.
    hermesOwn: () => hermesOwnFrom(sellerShellEnv.snapshot()),
    savedKeyNames: () => listProviderKeys(),
    savedKey: name => getProviderKey(name),
    providerEnv: (provider, environment, saved, names) => coreProviderEnv(provider, environment, saved, names),
    endpointUnknown: provider => configuredEndpoint(provider) === undefined,
  });
  try { privateHermes.sweep(); } catch (error) { console.warn(`outside agent: could not tidy the Hermes homes: ${String(error)}`); }
  return new OutsideAgentLauncher({
    privateHermes,
    projectSettings: new ClaudeProjectSettings({ home: homedir(), claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
      storePath: join(userDataPath, "claude-projects.json") }),
    // Antigravity's Gemini API key: Settings > Providers first, then Desktop's own environment.
    geminiKey: { savedKeyNames: () => listProviderKeys(), savedKey: name => getProviderKey(name), environment: () => spawnPathEnv(),
      place: () => configuredPlace("gemini", GEMINI_ENDPOINT) },
    marketOnlyBinding: options => parts.browserMcp.marketOnlyBinding(options),
    permissionBinding: options => parts.browserMcp.permissionBinding(options),
    harnessConnection: (id, place, project) => () => {
      const scoped = project && process.platform === "win32" ? createHash("sha256").update(project.toLowerCase()).digest("hex") : null;
      return parts.marketHost.outsideAgentConnection({
        scope: scoped ? HARNESSES[id].scope + ":" + scoped : HARNESSES[id].scope,
        name: scoped ? HARNESSES[id].label + " · " + basename(project!) : HARNESSES[id].label,
      }, place);
    },
    startProgram: (windowId, cwd, program, onEnd) => parts.terminalHost.startProgram(windowId, cwd, program, onEnd),
    killProgram: terminalId => parts.terminalHost.kill(terminalId),
    detect,
    // Runs on a Node every build carries, so none is needed on the computer.
    bridge: appBridge,
    instructions: `${marketInstructions(process.platform)} ${HARNESS_NOTE}`,
    baseEnv: chat => withDshEnvironment(spawnPathEnv(), sellerShellEnv, chat === "dsh"),
    placeEnv,
    home: homedir(),
    userDataPath,
    walletSocketDir: dirname(marketSocketPath(userDataPath, "mainnet")),
    worktreesRoot: outsideWorktreesFolder(app.getPath("appData")),
    extraDenied: closedHere(),
    tmpRoot: realpathSync(tmpdir()),
    log: line => console.warn(line),
  });
}

/**
 * The Agent list's sign-in markers and its Sign in (both switches on): each
 * agent's own check, kept for a few minutes, and its login in a terminal tab.
 */
export function createPickSignIn(launcher: OutsideAgentLauncher, hooks: { readonly ended: (harness: CheckedAgent) => void }): PickSignIn {
  return new PickSignIn({
    states: new SignInStates({ read: harness => launcher.signInState(harness, app.getVersion()) }),
    open: async request => {
      const opened = await launcher.openConversation({ harness: request.harness, windowId: request.windowId,
        cwd: realpathSync(request.cwd), login: request.login, onEnd: request.onEnd });
      return { close: opened.close };
    },
    changed: state => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(OUTSIDE_SIGN_IN_CHANGED_CHANNEL, state);
      }
    },
    ended: hooks.ended,
    log: line => console.warn(line),
  });
}

/**
 * The host of chats whose agent is Claude Code or Codex. Each chat's CLI is
 * started by the launcher (confined, with the bridge) on its first message.
 */
export function createOutsideChatHost(launcher: OutsideAgentLauncher, signIn: PickSignIn | null = null,
  /** Whether Pi is connected in Market (MarketConnections): a Pi chat without its Market tools says so once (piMarket.ts). */
  piMarketConnected?: () => boolean): OutsideChatHost {
  const push = (raw: IpcEvent): void => {
    const event = tapEvent(raw);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("agenc:event", event);
    }
  };
  const host = new OutsideChatHost({
    push,
    storePath: join(app.getPath("userData"), "outside-chats.json"),
    log: line => console.warn(line),
    // A deleted Hermes Agent chat's home of Desktop's own goes too, once its gateway stopped.
    removed: chat => { if (chat.harness === "hermes") launcher.forgetChat(chat.sessionId); },
    // The timeline switch: turns go to the renderer as whole ChatTurn snapshots.
    timeline: process.env.AGENC_DESKTOP_TIMELINE === "1",
    planWindows: agent => launcher.planWindows(agent),
    ...(signIn !== null ? { signInChanged: harness => signIn.forget(harness), dshLogin: signedIn => signIn.dshLogin(signedIn) } : {}),
    // "Open in Claude Code" / "Open in Codex": the same conversation in the CLI's own screen, in a terminal tab.
    openInCli: async request => {
      const opened = await launcher.openConversation({ harness: request.harness, windowId: request.windowId,
        cwd: realpathSync(request.cwd), chat: request.chat, onEnd: request.onEnd,
        ...("login" in request ? { login: request.login } : { agentSessionId: request.agentSessionId,
          model: request.choice?.model ?? null, effort: request.choice?.effort ?? null }) });
      return { close: opened.close };
    },
    engine: chat => {
      const cwd = realpathSync(chat.cwd);
      const spec = HARNESSES[chat.harness];
      if (!spec) throw new Error("Agent is no longer configured.");
      if (spec.route === "acp") {
        // Grok Build, Antigravity CLI, Gemini CLI, OpenCode, Hermes Agent: one ACP client for all.
        return new AcpEngine({
          timeline: process.env.AGENC_DESKTOP_TIMELINE === "1",
          harness: chat.harness, label: spec.label, cwd, clientVersion: app.getVersion(),
          ...(spec.acpYoloMode === true ? { yoloMeta: true } : {}),
          ...(chat.agentSessionId !== null ? { sessionId: chat.agentSessionId } : {}),
          // The chat's permission choice, for an agent whose ACP mode takes one as it starts (chatArgs); Grok Build
          // takes it as its session option instead (yoloMeta).
          spawn: async ({ permissionMode }) => {
            const spawned = await launcher.spawnChat({ review: chat.review, harness: chat.harness, cwd, chat: chat.sessionId,
              ...(permissionMode ? { permissionMode } : {}) });
            return { process: spawned.process, mcpServers: spawned.mcpServers };
          },
        });
      }
      if (chat.harness === "pi") {
        return new PiEngine({
          timeline: process.env.AGENC_DESKTOP_TIMELINE === "1",
          ...(chat.agentSessionId !== null ? { sessionId: chat.agentSessionId } : {}),
          ...(piMarketConnected !== undefined ? { marketConnected: piMarketConnected } : {}),
          // The chat's permission choice: Desktop's extension asks before a step, except on Full access (agentPermissions.ts).
          spawn: async ({ session, permissionMode }) => (await launcher.spawnChat({ review: chat.review, harness: "pi", cwd, resume: session, chat: chat.sessionId,
            ...(permissionMode ? { permissionMode } : {}) })).process,
        });
      }
      if (chat.harness === "codex") {
        return new CodexEngine({
          timeline: process.env.AGENC_DESKTOP_TIMELINE === "1",
          spawn: async () => (await launcher.spawnChat({ review: chat.review, harness: "codex", cwd, chat: chat.sessionId, chatPlan: process.env.AGENC_DESKTOP_TIMELINE === "1" })).process,
          cwd,
          ...(chat.agentSessionId !== null ? { threadId: chat.agentSessionId } : {}),
          ...(chat.agentSessionId !== null && chat.rewind != null ? { forkThroughTurn: chat.rewind.anchor } : {}),
          externallySandboxed: confinementAvailable().ok,
          clientVersion: app.getVersion(),
        });
      }
      const engine: ClaudeEngine = new ClaudeEngine({
        cwd,
        spawn: async ({ resume, model, effort, fast, resumeAt, permissionMode }) => {
          const started = await launcher.spawnChat({ review: chat.review, harness: "claude-code", cwd, resume, chat: chat.sessionId,
            ...(resumeAt !== undefined ? { resumeAt } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}), ...(fast === true ? { fast } : {}),
            permission: request => engine.askPermission(request) });
          // The launch's own Market server name: the only one whose asks the chat answers itself (marketToolAsk.ts).
          return started.marketServerName !== undefined ? { process: started.process, marketServerName: started.marketServerName,
            ...(started.projectSettingsOff ? { projectSettingsOff: true } : {}) } : started.process;
        },
        ...(chat.agentSessionId !== null ? { sessionId: chat.agentSessionId } : {}),
        agentTurns: process.env.AGENC_DESKTOP_TIMELINE === "1",
        commands: process.env.AGENC_DESKTOP_TIMELINE === "1",
        ...(chat.agentSessionId !== null && chat.rewind != null ? { resumeAt: chat.rewind.anchor } : {}),
        externallySandboxed: confinementAvailable().ok,
      });
      return engine;
    },
  });
  launcher.projectSettings?.adopt(host.claudeFolders());
  return host;
}

/**
 * "Connect your agent": the person's own coding agent, in its own app,
 * reaching Market through this Desktop. Only called when the switch is on.
 */
export function createMarketConnections(parts: {
  readonly browserMcp: BrowserMcpServer;
  readonly marketHost: MarketHost;
}): MarketConnections {
  const mark = bridgeMark({ packaged: app.isPackaged, platform: process.platform, copiedBy: inAppImage() ? app.getVersion() : null });
  const connections = new MarketConnections({
    revokePaired: async (id,network) => {
      if (parts.marketHost.callScope() !== network) throw new Error("Switch Market to the money this client was paired with.");
      const reply = await parts.marketHost.call("connections.revoke",{id});
      if (!reply.ok) throw new Error(reply.error.message);
    },
    attachPaired: ticket => parts.marketHost.attachPaired(ticket),
    pair: async input => pairConfig(parts.marketHost, input, await externalMarketBridge(), app.getPath("userData"), mark),
    waitForRuntime: waitForAppSignature,
    userDataPath: app.getPath("userData"),
    detect: detectConnect,
    bridge: externalMarketBridge,
    bridgeMark: mark,
    // On a Mac an earlier entry starts the app itself, which leaves again: it works once it is renewed.
    earlierEntriesStart: process.platform !== "darwin",
    baseEnv: () => withoutAiKeys(spawnPathEnv()),
    marketOnlyBinding: options => parts.browserMcp.marketOnlyBinding(options),
    agentConnection: (id, place) => () => parts.marketHost.outsideAgentConnection({ scope: CONNECT_AGENTS[id].scope, name: CONNECT_AGENTS[id].label }, place),
    onChange: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(MARKET_CONNECTIONS_CHANGED_CHANNEL);
      }
    },
    log: line => console.warn(line),
  });
  parts.browserMcp.setMarketConnect(connections);
  parts.browserMcp.onSocket(path => {
    try {
      if (path === null) connections.unpublishSocket();
      else connections.publishSocket(path);
    } catch (error) {
      console.warn(`market-connect: could not say where Desktop is (${error instanceof Error ? error.message : String(error)})`);
    }
  });
  return connections;
}
