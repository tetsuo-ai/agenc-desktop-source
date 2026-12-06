/**
 * The contract for picking and installing a model that runs on this machine.
 *
 * Shared by the main process (which shells out to llm-checker and ollama), the
 * preload bridge and the renderer, so the three cannot drift on field names.
 */

/** What llm-checker reports about the machine, trimmed to what the UI shows. */
export interface LocalHardware {
  /** "Apple M4 Pro", "AMD Ryzen 7 5700X". */
  readonly cpu: string;
  /** Usable memory for a model, in GB. Unified memory on Apple silicon. */
  readonly memoryGb: number;
  /** "Apple Metal", "CUDA", "CPU". */
  readonly backend: string;
  /** llm-checker's own words: LOW, MEDIUM, MEDIUM HIGH, HIGH, ULTRA. */
  readonly tier: string;
}

/**
 * One installable candidate.
 *
 * Only artifacts that can actually be installed reach this type. llm-checker
 * ranks Hugging Face artifacts alongside Ollama ones and some carry no install
 * command at all, so a candidate without one is dropped rather than offered:
 * a user who picks it would hit a dead end.
 */
export interface LocalModelCandidate {
  /** Registry id, e.g. "qwen2.5-coder". Unique within a result set. */
  readonly id: string;
  /** What the user reads, e.g. "Qwen2.5 Coder 7B". */
  readonly label: string;
  /** Parameter count in billions, or null when the registry does not say. */
  readonly paramsB: number | null;
  /**
   * Download size in GB: what the Ollama registry serves when it could be
   * read (ollamaManifest.ts), otherwise the recommender's estimate, or null.
   */
  readonly sizeGb: number | null;
  /**
   * The weights as the Ollama registry serves them, in GB, or null when only
   * the recommender's estimate is known. When set, it is what sizes the model
   * in memory, since it is the file Ollama will load.
   */
  readonly weightsGb: number | null;
  /**
   * Memory the model needs once loaded, in GB, as the registry quotes it: at
   * RECOMMENDER_CONTEXT_TOKENS, not at the context this app loads it with.
   * See localModelMemoryGb for the figure that decides whether it fits.
   */
  readonly requiredGb: number | null;
  /** llm-checker's estimate for this machine, tokens per second. */
  readonly tokensPerSecond: number | null;
  /** Quantization, e.g. "Q4_K_M". */
  readonly quantization: string | null;
  /** 0-100 from llm-checker's scoring engine. */
  readonly score: number;
  /** The exact command that installs it, e.g. "ollama pull qwen2.5-coder:7b". */
  readonly installCommand: string;
  /** The tag to address the model by once installed, e.g. "qwen2.5-coder:7b". */
  readonly tag: string;
  /**
   * Where the model comes from, as a page a person can open.
   *
   * The registry's own `download_url` is an identifier rather than a link for
   * Ollama artifacts (`ollama://library/...`), so this is the resolved https
   * form, or null when there is nothing honest to point at.
   */
  readonly modelUrl: string | null;
  /**
   * Can it return a structured tool call?
   *
   * Null when nobody could check. This records native structured capability,
   * not an overall verdict on agent capability: Core can also recover valid
   * text-form tool calls. The registry does not record this probe result.
   */
  readonly toolCapable: boolean | null;
}

/** A runtime that can hold a model and serve it. */
export type LocalRuntimeKind = "ollama" | "lmstudio";

/**
 * What is on this machine, and whether it is usable right now.
 *
 * `installed` and `serving` are separate on purpose, and so is the pair from
 * "can be installed": a machine with the ollama binary and nothing listening
 * needs a start, not a download, and a machine with neither needs an offer.
 */
export interface LocalRuntimeInfo {
  readonly kind: LocalRuntimeKind;
  readonly label: string;
  readonly installed: boolean;
  readonly serving: boolean;
  readonly version: string | null;
}

/**
 * A runtime this machine could install, and how.
 *
 * `automatic` is the honest part. Ollama is a bottled formula: it installs
 * without admin rights and its server starts from a command, so the flow can
 * carry it all the way through. LM Studio is a desktop application that has to
 * be opened once and have its server switched on by hand, so the flow installs
 * it and then says so rather than pretending it is ready.
 */
export interface RuntimeInstallOption {
  readonly kind: LocalRuntimeKind;
  readonly label: string;
  /** One line under the label in the picker. */
  readonly note: string;
  readonly method: "brew" | "download";
  /** Where a person would get it themselves. */
  readonly url: string;
  /** Whether choosing this ends with a runtime the flow can use unattended. */
  readonly automatic: boolean;
}

/**
 * Whether this machine can run a local model right now.
 *
 * "installed but not serving" is a separate state on purpose: ollama ships a
 * binary that does nothing until `ollama serve` is up, and llm-checker reports
 * that case as a flat "Ollama not available". Offering to install something
 * already installed is the wrong answer to it.
 */
export type LocalRuntimeStatus =
  | { readonly kind: "ready"; readonly version: string }
  | { readonly kind: "installed-not-running" }
  | { readonly kind: "missing" };

export interface LocalModelScan {
  readonly hardware: LocalHardware;
  readonly candidates: readonly LocalModelCandidate[];
  /** Candidates dropped for having no install path, kept for the log. */
  readonly droppedWithoutInstall: number;
}

/** Progress while a model downloads. */
export interface LocalModelInstallProgress {
  readonly tag: string;
  /** 0-1, or null while ollama has not reported a total yet. */
  readonly fraction: number | null;
  /** ollama's own phase text, e.g. "pulling manifest". */
  readonly status: string;
}

export type LocalModelInstallResult =
  | { readonly ok: true; readonly tag: string }
  | { readonly ok: false; readonly reason: string };

/**
 * What the first load of a model showed.
 *
 * - `tools`: it loaded and returned a structured tool call.
 * - `no-tools`: it loaded and answered, but not with a structured call (or its
 *   template takes no tools). Core may still recover text-form calls.
 * - `load-failed`: Ollama could not run it here, with Ollama's own reason,
 *   typically not enough memory. The app must not switch to it.
 * - `unknown`: the probe itself could not run, so nothing is known.
 */
export type ToolProbeResult =
  | { readonly kind: "tools" }
  | { readonly kind: "no-tools" }
  | { readonly kind: "load-failed"; readonly reason: string }
  | { readonly kind: "unknown" };

/** How many candidates the picker offers. Three, plus an explicit decline. */
export const LOCAL_MODEL_CHOICE_COUNT = 3;

/**
 * The context every local model is loaded with, in tokens.
 *
 * Written to `providers.ollama.context_window_tokens` when a model is set up,
 * because Ollama's own default of 4,096 cannot hold the agent's first prompt.
 * The memory a model needs grows with it, so the picker sizes models at this
 * figure too; the two must not drift apart.
 */
export const LOCAL_MODEL_CONTEXT_TOKENS = 32_768;

/**
 * The context the recommender's memory figures assume, in tokens.
 *
 * llm-checker scores the "general" category at 4,096 tokens
 * (`DeterministicModelSelector.targetContexts.general`), so `required_gb` is
 * the weights plus a cache that long, not the one this app will allocate.
 */
export const RECOMMENDER_CONTEXT_TOKENS = 4_096;

/**
 * llm-checker's own context cache estimate: GB per billion parameters per
 * token. At 32,768 tokens that is about 1.8 GB for a 7B model, which matches
 * the 1.9 GB a 7B Qwen2.5 cache actually takes.
 */
const CACHE_GB_PER_BILLION_PARAMS_PER_TOKEN = 0.000008;

/** Runtime overhead added to the weights when a row has no memory figure. */
const RUNTIME_OVERHEAD_GB = 0.5;

function cacheGb(paramsB: number, tokens: number): number {
  return CACHE_GB_PER_BILLION_PARAMS_PER_TOKEN * paramsB * tokens;
}

/**
 * The memory a candidate needs at LOCAL_MODEL_CONTEXT_TOKENS, in GB, or null
 * when the row carries nothing to size it by.
 *
 * The registry's figure is at 4,096 tokens, and the app loads every local
 * model at 32,768. Measured on a 7B model, Ollama holds 5.0 GB at the first
 * and 6.9 GB at the second, so taking the quoted figure as the answer
 * recommends models that fit on paper and swap in use.
 */
export function localModelMemoryGb(
  candidate: Pick<LocalModelCandidate, "paramsB" | "sizeGb" | "requiredGb" | "weightsGb">,
): number | null {
  const { paramsB, sizeGb, requiredGb, weightsGb } = candidate;
  // At the allowed 4-bit floor, one GB of weights can represent about two
  // billion parameters. Use that upper bound when the registry omits params.
  const bytesGb = weightsGb ?? sizeGb;
  const cacheParamsB = paramsB ?? (bytesGb === null ? null : bytesGb * 2);
  // The file Ollama will load, when its size is known, beats any estimate:
  // deepseek-r1:7b is quoted at 4.1 GB and its weights are 4.68 GB, which with
  // a 32,768 token cache comes to the 7.0 GB a 7B model was measured holding.
  if (typeof weightsGb === "number") {
    const cache = cacheParamsB === null ? 0 : cacheGb(cacheParamsB, LOCAL_MODEL_CONTEXT_TOKENS);
    return weightsGb + cache + RUNTIME_OVERHEAD_GB;
  }
  if (requiredGb !== null) {
    if (cacheParamsB === null) return null;
    const growth = cacheGb(cacheParamsB, LOCAL_MODEL_CONTEXT_TOKENS - RECOMMENDER_CONTEXT_TOKENS);
    return requiredGb + growth;
  }
  if (sizeGb !== null) {
    const cache = cacheParamsB === null ? 0 : cacheGb(cacheParamsB, LOCAL_MODEL_CONTEXT_TOKENS);
    return sizeGb + cache + RUNTIME_OVERHEAD_GB;
  }
  return null;
}

/** The part of a tag after the colon: "7b-instruct-q2_K" in "mistral:7b-instruct-q2_K". */
function tagVariant(tag: string): string {
  const colon = tag.indexOf(":");
  return colon < 0 ? "" : tag.slice(colon + 1);
}

/**
 * Base models complete text; they were never tuned to follow a conversation,
 * so they cannot answer a chat or return a tool call. Ollama names them
 * `-base` (qwen2.5-coder) or `-text` (llama2, llama3).
 */
const BASE_VARIANT = /(?:^|[-_.])(?:base|text)(?:$|[-_.])/i;

/**
 * Quantizations below 4 bits: q2_K, q3_K_M, iq2_xs and the like. Read from
 * the tag, which names the file, and not from the registry's quantization
 * column, which contradicts the file on some rows.
 */
const BELOW_FOUR_BITS = /(?:^|[-_.])i?q[123](?:_[a-z0-9]+)*(?:$|[-_.])/i;

/**
 * Add a recommender row, one per tag, in ranking order. A row with no memory
 * estimate yet holds its tag only until a row for the same tag that has one
 * arrives and replaces it in place, so a failed registry read cannot cost a
 * model that another row could size.
 */
export function addCandidateOnce(
  candidates: LocalModelCandidate[],
  byTag: Map<string, number>,
  candidate: LocalModelCandidate,
): void {
  const at = byTag.get(candidate.tag);
  if (at === undefined) {
    byTag.set(candidate.tag, candidates.length);
    candidates.push(candidate);
    return;
  }
  const held = candidates[at];
  if (held !== undefined && localModelMemoryGb(held) === null && localModelMemoryGb(candidate) !== null) {
    candidates[at] = candidate;
  }
}

/**
 * Why a recommended artifact must not be offered by the local card, or null
 * when it may be.
 *
 * The card promises a model matched to this machine that the agent can use,
 * so four kinds of row are held back whatever their score:
 *
 * - a download larger than the memory the row says it needs: the registry
 *   labels some FP16 files Q3_K and quotes 4.1 GB for a 14 GB download, and
 *   neither number on such a row can be trusted;
 * - a base model, which cannot hold a chat at all;
 * - a quantization below 4 bits, which breaks the structured output a tool
 *   call needs;
 * - a model that does not fit `usableGb` at the context the app loads it with.
 *
 * `usableGb` is the recommender's usable memory figure for this machine. Zero
 * means it is unknown, so no model can be promised to fit.
 */
export function whyNotOffered(
  candidate: LocalModelCandidate,
  usableGb: number,
  options: {
    /** The registry size is still to be read, so an unknown need is not final. */
    readonly sizeMayFollow?: boolean;
  } = {},
): string | null {
  const variant = tagVariant(candidate.tag);
  if (BASE_VARIANT.test(variant)) return "base model, cannot hold a chat";
  if (BELOW_FOUR_BITS.test(variant)) return "quantized below 4-bit";
  const { sizeGb, requiredGb, weightsGb } = candidate;
  // Only the recommender's own figures can contradict each other. A size read
  // from the registry is real, and routinely above the quoted memory figure.
  if (typeof weightsGb !== "number" && sizeGb !== null && requiredGb !== null && sizeGb > requiredGb) {
    return `a ${sizeGb} GB download quoted at ${requiredGb} GB of memory`;
  }
  const needed = localModelMemoryGb(candidate);
  if (!Number.isFinite(usableGb) || usableGb <= 0) return "usable memory unknown";
  if (needed === null || !Number.isFinite(needed)) {
    return options.sizeMayFollow === true ? null : "memory need unknown";
  }
  if (needed > usableGb) {
    return `needs ${needed.toFixed(1)} GB, ${usableGb} GB usable`;
  }
  return null;
}

/**
 * Read a model tag out of an install command.
 *
 * The registry gives a command, not a tag, but the tag is what addresses the
 * model afterwards, both for `ollama run` and for the provider config. Parsed
 * rather than assumed so a command shape we do not recognise fails loudly at
 * scan time instead of silently configuring a model that was never installed.
 */
export function tagFromInstallCommand(command: string): string | null {
  const match = /^\s*ollama\s+(?:pull|run)\s+(\S+)\s*$/.exec(command);
  return match?.[1] ?? null;
}

/**
 * Whether two Ollama model names address the same model.
 *
 * Ollama lists an untagged pull under ":latest" ("llama3.2" is installed as
 * "llama3.2:latest"), so an exact comparison calls an installed model missing
 * and pulls it again.
 */
export function sameOllamaModel(a: string, b: string): boolean {
  const canonical = (name: string): string => {
    const trimmed = name.trim();
    return trimmed.includes(":") ? trimmed : `${trimmed}:latest`;
  };
  return canonical(a) === canonical(b);
}

/**
 * The page an Ollama tag comes from.
 *
 * The registry writes these as `ollama://library/<tag>`, which is an
 * identifier and not a link. The mapping to a real URL is fixed.
 */
export function ollamaModelUrl(tag: string): string {
  return `https://ollama.com/library/${tag}`;
}
