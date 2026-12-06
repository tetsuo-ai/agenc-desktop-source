/** Stable Desktop contract for Cerebras' OpenAI-compatible inference API. */
export const CEREBRAS_PROVIDER_ID = "cerebras";
export const CEREBRAS_PROVIDER_NAME = "Cerebras";
export const CEREBRAS_API_KEY_ENV = "CEREBRAS_API_KEY";
export const CEREBRAS_API_BASE_URL = "https://api.cerebras.ai/v1";
export const CEREBRAS_DEFAULT_MODEL = "gpt-oss-120b";

export const CEREBRAS_GEMMA_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
] as const;
export const CEREBRAS_GPT_OSS_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
] as const;
export const CEREBRAS_QWEN_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
] as const;

export interface CerebrasChatModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number;
  readonly vision: boolean;
  readonly tools: true;
  readonly parallelToolCalls: boolean;
  /** Every value the provider accepts, including the non-UI `none` value. */
  readonly efforts: readonly string[];
  /**
   * Provider default, documented here even when Desktop intentionally leaves
   * it unset.
   */
  readonly apiDefaultEffort?: string;
  /** Effort Desktop should persist when selecting the model with no stored value. */
  readonly defaultEffort?: string;
}

/**
 * Current public Cerebras chat models in product order. The default is the
 * stable text/tool model; the multimodal models remain available for sessions
 * that need image input.
 */
const CEREBRAS_REVIEWED_MODELS: readonly CerebrasChatModel[] = [
  {
    model: CEREBRAS_DEFAULT_MODEL,
    label: "GPT-OSS 120B",
    contextWindow: 131_072,
    vision: false,
    tools: true,
    parallelToolCalls: false,
    efforts: CEREBRAS_GPT_OSS_REASONING_EFFORTS,
    apiDefaultEffort: "medium",
    defaultEffort: "medium",
  },
  {
    model: "gemma-4-31b",
    label: "Gemma 4 31B",
    contextWindow: 131_072,
    vision: true,
    tools: true,
    parallelToolCalls: true,
    efforts: CEREBRAS_GEMMA_REASONING_EFFORTS,
    apiDefaultEffort: "none",
    defaultEffort: "none",
  },
  {
    model: "qwen-3.8-27b",
    label: "Qwen 3.8 27B",
    contextWindow: 65_536,
    vision: true,
    tools: true,
    parallelToolCalls: true,
    efforts: CEREBRAS_QWEN_REASONING_EFFORTS,
    apiDefaultEffort: "high",
    defaultEffort: "high",
  },
];

/** Gemma left shared inference on 2026-09-03; explicit dedicated IDs retain metadata. */
export const CEREBRAS_DEDICATED_MODELS = CEREBRAS_REVIEWED_MODELS.filter(entry => entry.model === "gemma-4-31b");
export const CEREBRAS_CHAT_MODELS = CEREBRAS_REVIEWED_MODELS.filter(entry => entry.model !== "gemma-4-31b");
