import { HERMES_PROVIDERS } from "../../../outsideAgents/hermesProviders.js";

/**
 * The provider and model a paid Hermes job runs on. The room's Hermes follows the provider and model the person's own
 * Hermes uses (their Hermes settings), with the key their Hermes keeps, as long as Desktop can price that model.
 *
 * Measured (2026-11-29): the guest's `start.py` (inside the pinned room image) always tells Hermes the placeholder
 * provider `custom` and model `HERMES_GUEST_MODEL` at the room's own address. The host proxy accepts only that name from
 * the guest (chat.ts) and sends the real model upstream itself, so the provider and model are the host's per job and no
 * guest file or image changes.
 *
 * Prices are Core's published rows for the same provider and model (agenc-core f011653, runtime/src/session/cost.ts, the
 * rows `deepseek:<model>`; Nous Portal's row is the one the profile always had), in ticks per token (one dollar is ten
 * billion ticks, so USD per 1K tokens times 10,000,000). A provider or model with no row here is not offered.
 */
export const HERMES_GUEST_MODEL = "qwen/qwen3-32b";

/** The call's token hold: the same for every model, as the Nous profile always had (the room's body limit bounds the input). */
const CONTEXT = 131072;

export interface HermesJobModel { readonly input: number; readonly cached: number; readonly output: number }
export interface HermesJobProvider {
  readonly label: string;
  /** Settings > Market's words for the key: "your DeepSeek API key". */
  readonly keyLabel: string;
  /** The provider's official chat endpoint, and its model list. Nothing else is ever sent a key. */
  readonly url: string;
  readonly modelsUrl: string;
  /** Whether the provider answers an empty chat request the way `checksInferenceAccess` expects (measured for Nous only). */
  readonly inferenceCheck: boolean;
  /** One model for every Hermes model name (Nous Portal: the profile's own), or the models Desktop can price. */
  readonly fixedModel?: string;
  readonly models: Readonly<Record<string, HermesJobModel>>;
}

const deepseekFlash: HermesJobModel = { input: 3000, cached: 60, output: 12000 };
const deepseekPro: HermesJobModel = { input: 13200, cached: 440, output: 39600 };

export const HERMES_JOB_PROVIDERS: Readonly<Record<string, HermesJobProvider>> = {
  nous: {
    label: "Nous Portal", keyLabel: "your Nous Portal inference API key",
    url: "https://inference-api.nousresearch.com/v1/chat/completions", modelsUrl: "https://inference-api.nousresearch.com/v1/models",
    inferenceCheck: true, fixedModel: "qwen/qwen3-32b",
    models: { "qwen/qwen3-32b": { input: 800, cached: 800, output: 2800 } },
  },
  deepseek: {
    label: "DeepSeek", keyLabel: "your DeepSeek API key",
    url: "https://api.deepseek.com/v1/chat/completions", modelsUrl: "https://api.deepseek.com/v1/models",
    inferenceCheck: false,
    models: { "deepseek-flash": deepseekFlash, "deepseek-v4-flash": deepseekFlash, "deepseek-v4-flash-vision-exp": deepseekFlash,
      "deepseek-v4-pro": deepseekPro },
  },
};

/** What the proxy, the budget and the login check need for one job. */
export interface HermesJobProfile {
  readonly provider: string;
  readonly label: string;
  readonly model: string;
  readonly context: number;
  readonly input: number;
  readonly cached: number;
  readonly output: number;
  readonly url: string;
  readonly modelsUrl: string;
  readonly inferenceCheck: boolean;
  readonly tool: "terminal";
}

/** The profile for a Hermes provider (its own name for it) and model, or null when Desktop cannot price it. */
export function hermesJobProfile(provider: string, model: string | null): HermesJobProfile | null {
  if (!Object.hasOwn(HERMES_JOB_PROVIDERS, provider)) return null;
  const entry = HERMES_JOB_PROVIDERS[provider]!;
  const name = entry.fixedModel ?? model;
  if (name === null || !Object.hasOwn(entry.models, name)) return null;
  const price = entry.models[name]!;
  return { provider, label: entry.label, model: name, context: CONTEXT, ...price, url: entry.url, modelsUrl: entry.modelsUrl,
    inferenceCheck: entry.inferenceCheck, tool: "terminal" };
}

/** The plain line when a provider or model is not offered for paid jobs. */
export function hermesJobRefusal(provider: string, model: string | null): string {
  const label = HERMES_PROVIDERS[provider]?.label ?? provider;
  if (!Object.hasOwn(HERMES_JOB_PROVIDERS, provider)) return `Paid jobs cannot use Hermes Agent with ${label} yet: Desktop has no price for it.`;
  return `Paid jobs cannot use Hermes Agent with ${label}${model ? ` (${model})` : ""} yet: Desktop has no price for that model.`;
}

/** The first call's price for the wallet, by the same rule as every room agent's: the hold times the dearer rate. */
export const hermesFirstCallPrice = (p: { context: number; input: number; output: number }) =>
  ({ baseTicks: p.context * Math.max(p.input, p.output), tokenHold: p.context, inputTicksPerByte: 0 });

/**
 * The saved credential of the Hermes room agent. A plain token is a Nous Portal key (every login saved before this).
 * Any other is `hermes.<base64url JSON {provider, model, key}>`, so the key stays with the provider and model it was
 * read or pasted for, and a change of either is a new login.
 */
const PREFIX = "hermes.";
const KEY = /^[A-Za-z0-9._~-]{16,4096}$/;

export function encodeHermesCredential(provider: string, model: string | null, key: string): string | null {
  const profile = hermesJobProfile(provider, model);
  if (profile === null || !KEY.test(key)) return null;
  if (provider === "nous") return key;
  return PREFIX + Buffer.from(JSON.stringify({ provider, model: profile.model, key }), "utf8").toString("base64url");
}

export function decodeHermesCredential(value: string): { profile: HermesJobProfile; key: string } | null {
  if (!value.startsWith(PREFIX)) {
    const profile = hermesJobProfile("nous", null);
    return profile && KEY.test(value) ? { profile, key: value } : null;
  }
  if (value.length > 8192) return null;
  try {
    const g = JSON.parse(Buffer.from(value.slice(PREFIX.length), "base64url").toString("utf8")) as Record<string, unknown>;
    if (typeof g.provider !== "string" || typeof g.model !== "string" || typeof g.key !== "string" || !KEY.test(g.key)) return null;
    const profile = hermesJobProfile(g.provider, g.model);
    return profile && profile.model === g.model ? { profile, key: g.key } : null;
  } catch { return null; }
}
