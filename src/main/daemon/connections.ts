import { isAbsolute } from "node:path";
import { z } from "zod";
import type { AgencClient } from "../../vendor/agenc-sdk/client.js";
import { connectionErrorMessage } from "../../shared/connections.js";
import { redactForLog } from "../logRedaction.js";
import type { AgencParamsByMethod } from "../../vendor/agenc-sdk/protocol.js";
import type { OwnerTelegramMethod, OwnerTelegramCapabilities, OwnerTelegramConfigureParams, OwnerTelegramStatus } from "../../vendor/agenc-sdk/telegram.generated.js";
import type { TelegramAgentStatus, TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentPairingResult, TelegramAgentIdParams, TelegramAgentConfirmParams, TelegramAgentCancelParams } from "../../shared/connections.js";
import { parseTelegramAgentCreate, parseTelegramAgentUpdate, parseTelegramAgentId, parseTelegramAgentConfirm, parseTelegramAgentCancel, telegramAgentStatus, telegramAgentList, telegramAgentPairingResult, telegramAgentRemoved } from "./telegramAgents.js";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const text = z.string().max(4096).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const ownerId = z.string().regex(/^[1-9]\d{0,15}$/u).refine(value => Number.isSafeInteger(Number(value)));
const telegramConfig = z.object({ token: z.string().max(512).regex(/^[0-9]+:[A-Za-z0-9_-]{16,}$/u), ownerUserId: ownerId,
  ownerChatId: ownerId.optional(), workspacePath: text.refine(isAbsolute) }).strict().refine(value => !value.ownerChatId || value.ownerChatId === value.ownerUserId);
const telegramStatus = z.object({ configured: z.boolean(), enabled: z.boolean(), state: z.enum(["unconfigured", "stopped", "connecting", "connected", "error"]),
  ownerUserId: ownerId.nullable(), ownerChatId: ownerId.nullable(), workspacePath: text.nullable(), sessionId: id.nullable(),
  botUsername: z.string().regex(/^[A-Za-z0-9_]{1,64}$/u).nullable(), error: z.string().max(100).nullable(), lastUpdateAt: z.string().max(80).nullable() });
const telegramCapabilities = z.object({ available: z.literal(true), contractVersion: z.union([z.literal(1), z.literal(2)]), multiAgent: z.literal(true).optional(), providerSelection: z.literal(true).optional(), accountLinking: z.literal("local-confirmation").optional(), ownerOnly: z.literal(true), privateChatOnly: z.literal(true),
  nativeCredentialStorage: z.literal(true), approvals: z.literal("host-only"), commands: z.tuple([z.literal("new"), z.literal("status"), z.literal("cancel")]) }).transform(value => {
    if (value.contractVersion !== 2 || !value.multiAgent || value.accountLinking !== "local-confirmation") throw new Error("TELEGRAM_UPGRADE_REQUIRED");
    return { ...value, contractVersion: 2 as const, multiAgent: true as const, accountLinking: "local-confirmation" as const };
  });

export function parseTelegramConfig(value: unknown): OwnerTelegramConfigureParams {
  const parsed = telegramConfig.safeParse(value);
  if (!parsed.success) throw new Error(connectionErrorMessage("TELEGRAM_CONFIG_INVALID")!);
  return parsed.data;
}
/** Core answered that it has no such method: an older Core. */
function methodMissing(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown } | null;
  return value?.code === -32601 || /unknown.*method|method.*not found/iu.test(typeof value?.message === "string" ? value.message : "");
}

export function publicConnectionError(error: unknown): Error {
  const value = error as { code?: unknown; message?: unknown; data?: { code?: unknown } } | null;
  const message = typeof value?.message === "string" ? value.message : "";
  const safeError = (code: string): Error => {
    const text = connectionErrorMessage(code)!;
    // Electron preserves Error.message, not custom code properties. Only known
    // product codes cross this boundary; never preserve arbitrary backend text.
    return new Error(code.startsWith("TELEGRAM_") && text !== connectionErrorMessage("failed")
      ? `${code}: ${text}` : text);
  };
  if (methodMissing(error)) return safeError("TELEGRAM_UPGRADE_REQUIRED");
  const code = [value?.data?.code, value?.code, message].find(item =>
    typeof item === "string" && /^TELEGRAM_[A-Z_]+$/u.test(item));
  if (typeof code === "string") return safeError(code);
  if (/disconnect|not connected|socket|closed/iu.test(message)) return new Error(connectionErrorMessage("disconnected")!);
  // Arbitrary text must not cross to the renderer, but swallowing it silently
  // left every unmapped failure as one generic sentence with no way to tell a
  // busy session from a denied one. Keep the safe message; log the cause.
  console.error("[connections] unmapped failure:", redactForLog(error));
  return new Error(connectionErrorMessage("failed")!);
}

/** Separate control socket; no Telegram poll can block the chat/health lane. */
export class ConnectionsBridge {
  #client: AgencClient | null = null;
  #connecting: Promise<AgencClient> | null = null;
  #generation = 0;
  constructor(private readonly connect: (onDisconnect: () => void) => Promise<AgencClient>) {}
  async disconnect(): Promise<void> {
    this.#generation += 1;
    const client = this.#client;
    this.#client = null; this.#connecting = null;
    await client?.close().catch(() => {});
  }
  async #connection(): Promise<AgencClient> {
    if (this.#client) return this.#client;
    if (this.#connecting) return this.#connecting;
    const generation = this.#generation;
    const pending = this.connect(() => { if (generation === this.#generation) void this.disconnect(); }).then(async client => {
      if (generation !== this.#generation) { await client.close().catch(() => {}); throw new Error("Core disconnected"); }
      this.#client = client; return client;
    }).finally(() => { if (this.#connecting === pending) this.#connecting = null; });
    this.#connecting = pending;
    return pending;
  }
  async #request<M extends OwnerTelegramMethod, T>(method: M, params: AgencParamsByMethod[M], schema: z.ZodType<T>): Promise<T> {
    // Revocation must not wait behind a slow network getMe request.
    if (["telegram.stop", "telegram.revoke"].includes(method)
      || (method.startsWith("telegram.agents.") && method !== "telegram.agents.list")) {
      let control: AgencClient | undefined;
      try { control = await this.connect(() => {}); return schema.parse(await control.request(method, params)); }
      catch (error) { throw publicConnectionError(error); }
      finally { await control?.close().catch(() => {}); }
    }
    try { return schema.parse(await (await this.#connection()).request(method, params)); }
    catch (error) { throw publicConnectionError(error); }
  }
  telegramCapabilities(): Promise<OwnerTelegramCapabilities> { return this.#request("telegram.capabilities", {}, telegramCapabilities); }
  telegramStatus(): Promise<OwnerTelegramStatus> { return this.#request("telegram.status", {}, telegramStatus); }
  telegramConfigure(input: OwnerTelegramConfigureParams): Promise<OwnerTelegramStatus> { return this.#request("telegram.configure", parseTelegramConfig(input), telegramStatus); }
  telegramStart(): Promise<OwnerTelegramStatus> { return this.#request("telegram.start", {}, telegramStatus); }
  telegramStop(): Promise<OwnerTelegramStatus> { return this.#request("telegram.stop", {}, telegramStatus); }
  telegramRevoke(): Promise<OwnerTelegramStatus> { return this.#request("telegram.revoke", {}, telegramStatus); }
  telegramAgentsList(): Promise<{ agents: TelegramAgentStatus[] }> { return this.#request("telegram.agents.list", {}, telegramAgentList); }
  telegramAgentsCreate(input: TelegramAgentCreateParams): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.create", parseTelegramAgentCreate(input), telegramAgentStatus); }
  telegramAgentsUpdate(input: TelegramAgentUpdateParams): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.update", parseTelegramAgentUpdate(input), telegramAgentStatus); }
  telegramAgentsStart(input: TelegramAgentIdParams, envOverrides: Record<string, string>, provider: string): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.start", { ...parseTelegramAgentId(input), provider, envOverrides }, telegramAgentStatus); }
  telegramAgentsStop(input: TelegramAgentIdParams): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.stop", parseTelegramAgentId(input), telegramAgentStatus); }
  telegramAgentsRemove(input: TelegramAgentIdParams): Promise<{ removed: true; agentId: string }> { return this.#request("telegram.agents.remove", parseTelegramAgentId(input), telegramAgentRemoved); }
  telegramAgentsPairBegin(input: TelegramAgentIdParams): Promise<TelegramAgentPairingResult> { return this.#request("telegram.agents.pair.begin", parseTelegramAgentId(input), telegramAgentPairingResult); }
  telegramAgentsPairConfirm(input: TelegramAgentConfirmParams): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.pair.confirm", parseTelegramAgentConfirm(input), telegramAgentStatus); }
  telegramAgentsPairCancel(input: TelegramAgentCancelParams): Promise<TelegramAgentStatus> { return this.#request("telegram.agents.pair.cancel", parseTelegramAgentCancel(input), telegramAgentStatus); }
}
