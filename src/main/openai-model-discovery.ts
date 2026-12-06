export type OpenAiAuthMode = "chatgpt" | "apiKey";

export interface OpenAiAuthStatus {
  readonly signedIn: boolean;
  readonly account?: string;
  readonly authMode?: OpenAiAuthMode;
  /** Present only when Core confirms an explicit OAuth/API selection. */
  readonly effectiveMode?: OpenAiAuthMode | null;
}

export interface OpenAiModels {
  readonly models: readonly string[];
  readonly authMode: OpenAiAuthMode;
}

export interface OpenAiCoreBridge {
  openaiAuthStatus(): Promise<OpenAiAuthStatus>;
  openaiModels(): Promise<OpenAiModels>;
}

export interface ModelProbeResult {
  readonly ok: boolean;
  readonly models: string[];
  readonly error?: string;
}

/**
 * Share duplicate work only inside one credential generation. Invalidating a
 * generation lets new callers start immediately while an older request drains,
 * and the older request cannot clear the replacement flight when it settles.
 */
export class CredentialScopedSingleFlight<T> {
  #generation = 0;
  #flight: {
    readonly generation: number;
    readonly promise: Promise<T>;
  } | null = null;

  invalidate(): void {
    this.#generation += 1;
  }

  run(work: () => Promise<T>): Promise<T> {
    const generation = this.#generation;
    if (this.#flight?.generation === generation) return this.#flight.promise;

    let flight: {
      readonly generation: number;
      readonly promise: Promise<T>;
    };
    const promise = work().finally(() => {
      if (this.#flight === flight) this.#flight = null;
    });
    flight = { generation, promise };
    this.#flight = flight;
    return promise;
  }
}

const OPENAI_AUTH_REQUIRED =
  "Add an OpenAI API key before refreshing models.";
const OPENAI_MODELS_UNSUPPORTED =
  "This AgenC Core does not support OpenAI model discovery yet. Update AgenC Core and try again.";

export function isChatModelId(id: string): boolean {
  return !/(embed|whisper|tts|dall-e|moderation|davinci|babbage|realtime|transcri|image|sora|rerank|clip|aqa|imagen|veo-|gecko|computer-use|guard|audio|bge-)/i.test(
    id,
  );
}

function lastJsonObject(output: string): Record<string, unknown> | null {
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[index] ?? "");
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // A CLI may print progress before its final JSON verdict.
    }
  }
  return null;
}

/** Extract a structured CLI error without ever forwarding the full output. */
export function jsonCliError(output: string): string | null {
  const parsed = lastJsonObject(output);
  return parsed?.ok === false && typeof parsed.error === "string"
    ? parsed.error
    : null;
}

/**
 * The Core contract is deliberately secret-free. Keep parsing strict so a
 * changed or partial contract cannot make Desktop silently use another auth
 * path.
 */
export function parseOpenAiAuthStatus(output: string): OpenAiAuthStatus {
  const parsed = lastJsonObject(output);
  if (parsed === null) {
    throw new Error("AgenC Core returned an invalid OpenAI auth response.");
  }
  if (parsed.ok !== true) {
    throw new Error(
      typeof parsed.error === "string"
        ? parsed.error
        : "AgenC Core could not read OpenAI authentication status.",
    );
  }
  if (typeof parsed.signedIn !== "boolean") {
    throw new Error("AgenC Core returned an invalid OpenAI auth response.");
  }
  const authMode =
    parsed.authMode === "chatgpt" || parsed.authMode === "apiKey"
      ? parsed.authMode
      : undefined;
  const selection = typeof parsed.authSelection === "object" && parsed.authSelection !== null
    ? parsed.authSelection as Record<string, unknown> : undefined;
  let effectiveMode: OpenAiAuthMode | null | undefined;
  if (selection?.version === 1 && (selection.preference === "oauth" || selection.preference === "api-key")) {
    if (selection.effectiveMode === null) effectiveMode = null;
    else if (selection.effectiveMode === "oauth" && selection.preference === "oauth") effectiveMode = "chatgpt";
    else if (selection.effectiveMode === "api-key" && selection.preference === "api-key") effectiveMode = "apiKey";
    else throw new Error("AgenC Core returned a mismatched OpenAI authentication mode.");
  }
  return {
    signedIn: parsed.signedIn,
    ...(typeof parsed.account === "string" ? { account: parsed.account } : {}),
    ...(authMode !== undefined ? { authMode } : {}),
    ...(effectiveMode !== undefined ? { effectiveMode } : {}),
  };
}

export function parseOpenAiModels(output: string): OpenAiModels {
  const parsed = lastJsonObject(output);
  if (parsed === null) {
    throw new Error("AgenC Core returned an invalid OpenAI models response.");
  }
  if (parsed.ok !== true) {
    throw new Error(
      typeof parsed.error === "string"
        ? parsed.error
        : "AgenC Core could not list OpenAI models.",
    );
  }
  if (
    !Array.isArray(parsed.models) ||
    !parsed.models.every((model) => typeof model === "string") ||
    (parsed.authMode !== "chatgpt" && parsed.authMode !== "apiKey")
  ) {
    throw new Error("AgenC Core returned an invalid OpenAI models response.");
  }
  return {
    models: [...new Set(parsed.models.map((model) => model.trim()))].filter(
      (model) => model.length > 0,
    ),
    authMode: parsed.authMode,
  };
}

/** Redact common bearer/key shapes while retaining Core's useful diagnosis. */
export function safeOpenAiError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (
    /(?:unknown|unrecognized) (?:command|subcommand).*openai-models|openai-models.*(?:unknown|unrecognized|not found)|unexpected argument ['"]openai-models/i.test(
      detail,
    )
  ) {
    return OPENAI_MODELS_UNSUPPORTED;
  }
  return detail
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .trim();
}

/**
 * Auth selection at the Desktop/Core boundary. A stored Core sign-in always
 * wins. BYOK is used only when Core explicitly reports no sign-in, and an
 * unauthenticated request never falls through to the public models endpoint.
 */
export async function discoverOpenAiModels(options: {
  readonly core: OpenAiCoreBridge;
  readonly apiKey: string | null;
  readonly listByokModels: () => Promise<string[]>;
}): Promise<ModelProbeResult> {
  let status: OpenAiAuthStatus;
  try {
    status = await options.core.openaiAuthStatus();
  } catch (error) {
    // Unknown status is not the same as signed out. Fail closed so a Core-
    // owned OAuth session never loses precedence to Desktop BYOK by accident.
    return { ok: false, models: [], error: safeOpenAiError(error) };
  }

  if (status.effectiveMode === null) return { ok: false, models: [], error: OPENAI_AUTH_REQUIRED };
  if (status.effectiveMode !== undefined) {
    try {
      const result = await options.core.openaiModels();
      if (result.authMode !== status.effectiveMode) throw new Error("AgenC Core model discovery did not use the selected authentication mode.");
      return { ok: true, models: result.models.filter(isChatModelId) };
    } catch (error) {
      return { ok: false, models: [], error: safeOpenAiError(error) };
    }
  }
  if (status.signedIn) {
    // `authMode` is the capability signal added with `openai-models`. Older
    // cores may treat an unknown command as a prompt, so do not invoke it.
    if (status.authMode === undefined) {
      return {
        ok: false,
        models: [],
        error: OPENAI_MODELS_UNSUPPORTED,
      };
    }
    try {
      const result = await options.core.openaiModels();
      return {
        ok: true,
        models: result.models.filter(isChatModelId),
      };
    } catch (error) {
      return { ok: false, models: [], error: safeOpenAiError(error) };
    }
  }

  if ((options.apiKey ?? "").trim().length === 0) {
    return { ok: false, models: [], error: OPENAI_AUTH_REQUIRED };
  }
  try {
    return { ok: true, models: await options.listByokModels() };
  } catch (error) {
    return { ok: false, models: [], error: safeOpenAiError(error) };
  }
}

export async function openAiAuthModeFromCore(
  core: Pick<OpenAiCoreBridge, "openaiAuthStatus">,
): Promise<OpenAiAuthMode | null> {
  const status = await core.openaiAuthStatus();
  if (status.effectiveMode !== undefined) return status.effectiveMode;
  if (!status.signedIn) return null;
  if (status.authMode === undefined) {
    throw new Error(OPENAI_MODELS_UNSUPPORTED);
  }
  return status.authMode;
}
