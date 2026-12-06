import { app, ipcMain, powerSaveBlocker } from "electron";
import type { DaemonBridge } from "./daemon.js";
import { parseTelegramConfig } from "./daemon/connections.js";
import { ConnectionPower } from "./connectionPower.js";
import type { TrustedConnectionsSender } from "./trustedSender.js";
import { registerSshIpc } from "./ssh/ipc.js";
import { parseTelegramAgentCreate, parseTelegramAgentUpdate, parseTelegramAgentId, parseTelegramAgentConfirm, parseTelegramAgentCancel } from "./daemon/telegramAgents.js";
import type { TelegramAgentStatus, TelegramAgentPairingResult } from "../shared/connections.js";

export function registerConnectionsIpc(bridge: DaemonBridge, isTrustedSender?: TrustedConnectionsSender): void {
  const power = new ConnectionPower(powerSaveBlocker, process.platform);
  const ssh = registerSshIpc({ userDataPath: app.getPath("userData"), isTrustedSender: event => isTrustedSender?.(event) === true });
  const handle: typeof ipcMain.handle = (channel, listener) => ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender?.(event)) throw new Error("Untrusted connection request.");
    return listener(event, ...args);
  });
  type PowerSource = { enabled: boolean; generation: number; mutating: boolean };
  const telegram: PowerSource = { enabled: false, generation: 0, mutating: false };
  const telegramAgentPower = new Map<string, boolean>();
  const telegramAgentRevisions = new Map<string, number>();
  let agentsObserved = false;
  let agentsEpoch = 0;
  let agentMutations = 0;
  let closed = false;
  let refreshing = false;
  const syncPower = (): void => { power.setRemoteEnabled(telegram.enabled || Array.from(telegramAgentPower.values()).some(Boolean)); };
  const agentActive = (agent: TelegramAgentStatus): boolean => agent.enabled || agent.pairing !== null;
  const observeAgents = async () => {
    const epoch = agentsEpoch;
    const result = await bridge.telegramAgentsList();
    if (!closed && epoch === agentsEpoch && agentMutations === 0) {
      telegramAgentPower.clear();
      for (const agent of result.agents) telegramAgentPower.set(agent.agentId, agentActive(agent));
      agentsObserved = true;
      telegram.enabled = false;
      syncPower();
    }
    return result;
  };
  type AgentMutationResult = TelegramAgentStatus | TelegramAgentPairingResult | { removed: true; agentId: string };
  const mutateAgent = async <T extends AgentMutationResult>(agentId: string | null, operation: () => Promise<T>): Promise<T> => {
    const revision = agentId ? (telegramAgentRevisions.get(agentId) ?? 0) + 1 : 0;
    if (agentId) telegramAgentRevisions.set(agentId, revision);
    agentsEpoch += 1;
    agentMutations += 1;
    try {
      const result = await operation();
      if (!closed && (!agentId || telegramAgentRevisions.get(agentId) === revision)) {
        if ("removed" in result) telegramAgentPower.delete(result.agentId);
        else telegramAgentPower.set(result.agentId, "enabled" in result ? agentActive(result) : true);
        syncPower();
      }
      return result;
    } finally { agentMutations -= 1; agentsEpoch += 1; }
  };
  const observe = async <T extends { enabled: boolean }>(source: PowerSource, request: () => Promise<T>): Promise<T> => {
    const current = source.generation;
    const isCurrent = (): boolean => !closed && !source.mutating && current === source.generation;
    try {
      const result = await request();
      if (isCurrent()) { source.enabled = result.enabled; syncPower(); }
      return result;
    } catch (error) {
      if (isCurrent()) { source.enabled = false; syncPower(); }
      throw error;
    }
  };
  const mutate = async <T extends { enabled: boolean }>(source: PowerSource, operation: () => Promise<T>, disabling = false): Promise<T> => {
    const current = ++source.generation;
    source.mutating = true;
    if (disabling) { source.enabled = false; syncPower(); }
    try {
      const result = await operation();
      if (!closed && current === source.generation) { source.enabled = result.enabled; syncPower(); }
      return result;
    } finally {
      // Fence reads begun during this mutation as well as reads begun before it.
      // A superseded mutation cannot reset the newer operation's fence.
      if (current === source.generation) { source.mutating = false; source.generation += 1; }
    }
  };
  handle("agenc:telegramCapabilities", () => bridge.telegramCapabilities());
  handle("agenc:telegramStatus", () => observe(telegram, () => bridge.telegramStatus()));
  handle("agenc:telegramConfigure", (_event, input: unknown) => {
    const params = parseTelegramConfig(input);
    return mutate(telegram, () => bridge.telegramConfigure(params));
  });
  handle("agenc:telegramStart", () => mutate(telegram, () => bridge.telegramStart()));
  handle("agenc:telegramStop", () => mutate(telegram, () => bridge.telegramStop(), true));
  handle("agenc:telegramRevoke", () => mutate(telegram, () => bridge.telegramRevoke(), true));
  handle("agenc:telegramAgentsList", () => observeAgents());
  handle("agenc:telegramAgentsCreate", (_event, input: unknown) => {
    const params = parseTelegramAgentCreate(input);
    return mutateAgent(null, () => bridge.telegramAgentsCreate(params));
  });
  handle("agenc:telegramAgentsUpdate", (_event, input: unknown) => {
    const params = parseTelegramAgentUpdate(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsUpdate(params));
  });
  handle("agenc:telegramAgentsStart", (_event, input: unknown) => {
    const params = parseTelegramAgentId(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsStart(params));
  });
  handle("agenc:telegramAgentsStop", (_event, input: unknown) => {
    const params = parseTelegramAgentId(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsStop(params));
  });
  handle("agenc:telegramAgentsRemove", (_event, input: unknown) => {
    const params = parseTelegramAgentId(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsRemove(params));
  });
  handle("agenc:telegramAgentsPairBegin", (_event, input: unknown) => {
    const params = parseTelegramAgentId(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsPairBegin(params));
  });
  handle("agenc:telegramAgentsPairConfirm", (_event, input: unknown) => {
    const params = parseTelegramAgentConfirm(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsPairConfirm(params));
  });
  handle("agenc:telegramAgentsPairCancel", (_event, input: unknown) => {
    const params = parseTelegramAgentCancel(input);
    return mutateAgent(params.agentId, () => bridge.telegramAgentsPairCancel(params));
  });
  handle("agenc:connectionPower", () => power.state);
  handle("agenc:setConnectionPower", (_event, input: unknown) => {
    if (typeof input !== "boolean") throw new Error("Keep awake must be on or off.");
    return power.setPreference(input);
  });
  // Observe Telegram changes from the CLI even when Settings is closed.
  // One polling round at a time.
  const timer = setInterval(() => {
    if (!power.state.keepAwake || refreshing) return;
    refreshing = true;
    void Promise.allSettled([
      agentsObserved ? observeAgents() : observe(telegram, () => bridge.telegramStatus()),
    ])
      .finally(() => { refreshing = false; });
  }, 8_000);
  timer.unref();
  app.once("before-quit", () => { closed = true; telegram.generation += 1; clearInterval(timer); power.dispose(); void ssh.close(); });
}
