import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { app } from "electron";
import {
  PROVIDER_AUTH_ENV,
  isProviderAuthPreference,
  isSelectableAuthProvider,
  type ProviderAuthPreference,
  type ProviderAuthState,
  type SelectableAuthProvider,
} from "../shared/providerAuth.js";

type Preferences = Readonly<Record<SelectableAuthProvider, ProviderAuthPreference>>;
const DEFAULTS: Preferences = Object.freeze({ openai: "auto", grok: "auto" });
const UNSUPPORTED = "Update AgenC Core to select OAuth or API key authentication safely.";
/**
 * OpenAI runs only on its API key in AgenC Desktop for now. Core's own
 * "Sign in with ChatGPT" signs in with the Codex CLI's client ID and calls
 * ChatGPT's private backend, which OpenAI's sign-in terms do not allow for
 * another app. Every Core process Desktop starts gets OPENAI_AUTH_MODE=api-key,
 * so a person who signed in that way before is not served through it.
 * The Codex CLI's own sign-in for Codex chats is a different path.
 */
export const OPENAI_API_KEY_ONLY = "OpenAI needs an API key in AgenC Desktop for now.";
const pinOpenAiKey = (preferences: Preferences): Preferences => ({ ...preferences, openai: "api-key" });

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Strict, secret-free capability response. Old Core must never silently ignore a selection. */
export function parseProviderAuthState(
  provider: SelectableAuthProvider,
  preference: ProviderAuthPreference,
  output: string,
): ProviderAuthState {
  let parsed: Record<string, unknown> | null = null;
  for (const line of output.split("\n").reverse()) {
    try { parsed = record(JSON.parse(line)); } catch { continue; }
    if (parsed) break;
  }
  const selection = record(parsed?.authSelection);
  if (parsed?.ok !== true || selection?.version !== 1) throw new Error(UNSUPPORTED);
  const available = record(selection.available);
  if (selection.preference !== preference || typeof available?.oauth !== "boolean" ||
      typeof available.apiKey !== "boolean" ||
      (selection.effectiveMode !== null && selection.effectiveMode !== "oauth" && selection.effectiveMode !== "api-key")) {
    throw new Error("AgenC Core returned an invalid authentication selection.");
  }
  const effectiveMode = selection.effectiveMode;
  if ((effectiveMode === "oauth" && !available.oauth) ||
      (effectiveMode === "api-key" && !available.apiKey) ||
      (preference !== "auto" && effectiveMode !== null && effectiveMode !== preference)) {
    throw new Error("AgenC Core did not apply the requested authentication mode.");
  }
  return {
    provider, preference, effectiveMode,
    available: { oauth: available.oauth, apiKey: available.apiKey },
    appliesTo: "new-sessions",
  };
}

export interface ProviderAuthDependencies {
  readonly filePath: () => string;
  readonly readCore: (provider: SelectableAuthProvider, environment: Readonly<Record<string, string>>) => Promise<string>;
}

/** Small non-secret local preference store; credentials remain in their original stores. */
export function createProviderAuthController(dependencies: ProviderAuthDependencies) {
  let writes: Promise<unknown> = Promise.resolve();
  const read = (): Preferences => {
    try {
      const path = dependencies.filePath();
      if (statSync(path).size > 8_192) throw new Error("oversized");
      const data = record(JSON.parse(readFileSync(path, "utf8")));
      const preferences = record(data?.preferences);
      if (data?.version !== 1 || !isProviderAuthPreference(preferences?.openai) || !isProviderAuthPreference(preferences?.grok)) throw new Error("invalid");
      return pinOpenAiKey({ openai: preferences.openai, grok: preferences.grok });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return pinOpenAiKey(DEFAULTS);
      throw new Error("Authentication preferences could not be read. Restore the preference file before starting a session.");
    }
  };
  const envFor = (preferences: Preferences): Record<string, string> => ({
    [PROVIDER_AUTH_ENV.openai]: preferences.openai,
    [PROVIDER_AUTH_ENV.grok]: preferences.grok,
  });
  const status = async (provider: SelectableAuthProvider): Promise<ProviderAuthState> => {
    if (!isSelectableAuthProvider(provider)) throw new Error("Unsupported authentication provider.");
    const preferences = read();
    return parseProviderAuthState(provider, preferences[provider], await dependencies.readCore(provider, envFor(preferences)));
  };
  return {
    // Missing/automatic preferences preserve compatibility with pre-selection
    // daemons; explicit modes are rejected by an older daemon's env allowlist.
    environment: () => Object.fromEntries(Object.entries(envFor(read())).filter(([, value]) => value !== "auto")),
    status,
    set(provider: SelectableAuthProvider, preference: ProviderAuthPreference): Promise<ProviderAuthState> {
      if (!isSelectableAuthProvider(provider) || !isProviderAuthPreference(preference)) return Promise.reject(new Error("Invalid authentication selection."));
      if (provider === "openai" && preference !== "api-key") return Promise.reject(new Error(OPENAI_API_KEY_ONLY));
      const operation = writes.then(async () => {
        const preferences = { ...read(), [provider]: preference };
        const state = parseProviderAuthState(provider, preference, await dependencies.readCore(provider, envFor(preferences)));
        if (preference !== "auto" && state.effectiveMode !== preference) throw new Error(preference === "oauth"
          ? "Sign in with this provider before selecting OAuth."
          : "Add a readable API key before selecting API key authentication.");
        const path = dependencies.filePath();
        mkdirSync(dirname(path), { recursive: true });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          writeFileSync(temporary, JSON.stringify({ version: 1, preferences }), { mode: 0o600, flag: "wx" });
          renameSync(temporary, path);
        } finally {
          try { unlinkSync(temporary); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        }
        return state;
      });
      writes = operation.catch(() => {});
      return operation;
    },
  };
}

let supportedCommands: Promise<string> | undefined;
const controller = createProviderAuthController({
  filePath: () => join(app.getPath("userData"), "provider-auth.json"),
  readCore: async (provider, environment) => {
    const cli = await import("./daemon/cli.js");
    // A help probe is safe on older builds that might treat unknown commands as prompts.
    supportedCommands ??= cli.runAgencCli(["--help"], { timeoutMs: 10_000 }).catch(error => {
      supportedCommands = undefined;
      throw error;
    });
    const command = `${provider}-auth-status`;
    if (!(await supportedCommands).includes(command)) {
      supportedCommands = undefined;
      throw new Error(UNSUPPORTED);
    }
    const spawnEnvironment = { ...cli.agencSpawnEnv(), ...environment };
    try {
      return await cli.runCommand(cli.resolveAgencCommand(spawnEnvironment), [command, "--json"], spawnEnvironment, undefined,
        { timeoutMs: 10_000, fileBackedOutput: true });
    } catch {
      // Do not forward child output, which can contain environment diagnostics.
      throw new Error("AgenC Core could not read authentication status. No selection was changed.");
    }
  },
});

export const providerAuthEnvOverrides = controller.environment;
export const getProviderAuthState = controller.status;
export const setProviderAuthPreference = controller.set;
