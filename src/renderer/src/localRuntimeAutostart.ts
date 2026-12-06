/**
 * Starting the local runtime when the app opens with a local default model.
 *
 * The first-run flow starts `ollama serve` itself when Ollama is installed but
 * stopped, without asking, because that is fixable and nothing else is. It
 * started a server that does not survive a reboot, though, and the app never
 * started it again: the next launch sent every message into Core's outage
 * retries ("ollama unavailable after 6 attempt(s) ... 30 min of waiting left")
 * with nothing on the machine that would ever answer them. The user had
 * chosen a local model and never learned that it needs a server running.
 *
 * So on launch, if the default model is served by a local Ollama that is
 * installed and stopped, it is started the same way the flow starts it. A
 * server the user pointed at another machine or another port is theirs, and
 * nothing here touches it.
 */

import { LOCAL_MODEL_PROVIDER } from "./localModelDefaults.js";
import type { LocalRuntimeStatus } from "../../shared/localModels.js";

/** The bridge calls this needs, so a test does not have to build a whole bridge. */
export interface LocalRuntimeAutostartApi {
  readonly configGet: (key: string) => Promise<string>;
  readonly localModelsAvailability: () => Promise<{ readonly runtime: LocalRuntimeStatus }>;
  readonly localModelsStartRuntime: () => Promise<LocalRuntimeStatus>;
}

export type LocalRuntimeAutostart =
  | "not-local"
  | "elsewhere"
  | "already-running"
  | "not-installed"
  | "started"
  | "did-not-start"
  | "failed";

/** The address the runtime tools start `ollama serve` on. */
const LOCAL_OLLAMA_PORT = "11434";

/** Whether a configured Ollama address is the local server this app starts. */
function isLocalDefaultServer(configured: string): boolean {
  const value = configured.trim();
  if (value === "") return true;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const loopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    return url.protocol === "http:" && loopback && url.port === LOCAL_OLLAMA_PORT;
  } catch {
    return false;
  }
}

/**
 * Start a stopped local Ollama if the default model needs it.
 *
 * Resolves to what happened, never rejects: it runs on app start, where a
 * failure has nobody to report to and must not stop anything else.
 */
export async function startLocalRuntimeForDefault(
  defaultProvider: string,
  api: LocalRuntimeAutostartApi,
): Promise<LocalRuntimeAutostart> {
  if (defaultProvider !== LOCAL_MODEL_PROVIDER) return "not-local";
  try {
    const configured = await api.configGet("providers.ollama.base_url");
    if (!isLocalDefaultServer(configured ?? "")) return "elsewhere";
    const { runtime } = await api.localModelsAvailability();
    if (runtime.kind === "ready") return "already-running";
    if (runtime.kind === "missing") return "not-installed";
    const after = await api.localModelsStartRuntime();
    return after.kind === "ready" ? "started" : "did-not-start";
  } catch {
    return "failed";
  }
}
