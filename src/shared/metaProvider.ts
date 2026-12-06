/** Stable Desktop contract for Meta's native Model API provider. */
export const META_PROVIDER_ID = "meta";
export const META_PROVIDER_NAME = "Meta";
export const META_API_KEY_ENV = "MODEL_API_KEY";
export const META_API_BASE_URL = "https://api.meta.ai/v1";
/** Core's Meta default (llm/registry/provider-info.ts in agenc-core). */
export const META_DEFAULT_MODEL = "muse-wonder-1.0";
export const META_MODEL_CONTEXT_WINDOW = 1_048_576;
/** Conservative Muse Spark effort set for earlier and unverified releases. */
export const META_REASONING_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;
/** Meta's Spark 1.3 release adds max; do not infer it for other versions. */
export const META_SPARK_1_3_REASONING_EFFORTS = [
  ...META_REASONING_EFFORTS,
  "max",
] as const;
export const META_DEFAULT_REASONING_EFFORT = "medium";

/** Models whose contract Core registers with max (meta rows in Core's model-catalog.ts). */
const META_MAX_EFFORT_MODELS: ReadonlySet<string> = new Set([
  "muse-spark-1.3",
  "muse-wonder-1.0",
  "muse-ember-1.0",
]);

/** Model-specific API capabilities, not a provider-wide effort upgrade. */
export function metaReasoningEffortsFor(model: string): readonly string[] {
  return META_MAX_EFFORT_MODELS.has(model)
    ? META_SPARK_1_3_REASONING_EFFORTS
    : META_REASONING_EFFORTS;
}

/** The level a model runs at without a choice, as Core registers it. */
export function metaDefaultReasoningEffortFor(model: string): string {
  if (model === "muse-wonder-1.0") return "high";
  if (model === "muse-ember-1.0") return "max";
  return META_DEFAULT_REASONING_EFFORT;
}

export interface MetaChatModel {
  readonly model: string;
  readonly label: string;
  readonly contextWindow: number;
}

const META_MEDIA_MODEL_PART =
  /(?:^|-)(?:audio|embedding|image|moderation|speech|transcrib(?:e|er|ing)|transcription|video|voice)(?:-|$)/i;

/**
 * Future Muse Spark releases stay discoverable without admitting Meta's
 * image, voice, transcription, embedding, or other non-chat families.
 */
export function isMetaMuseSparkChatModelId(id: string): boolean {
  const normalized = id.trim();
  return (
    normalized.startsWith("muse-spark-") &&
    !META_MEDIA_MODEL_PART.test(normalized)
  );
}

/**
 * Chat-capable models exposed by Meta's Model API, in Core's order: its Meta
 * default, Muse Wonder 1.0, first. Media-only models returned by `/models`
 * deliberately do not live here. https://dev.meta.ai/docs/models
 */
export const META_CHAT_MODELS: readonly MetaChatModel[] = [
  {
    model: META_DEFAULT_MODEL,
    label: "Muse Wonder 1.0",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-spark-1.3",
    label: "Muse Spark 1.3",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-ember-1.0",
    label: "Muse Ember 1.0",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-spark-1.3-contributor",
    label: "Muse Spark 1.3 Contributor",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-spark-1.2",
    label: "Muse Spark 1.2",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-spark-1.2-contributor",
    label: "Muse Spark 1.2 Contributor",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
  {
    model: "muse-spark-1.1",
    label: "Muse Spark 1.1",
    contextWindow: META_MODEL_CONTEXT_WINDOW,
  },
];

/**
 * Parse Meta's OpenAI-shaped model listing and retain only chat models.
 * The curated order is intentional: the default stays first even if the
 * service changes response order, and image/transcription ids never reach
 * a chat picker.
 */
export function parseMetaChatModelListing(payload: unknown): readonly string[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [];
  }
  const data = (payload as { readonly data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const listed = [
    ...new Set(
      data
        .map((entry) =>
          typeof entry === "object" && entry !== null && !Array.isArray(entry)
            ? (entry as { readonly id?: unknown }).id
            : undefined,
        )
        .filter((id): id is string => typeof id === "string")
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    ),
  ];
  const curated = META_CHAT_MODELS.map((entry) => entry.model);
  const curatedSet = new Set(curated);

  return [
    ...curated.filter((id) => listed.includes(id)),
    ...listed.filter(
      (id) => !curatedSet.has(id) && isMetaMuseSparkChatModelId(id),
    ),
  ];
}
