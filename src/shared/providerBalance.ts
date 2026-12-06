/** Provider-reported funds only. Never substitute AgenC's estimated session spend. */
export type ProviderBalanceKind = "account_balance" | "key_allowance" | "unavailable" | "not_applicable";
export type ProviderBalanceCurrency = "USD" | "CNY" | "DIEM";
export type ProviderBalanceError = "authentication" | "rate_limited" | "timeout" | "network" | "invalid_response" | "secure_storage" | "custom_endpoint";

export interface ProviderBalanceCapability {
  readonly providerId: string;
  readonly kind: ProviderBalanceKind;
  readonly refreshSupported: boolean;
  readonly billingUrl: string | null;
  readonly docsUrl: string | null;
  readonly note: string;
}

export interface ProviderBalanceAmount {
  readonly currency: ProviderBalanceCurrency;
  readonly available: number;
  readonly granted?: number;
  readonly cash?: number;
  readonly limit?: number;
}

export interface ProviderBalanceSnapshot extends ProviderBalanceCapability {
  readonly status: "available" | "unavailable" | "missing_key" | "error";
  /** Epoch milliseconds of this explicit check, or null when no check was made. */
  readonly checkedAt: number | null;
  readonly balances: readonly ProviderBalanceAmount[];
  /** Fixed application copy, never a remote error or a credential-derived string. */
  readonly message: string;
  readonly errorCode?: ProviderBalanceError;
}

const unavailable = "Balance lookup with the inference API key is not available in AgenC. Check the provider's billing page.";
const management = "Billing data requires separate administrative permissions. Your inference API key is not used to request it.";
const entries: Readonly<Record<string, Omit<ProviderBalanceCapability, "providerId" | "refreshSupported">>> = {
  openrouter: { kind: "key_allowance", billingUrl: "https://openrouter.ai/settings/credits", docsUrl: "https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key", note: "Remaining API-key spending allowance, not your OpenRouter account balance. Account credits require a management key." },
  deepseek: { kind: "account_balance", billingUrl: "https://platform.deepseek.com/", docsUrl: "https://api-docs.deepseek.com/api/get-user-balance/", note: "Account balance reported by DeepSeek, including unexpired grants and purchased credits." },
  kimi: { kind: "account_balance", billingUrl: "https://platform.kimi.ai/", docsUrl: "https://platform.kimi.ai/docs/api/balance", note: "Global Kimi account balance in USD. Mainland China keys use a separate platform and are not tried here." },
  openai: { kind: "unavailable", billingUrl: "https://platform.openai.com/settings/organization/billing/overview", docsUrl: "https://platform.openai.com/docs/api-reference/usage", note: management },
  anthropic: { kind: "unavailable", billingUrl: "https://console.anthropic.com/settings/billing", docsUrl: "https://platform.claude.com/docs/en/manage-claude/usage-cost-api", note: management },
  grok: { kind: "unavailable", billingUrl: "https://console.x.ai/", docsUrl: "https://docs.x.ai/developers/rest-api-reference/management", note: "xAI balance queries require a separate management key and team ID. Inference keys and X sign-in do not provide that access." },
  gemini: { kind: "unavailable", billingUrl: "https://aistudio.google.com/", docsUrl: "https://ai.google.dev/gemini-api/docs/billing", note: unavailable },
  meta: { kind: "unavailable", billingUrl: "https://ai.developer.meta.com/", docsUrl: "https://ai.developer.meta.com/docs/overview/", note: "A public Meta Model API balance endpoint has not been verified. Check your account in Meta's developer portal." },
  qwen: { kind: "unavailable", billingUrl: "https://modelstudio.console.alibabacloud.com/", docsUrl: "https://www.alibabacloud.com/help/en/user-center/bill-view", note: "Alibaba Cloud billing queries require AccessKey/RAM billing permissions, not your Qwen inference key." },
  "qwen-token-plan": { kind: "unavailable", billingUrl: "https://modelstudio.console.alibabacloud.com/", docsUrl: "https://www.alibabacloud.com/help/en/model-studio/token-plan-overview", note: "Token Plan quota is separate from Pay-As-You-Go account balance. Check the plan's remaining Credits in the provider console." },
  cerebras: { kind: "unavailable", billingUrl: "https://cloud.cerebras.ai/", docsUrl: "https://inference-docs.cerebras.ai/console/account-billing", note: unavailable },
  zai: { kind: "unavailable", billingUrl: "https://z.ai/manage-apikey/billing", docsUrl: "https://docs.z.ai/help/faq", note: unavailable },
  "zai-coding-plan": { kind: "unavailable", billingUrl: "https://z.ai/manage-apikey/billing", docsUrl: "https://docs.z.ai/devpack/faq", note: "Coding Plan quota is separate from standard API balance. Check your subscription and usage bundles in Z.AI." },
  groq: { kind: "unavailable", billingUrl: "https://console.groq.com/", docsUrl: "https://console.groq.com/docs/billing-faqs", note: unavailable },
  mistral: { kind: "unavailable", billingUrl: "https://admin.mistral.ai/", docsUrl: "https://docs.mistral.ai/admin/billing-usage/billing", note: management },
  github: { kind: "unavailable", billingUrl: "https://github.com/settings/billing", docsUrl: "https://docs.github.com/en/billing/tutorials/automate-usage-reporting", note: "GitHub billing reports require account context and billing permissions, not just Models access. They are not an inference-key cash balance." },
  minimax: { kind: "unavailable", billingUrl: "https://platform.minimax.io/", docsUrl: "https://platform.minimax.io/docs/guides/quickstart-preparation", note: unavailable },
  "nvidia-nim": { kind: "unavailable", billingUrl: "https://build.nvidia.com/", docsUrl: "https://docs.api.nvidia.com/nim/docs/api-quickstart", note: unavailable },
  "amazon-bedrock": { kind: "unavailable", billingUrl: "https://console.aws.amazon.com/billing/", docsUrl: "https://docs.aws.amazon.com/bedrock/latest/userguide/cost-mgmt-faq.html", note: "AWS costs and budgets are managed through AWS Billing with separate IAM permissions. They are not a prepaid model-key balance." },
  venice: { kind: "unavailable", billingUrl: "https://venice.ai/", docsUrl: "https://docs.venice.ai/api-reference/endpoint/billing/balance", note: "Venice supports balance queries, but this preset does not have an isolated Venice credential in AgenC. Custom-endpoint keys are not sent to a different server." },
  "ollama-cloud": { kind: "unavailable", billingUrl: "https://ollama.com/settings", docsUrl: "https://ollama.com/pricing", note: "View usage and credits in your Ollama account. This connection does not expose a verified balance API." },
  ollama: { kind: "not_applicable", billingUrl: null, docsUrl: null, note: "No provider credit balance applies to the local Ollama connection." },
  lmstudio: { kind: "not_applicable", billingUrl: null, docsUrl: null, note: "No provider credit balance applies to the local LM Studio connection." },
  "openai-compatible": { kind: "unavailable", billingUrl: null, docsUrl: null, note: "Custom endpoints do not define a standard balance API. Check billing with the endpoint operator." },
};

/** Only catalogued provider IDs may cross the balance IPC boundary. */
export function parseProviderBalanceId(value: unknown): string {
  if (typeof value !== "string" || !Object.hasOwn(entries, value)) {
    throw new Error("Unsupported balance provider.");
  }
  return value;
}

/** Unknown IDs are never reflected into UI messages, links, or network requests. */
export function providerBalanceCapability(providerId: string): ProviderBalanceCapability {
  const entry = Object.hasOwn(entries, providerId) ? entries[providerId] : undefined;
  if (entry === undefined) return { providerId: "unknown", kind: "unavailable", refreshSupported: false, billingUrl: null, docsUrl: null, note: "Balance lookup is not available for this provider." };
  return { providerId, ...entry, refreshSupported: entry.kind === "account_balance" || entry.kind === "key_allowance" };
}

/** Safe initial state. Rendering provider cards must never trigger a balance request. */
export function initialProviderBalance(providerId: string): ProviderBalanceSnapshot {
  const capability = providerBalanceCapability(providerId);
  return { ...capability, status: "unavailable", checkedAt: null, balances: [], message: capability.refreshSupported ? "Refresh to check the provider-reported balance or key allowance." : capability.note };
}
