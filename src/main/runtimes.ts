/**
 * Which local runtimes this machine has, and how to get one it does not.
 *
 * Until now the flow stopped dead when nothing was installed: it named a
 * website and gave up, which is the least useful moment to hand someone a
 * homework assignment. It can do better, because on macOS both runtimes are
 * one Homebrew line away, and one of them installs without admin rights.
 *
 * Only Ollama is offered, and the reason is the model list rather than the
 * runtime. Every model the picker shows is an Ollama-library artifact with an
 * `ollama pull` command, so LM Studio could be installed and then handed
 * nothing it can run. Serving it means the HuggingFace catalogue, and that one
 * currently labels a quarter of its artifacts with a quantization that
 * contradicts the file, which makes its memory figures wrong.
 *
 * So LM Studio is detected but not offered. When the catalogue is fixed it
 * becomes a second entry in CATALOG and a second row in the picker, and
 * nothing else here has to move.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { spawnPathEnv } from "./daemon/cli.js";

import type {
  LocalRuntimeInfo,
  LocalRuntimeKind,
  RuntimeInstallOption,
} from "../shared/localModels.js";

const run = promisify(execFile);

const PROBE_TIMEOUT_MS = 4_000;
/** Homebrew fetches and unpacks; it is not a four second command. */
const INSTALL_TIMEOUT_MS = 10 * 60_000;

/**
 * Homebrew sends install analytics unless told not to; nothing here needs
 * them. The hints are tips about these same variables, of no use in an app.
 */
export const HOMEBREW_ENV: Readonly<Record<string, string>> = { HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1" };

export const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
/** LM Studio's OpenAI-compatible server, on its default port. */
export const LMSTUDIO_ORIGIN = "http://127.0.0.1:1234";

export interface RuntimeDeps {
  readonly exec: (
    command: string,
    args: readonly string[],
    timeoutMs: number,
    /** Set over the usual environment, which is otherwise kept. */
    env?: Readonly<Record<string, string>>,
  ) => Promise<string>;
  readonly fetchOk: (url: string, timeoutMs: number) => Promise<boolean>;
  /** Opens a page in the user's browser. */
  readonly openExternal: (url: string) => Promise<void>;
}

const defaultExec = async (
  command: string,
  args: readonly string[],
  timeoutMs: number,
  env?: Readonly<Record<string, string>>,
): Promise<string> => {
  const { stdout } = await run(command, [...args], {
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    env: { ...spawnPathEnv(), ...env },
  });
  return stdout;
};

const defaultFetchOk = async (url: string, timeoutMs: number): Promise<boolean> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

export const liveRuntimeDeps: RuntimeDeps = {
  exec: defaultExec,
  fetchOk: defaultFetchOk,
  openExternal: async (url) => {
    const { shell } = await import("electron");
    await shell.openExternal(url);
  },
};

async function commandExists(
  deps: RuntimeDeps,
  command: string,
  args: readonly string[] = ["--version"],
): Promise<boolean> {
  try {
    await deps.exec(command, args, PROBE_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

/**
 * What is on this machine right now.
 *
 * Both runtimes are probed the same way: is the command there, and is anything
 * answering on its port. Nothing here starts, installs or changes a thing.
 */
export async function detectRuntimes(
  deps: RuntimeDeps = liveRuntimeDeps,
): Promise<readonly LocalRuntimeInfo[]> {
  const [ollamaBinary, ollamaServing, lmsBinary, lmstudioServing] = await Promise.all([
    commandExists(deps, "ollama"),
    deps.fetchOk(`${OLLAMA_ORIGIN}/api/version`, PROBE_TIMEOUT_MS),
    commandExists(deps, "lms", ["version"]),
    deps.fetchOk(`${LMSTUDIO_ORIGIN}/v1/models`, PROBE_TIMEOUT_MS),
  ]);

  let ollamaVersion: string | null = null;
  if (ollamaServing) {
    try {
      const raw = await deps.exec("ollama", ["--version"], PROBE_TIMEOUT_MS);
      ollamaVersion = /(\d+\.\d+\.\d+)/.exec(raw)?.[1] ?? null;
    } catch {
      ollamaVersion = null;
    }
  }

  return [
    {
      kind: "ollama",
      label: "Ollama",
      // A server answering without the binary on PATH is still a usable
      // runtime: the desktop build serves without putting `ollama` on PATH.
      installed: ollamaBinary || ollamaServing,
      serving: ollamaServing,
      version: ollamaVersion,
    },
    {
      kind: "lmstudio",
      label: "LM Studio",
      installed: lmsBinary || lmstudioServing,
      serving: lmstudioServing,
      version: null,
    },
  ];
}

/** The first runtime that can take a model right now, or null. */
export function servingRuntime(
  runtimes: readonly LocalRuntimeInfo[],
): LocalRuntimeInfo | null {
  return runtimes.find((runtime) => runtime.serving) ?? null;
}

/**
 * Which runtimes the flow will offer to install.
 *
 * Not the same set as the ones it can detect. A runtime is only worth offering
 * if there is something to put in it afterwards, and today that is Ollama.
 */
const OFFERED: ReadonlySet<LocalRuntimeKind> = new Set<LocalRuntimeKind>(["ollama"]);

const CATALOG: Record<
  LocalRuntimeKind,
  { readonly label: string; readonly url: string; readonly formula: readonly string[]; readonly automatic: boolean }
> = {
  ollama: {
    label: "Ollama",
    url: "https://ollama.com/download",
    // The formula, not the cask. It is a bottled binary and a server: no
    // /Applications, no admin rights, and startable from here.
    formula: ["install", "ollama"],
    automatic: true,
  },
  lmstudio: {
    label: "LM Studio",
    url: "https://lmstudio.ai/download",
    formula: ["install", "--cask", "lm-studio"],
    automatic: false,
  },
};

/**
 * What this machine can be offered, and how it would happen.
 *
 * With Homebrew the flow can do it. Without it, the honest offer is to open
 * the download page and wait, because silently mounting a disk image and
 * copying an application into place is not something to do to somebody's
 * machine on their behalf.
 */
export async function runtimeInstallOptions(
  runtimes: readonly LocalRuntimeInfo[],
  deps: RuntimeDeps = liveRuntimeDeps,
): Promise<readonly RuntimeInstallOption[]> {
  const brew = await commandExists(deps, "brew");
  return runtimes
    .filter((runtime) => !runtime.installed && OFFERED.has(runtime.kind))
    .map((runtime) => {
      const entry = CATALOG[runtime.kind];
      return {
        kind: runtime.kind,
        label: entry.label,
        note: brew
          ? entry.automatic
            ? "installs here, then downloads your model"
            : "installs here, then you open it and start its server"
          : "opens the download page",
        method: brew ? ("brew" as const) : ("download" as const),
        url: entry.url,
        automatic: brew && entry.automatic,
      };
    });
}

export type RuntimeInstallResult =
  | { readonly ok: true; readonly kind: LocalRuntimeKind }
  | { readonly ok: false; readonly reason: string };

/**
 * Install a runtime.
 *
 * The download path opens a page and returns: it cannot know when the user
 * finishes, and pretending otherwise would leave the flow waiting on something
 * that may never happen. The caller re-probes.
 */
export async function installRuntime(
  option: RuntimeInstallOption,
  deps: RuntimeDeps = liveRuntimeDeps,
): Promise<RuntimeInstallResult> {
  if (option.method === "download") {
    try {
      await deps.openExternal(option.url);
      return { ok: false, reason: `opened ${option.url}` };
    } catch {
      return { ok: false, reason: `Could not open ${option.url}` };
    }
  }

  const entry = CATALOG[option.kind];
  try {
    await deps.exec("brew", entry.formula, INSTALL_TIMEOUT_MS, HOMEBREW_ENV);
    return { ok: true, kind: option.kind };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // Homebrew is chatty on failure and the useful part is rarely the first
    // line, so the tail is what reaches the user.
    const tail = text.trim().split("\n").slice(-2).join(" ").slice(0, 200);
    return {
      ok: false,
      reason: tail.length > 0 ? tail : `Could not install ${option.label}.`,
    };
  }
}
