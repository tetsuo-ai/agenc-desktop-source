import type { AgencPreloadApi } from "../../preload/index.js";
import type { OwnerTelegramStatus } from "../../shared/connections.js";

/** Preview is deliberately unable to link a real Telegram account. */
export function connectionsPreviewApi(): Pick<AgencPreloadApi,
  "connectionPower" | "setConnectionPower" |
  "telegramCapabilities" | "telegramStatus" | "telegramConfigure" | "telegramStart" | "telegramStop" | "telegramRevoke" |
  "telegramAgentsList" | "telegramAgentsCreate" | "telegramAgentsUpdate" | "telegramAgentsStart" | "telegramAgentsStop" |
  "telegramAgentsRemove" | "telegramAgentsPairBegin" | "telegramAgentsPairConfirm" | "telegramAgentsPairCancel"> {
  let keepAwake = false;
  const bot = async (): Promise<OwnerTelegramStatus> => ({ configured: false, enabled: false, state: "unconfigured", ownerUserId: null, ownerChatId: null, workspacePath: null, sessionId: null, botUsername: null, error: null, lastUpdateAt: null });
  const noBot = async (): Promise<OwnerTelegramStatus> => { throw new Error("Agent linking requires real Core and secure credential storage."); };
  const noAgent = async (): Promise<never> => { throw new Error("Telegram agent setup requires real Core and secure credential storage."); };
  return {
    telegramCapabilities: async () => ({ available: true, contractVersion: 2, multiAgent: true, providerSelection: true, accountLinking: "local-confirmation", ownerOnly: true, privateChatOnly: true, nativeCredentialStorage: true, approvals: "host-only", commands: ["new", "status", "cancel"] }),
    telegramStatus: bot, telegramConfigure: noBot, telegramStart: noBot, telegramStop: bot, telegramRevoke: bot,
    telegramAgentsList: async () => ({ agents: [] }), telegramAgentsCreate: noAgent, telegramAgentsUpdate: noAgent, telegramAgentsStart: noAgent,
    telegramAgentsStop: noAgent, telegramAgentsRemove: noAgent, telegramAgentsPairBegin: noAgent, telegramAgentsPairConfirm: noAgent, telegramAgentsPairCancel: noAgent,
    connectionPower: async () => ({ keepAwake, active: false, supported: true }),
    setConnectionPower: async value => { keepAwake = value; return { keepAwake, active: false, supported: true }; },
  };
}
