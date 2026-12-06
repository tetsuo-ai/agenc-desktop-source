export type { OwnerTelegramCapabilities, OwnerTelegramConfigureParams, OwnerTelegramStatus } from "../vendor/agenc-sdk/telegram.generated.js";
export type { TelegramAgentStatus, TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentPairing, TelegramAgentPairingResult, TelegramAccountCandidate } from "../vendor/agenc-sdk/telegram.generated.js";

export interface TelegramAgentIdParams { readonly agentId: string }
export interface TelegramAgentConfirmParams extends TelegramAgentIdParams { readonly challengeId: string }
export interface TelegramAgentCancelParams extends TelegramAgentIdParams { readonly challengeId?: string }

export interface ConnectionPowerState {
  readonly keepAwake: boolean;
  readonly active: boolean;
  readonly supported: boolean;
}

/** All actionable errors are stable codes, never backend text or tickets. */
export function connectionErrorMessage(code: string | null): string | null {
  if (!code) return null;
  const messages: Record<string, string> = {
    TELEGRAM_CONFIG_INVALID: "Check the Telegram token, name, folder, provider and model.",
    TELEGRAM_PROVIDER_CHANGED: "The agent provider changed. Refresh the list and start it again.",
    TELEGRAM_PROVIDER_REQUIRED: "Choose a provider and model, save changes, then start the agent.",
    TELEGRAM_PROVIDER_CREDENTIAL_MISSING: "Connect this agent's provider in Settings, then stop and start the agent.",
    TELEGRAM_WORKSPACE_INVALID: "Choose an existing workspace folder for this agent.",
    TELEGRAM_SESSION_CONFIG_INVALID: "Check the provider and model for this agent and update Core if needed.",
    TELEGRAM_SESSION_CREATE_FAILED: "Core could not create the session. Check daemon.log on the host.",
    TELEGRAM_UPGRADE_REQUIRED: "Update Core to manage multiple Telegram agents and link your account securely.",
    TELEGRAM_AGENT_NOT_FOUND: "This Telegram agent is no longer available. Refresh the list.",
    TELEGRAM_AGENT_LIMIT: "Remove an unused Telegram agent before adding another.",
    TELEGRAM_AGENT_DUPLICATE: "This Telegram account is already connected to an agent. Select the existing agent instead.",
    TELEGRAM_DUPLICATE_IDENTITY: "This Telegram account is already connected to an agent. Select the existing agent instead.",
    TELEGRAM_PAIRING_EXPIRED: "This link expired. Create a new link to connect your account.",
    TELEGRAM_PAIRING_INVALID: "This invitation is no longer valid. Create a new link.",
    TELEGRAM_PAIRING_MISSING: "Create a new link before confirming your account.",
    TELEGRAM_PAIRING_NOT_READY: "Open your agent in Telegram, tap Start, then confirm your account here.",
    TELEGRAM_ACCOUNT_NOT_LINKED: "Link and confirm your Telegram account before starting the agent.",
    TELEGRAM_AGENT_BUSY: "This agent is changing state. Wait a moment and try again.",
    TELEGRAM_PAIRING_NOT_PENDING: "This account link is no longer pending. Create a new link and try again.",
    TELEGRAM_TOKEN_INVALID: "Telegram did not accept this token. Copy the current token from BotFather and try again.",
    TELEGRAM_CONFIGURATION_MISMATCH: "The saved connection no longer matches its credential. Replace the Telegram token and link your account again.",
    TELEGRAM_OPERATION_CANCELLED: "The connection change was cancelled.",
    TELEGRAM_OPERATION_FAILED: "The agent could not be updated. Refresh its status and try again.",
    TELEGRAM_COMMAND_FAILED: "The agent could not complete that request. Check its session in AgenC.",
    TELEGRAM_CREDENTIAL_STORAGE_UNAVAILABLE: "Secure credential storage is unavailable. Unlock the system keychain or configure the system credential store; the token was not saved as plain text.",
    TELEGRAM_NOT_CONFIGURED: "Link an agent and choose its account and project first.",
    TELEGRAM_TOKEN_MISSING: "The Telegram token is missing from secure storage. Link the agent again.",
    TELEGRAM_CORE_UNAVAILABLE: "Core could not start the agent session. Reconnect Core and try again.",
    TELEGRAM_CONNECT_FAILED: "Telegram could not connect. Check the token and network.",
    TELEGRAM_POLL_FAILED: "Telegram is temporarily unreachable. The agent is reconnecting.",
    TELEGRAM_STATE_STORAGE_FAILED: "The agent state could not be saved. The connection was stopped to prevent repeated commands.",
    disconnected: "Core is disconnected. Reconnect and try again.",
    busy: "Core is busy. Try again in a moment.",
    network: "The connection server could not be reached. Try again.",
  };
  return messages[code] ?? "The connection could not be completed. Refresh its status and try again.";
}
