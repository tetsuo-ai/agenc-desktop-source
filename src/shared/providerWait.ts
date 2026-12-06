/** Core can back off for half an hour. Give the person control after one short retry window. */
export const PROVIDER_WAIT_LIMIT_MS = 45_000;

export interface ProviderWait {
  readonly provider: string;
  readonly retryAt?: number;
  readonly pauseAt?: number;
  readonly model?: string;
  readonly limited?: boolean;
  readonly capped?: boolean;
  readonly stopFailed?: boolean;
}

/** "Model Not Exist" is DeepSeek's own answer for an unknown model. */
export function modelRefused(message: string): boolean {
  return /model[_ -](?:not[_ -]found|unavailable|unsupported|not[_ -]supported)|(?:unknown|invalid|unsupported|unrecognized) model|model.{0,80}(?:does not exist|is not supported|not available|access denied)|\bmodel not exist\b/i.test(message);
}

export function providerMadeProgress(type: string): boolean {
  return ["text", "text_delta", "message_committed", "reasoning", "tool_call", "context_usage", "turn_usage", "stream_failed"].includes(type);
}
