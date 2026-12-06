import { isAbsolute } from "node:path";
import { z } from "zod";
import type { TelegramAgentCreateParams, TelegramAgentUpdateParams, TelegramAgentIdParams, TelegramAgentConfirmParams, TelegramAgentCancelParams } from "../../shared/connections.js";
import { connectionErrorMessage } from "../../shared/connections.js";

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/u);
const singleLine = z.string().max(4096).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const name = singleLine.trim().min(1).max(100);
const token = z.string().max(512).regex(/^[0-9]+:[A-Za-z0-9_-]{16,}$/u);
const workspacePath = singleLine.refine(isAbsolute);
const instructions = z.string().max(16_000).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const provider = z.string().min(1).max(64).regex(/^[a-z0-9-]+$/u);
const model = singleLine.trim().min(1).max(256);
const ownerId = z.string().regex(/^[1-9]\d{0,15}$/u).refine(value => Number.isSafeInteger(Number(value)));
const username = z.string().regex(/^[A-Za-z0-9_]{1,64}$/u);
const timestamp = z.string().datetime({ offset: true });

/** This is a Telegram account-link challenge, never a service token or arbitrary URL. */
export const telegramPairUrl = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "t.me" && !url.port && !url.username && !url.password && !url.hash
      && /^\/[A-Za-z0-9_]{1,64}$/u.test(url.pathname)
      && Array.from(url.searchParams.keys()).length === 1
      && /^[A-Za-z0-9_-]{16,64}$/u.test(url.searchParams.get("start") ?? "");
  } catch { return false; }
});
const qrDataUrl = z.string().max(200_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u);
const candidate = z.object({ userId: ownerId, username: username.nullable(), displayName: singleLine.max(256) });
const pairing = z.object({ challengeId: id, url: telegramPairUrl, qrDataUrl, expiresAt: timestamp, candidate: candidate.nullable() });
export const telegramAgentStatus = z.object({
  agentId: id, name, instructions, workspacePath, provider: provider.optional(), model: model.optional(), username: username.nullable(), ownerUserId: ownerId.nullable(), ownerUsername: username.nullable(),
  enabled: z.boolean(), state: z.enum(["unlinked", "linking", "awaiting_confirmation", "stopped", "connecting", "running", "error"]),
  sessionId: id.nullable(), error: z.string().max(100).regex(/^TELEGRAM_[A-Z_]+$/u).nullable(), lastUpdateAt: timestamp.nullable(), pairing: pairing.nullable(),
});
export const telegramAgentList = z.object({ agents: z.array(telegramAgentStatus).max(100) });
export const telegramAgentPairingResult = z.object({ agentId: id, challengeId: id, url: telegramPairUrl, qrDataUrl, expiresAt: timestamp });
export const telegramAgentRemoved = z.object({ agentId: id, removed: z.literal(true) });
const create = z.object({ name, token, workspacePath, provider: provider.optional(), model: model.optional(), instructions: instructions.optional() }).strict();
const update = z.object({ agentId: id, provider: provider.optional(), model: model.optional(), name: name.optional(), token: token.optional(), workspacePath: workspacePath.optional(), instructions: instructions.optional() }).strict()
  .refine(value => Object.keys(value).length > 1);
const identity = z.object({ agentId: id }).strict();
const confirmation = z.object({ agentId: id, challengeId: id }).strict();
const cancellation = z.object({ agentId: id, challengeId: id.optional() }).strict();
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`TELEGRAM_CONFIG_INVALID: ${connectionErrorMessage("TELEGRAM_CONFIG_INVALID")!}`);
  return result.data;
}
export const parseTelegramAgentCreate = (value: unknown): TelegramAgentCreateParams => parse(create, value);
export const parseTelegramAgentUpdate = (value: unknown): TelegramAgentUpdateParams => parse(update, value);
export const parseTelegramAgentId = (value: unknown): TelegramAgentIdParams => parse(identity, value);
export const parseTelegramAgentConfirm = (value: unknown): TelegramAgentConfirmParams => parse(confirmation, value);
export const parseTelegramAgentCancel = (value: unknown): TelegramAgentCancelParams => parse(cancellation, value);
