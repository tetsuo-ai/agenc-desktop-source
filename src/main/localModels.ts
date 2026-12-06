/**
 * Finding, choosing and installing a model that runs on this machine.
 *
 * Two parts, and neither can do the other's job:
 *
 * - `llm-checker`, a tool the person may have, reads this computer and ranks
 *   models for it, all on this computer. It is spawned with `--json`, never
 *   scraped from its pretty output. Nothing about the computer leaves it: the
 *   only network reads here are the Ollama registry's sizes for the model
 *   names it picked (withRegistrySizes).
 * - `ollama` actually holds and serves the model.
 *
 * llm-checker is not trusted to answer "can this machine run a model right
 * now": its ollama probe sits behind a `process.exit(1)`, so runtime state is
 * probed here.
 */

import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { spawnPathEnv } from "./daemon/cli.js";

import { startWithoutInheritedDescriptors } from "./inheritedDescriptors.js";
import { readModelDownload, type ModelDownload } from "./ollamaManifest.js";

import {
  LOCAL_MODEL_CONTEXT_TOKENS,
  addCandidateOnce,
  ollamaModelUrl,
  tagFromInstallCommand,
  whyNotOffered,
  type LocalHardware,
  type LocalModelCandidate,
  type LocalModelInstallProgress,
  type LocalModelInstallResult,
  type LocalModelScan,
  type LocalRuntimeStatus,
  type ToolProbeResult,
} from "../shared/localModels.js";

const run = promisify(execFile);

const OLLAMA_ORIGIN = "http://127.0.0.1:11434";
const SCAN_TIMEOUT_MS = 90_000;
const PROBE_TIMEOUT_MS = 4_000;
/**
 * How many rows llm-checker is asked for. Generous, because rows that cannot be
 * installed or do not fit are dropped after it answers, and the registry sizes
 * can push a row out (withRegistrySizes).
 */
export const RECOMMENDATION_ROW_LIMIT = 24;
/** Silence allowed while Ollama is fetching (manifest or layers). */
const PULL_IDLE_TIMEOUT_MS = 120_000;
/**
 * Silence allowed while Ollama works on disk: it reports "verifying sha256
 * digest" or "writing manifest" once and then nothing until it is done, and
 * hashing tens of GB on a slow disk takes minutes.
 */
const PULL_LOCAL_PHASE_TIMEOUT_MS = 30 * 60_000;

/**
 * llm-checker is not a dependency of this app; it is a tool the user may have.
 * Resolved through PATH rather than bundled, so a user who upgrades it gets the
 * newer registry without waiting for a desktop release.
 *
 * The lookup must go through `spawnPathEnv()`, not the bare process env. A GUI
 * app launched from Finder or the Dock inherits a minimal PATH that has none of
 * `/opt/homebrew/bin`, `/usr/local/bin` or `~/.local/bin`, so a packaged build
 * would report llm-checker missing on a machine that plainly has it. The daemon
 * bridge already learned this; the same helper is reused here.
 */
export interface LocalModelDeps {
  readonly exec: (
    command: string,
    args: readonly string[],
    timeoutMs: number,
  ) => Promise<string>;
  readonly fetchJson: (url: string, timeoutMs: number) => Promise<unknown>;
}

const defaultExec = async (
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<string> => {
  const { stdout } = await run(command, [...args], {
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
    env: spawnPathEnv(),
  });
  return stdout;
};

const defaultFetchJson = async (
  url: string,
  timeoutMs: number,
): Promise<unknown> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

export const liveLocalModelDeps: LocalModelDeps = {
  exec: defaultExec,
  fetchJson: defaultFetchJson,
};

/**
 * Is a local runtime present, and is it actually serving?
 *
 * The two are separate states. `ollama` on PATH with nothing listening is the
 * common case on a machine that installed it once and rebooted, and the right
 * response there is to start it, not to download it again.
 */
export async function localRuntimeStatus(
  deps: LocalModelDeps = liveLocalModelDeps,
): Promise<LocalRuntimeStatus> {
  let installed = false;
  try {
    await deps.exec("ollama", ["--version"], PROBE_TIMEOUT_MS);
    installed = true;
  } catch {
    installed = false;
  }
  try {
    const version = await deps.fetchJson(
      `${OLLAMA_ORIGIN}/api/version`,
      PROBE_TIMEOUT_MS,
    );
    const text =
      typeof version === "object" && version !== null
        ? String((version as { version?: unknown }).version ?? "")
        : "";
    return { kind: "ready", version: text };
  } catch {
    // Nothing is listening. Whether that is fixable depends on the binary.
    return installed ? { kind: "installed-not-running" } : { kind: "missing" };
  }
}

/** Is llm-checker callable at all? Its absence is a first-class outcome. */
export async function llmCheckerAvailable(
  deps: LocalModelDeps = liveLocalModelDeps,
): Promise<boolean> {
  try {
    await deps.exec("llm-checker", ["--version"], PROBE_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Turn one registry row into a candidate, or null when it cannot be installed.
 *
 * The registry mixes sources: asking for `--runtime ollama` still returns
 * Hugging Face artifacts, and some carry `size_gb: null` and no install
 * command. Those are dropped here rather than shown, because the whole point of
 * the picker is that every row it offers can be acted on.
 */
export function candidateFromRegistryRow(
  row: unknown,
): LocalModelCandidate | null {
  if (typeof row !== "object" || row === null) return null;
  const record = row as Record<string, unknown>;
  const installCommand = asText(record["install_command"]);
  if (installCommand.length === 0) return null;
  const tag = tagFromInstallCommand(installCommand);
  if (tag === null) return null;

  const model = asText(record["model"]);
  if (model.length === 0) return null;
  const params = asNumber(record["params_b"]);
  const quantization = asText(record["quantization"]);

  return {
    id: tag,
    label: params === null ? model : `${model} ${params}B`,
    paramsB: params,
    sizeGb: asNumber(record["size_gb"]),
    // Read from the Ollama registry after the ranking (withRegistrySizes).
    weightsGb: null,
    requiredGb: asNumber(record["required_gb"]),
    tokensPerSecond: asNumber(record["estimated_tps"]),
    quantization: quantization.length > 0 ? quantization : null,
    score: asNumber(record["score"]) ?? 0,
    installCommand,
    tag,
    // The registry writes `download_url` as `ollama://library/<tag>`, which is
    // not a link. The tag is in hand, and the mapping is fixed.
    modelUrl: ollamaModelUrl(tag),
    // The local CLI has no idea. The flow probes the model after install.
    toolCapable: null,
  };
}

/**
 * Field names taken from a real `registry-recommend --json` payload, not from
 * the docs: the hardware block reports `cpuModel`, `effectiveMemory`,
 * `backendName` and `hardwareTier`, and `effectiveMemory` (17 on a 24GB M4 Pro)
 * is the number that decides what fits, not `totalVRAM`.
 */
function hardwareFromScan(value: unknown): LocalHardware {
  const record =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  const memory =
    asNumber(record["effectiveMemory"]) ??
    asNumber(record["totalVRAM"]) ??
    asNumber(record["systemRAM"]) ??
    0;
  return {
    cpu:
      asText(record["cpuModel"]) ||
      asText(record["gpuModel"]) ||
      "this machine",
    memoryGb: memory,
    backend:
      asText(record["backendName"]) ||
      asText(record["bestBackendLabel"]) ||
      asText(record["bestBackend"]) ||
      "CPU",
    // llm-checker writes the tier as "medium_high"; the UI wants words.
    tier: asText(record["hardwareTier"]).replace(/_/g, " ") || "unknown",
  };
}

/**
 * Ask llm-checker what this machine should run.
 *
 * `--limit` is asked for generously and trimmed here, because the limit applies
 * before the filters below: asking for exactly three and dropping one would
 * leave two.
 */
export async function scanLocalModels(
  want: number,
  deps: LocalModelDeps = liveLocalModelDeps,
): Promise<LocalModelScan> {
  const stdout = await deps.exec(
    "llm-checker",
    [
      "registry-recommend",
      "--json",
      // "general" and not "coding": a coding-specialised model is tuned for completion, and the
      // ones that rank highest for it are exactly the ones that cannot return
      // a tool call. This is the CLI's own default, passed explicitly so a
      // newer llm-checker with another default cannot change the question.
      "--category",
      "general",
      "--runtime",
      "ollama",
      "--source",
      "ollama",
      "--limit",
      String(Math.max(want, RECOMMENDATION_ROW_LIMIT)),
    ],
    SCAN_TIMEOUT_MS,
  );
  const parsed: unknown = JSON.parse(stdout);
  const root =
    typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  const rows = Array.isArray(root["recommendations"])
    ? (root["recommendations"] as unknown[])
    : [];

  const hardware = hardwareFromScan(root["hardware"]);
  const candidates: LocalModelCandidate[] = [];
  const byTag = new Map<string, number>();
  let dropped = 0;
  for (const row of rows) {
    const candidate = candidateFromRegistryRow(row);
    if (candidate === null) {
      dropped += 1;
      continue;
    }
    // See whyNotOffered: the registry sizes may still follow.
    if (whyNotOffered(candidate, hardware.memoryGb, { sizeMayFollow: true }) !== null) continue;
    // One row per tag: the registry lists several quantizations of the same
    // model and they would read as three ways to say the same thing.
    // Once full, later rows can still size a held row but add no new tag.
    if (candidates.length >= want && !byTag.has(candidate.tag)) continue;
    addCandidateOnce(candidates, byTag, candidate);
  }

  return {
    hardware,
    candidates,
    droppedWithoutInstall: dropped,
  };
}

/**
 * What this machine should run: llm-checker's pick, sized against the Ollama
 * registry (withRegistrySizes). It reads the computer locally and sends
 * nothing about it anywhere.
 */
export async function scanModels(
  want: number,
  deps: LocalModelDeps = liveLocalModelDeps,
  readDownload: (tag: string) => Promise<ModelDownload | null> = readModelDownload,
): Promise<LocalModelScan> {
  const scan = await scanLocalModels(RECOMMENDATION_ROW_LIMIT, deps);
  return await withRegistrySizes(scan, want, readDownload);
}

/**
 * Replace the recommender's size estimates with what the Ollama registry will
 * actually send, drop what no longer fits, and keep `want`.
 *
 * The estimates run 15 to 34% low for Ollama's library (deepseek-r1:7b is
 * offered as 3.5 GB and pulled as 4.68 GB), and that is the number the user
 * agrees to before the download starts. A size that cannot be read keeps the
 * estimate: offline, llm-checker still answers.
 */
export async function withRegistrySizes(
  scan: LocalModelScan,
  want: number,
  readDownload: (tag: string) => Promise<ModelDownload | null> = readModelDownload,
): Promise<LocalModelScan> {
  const fitted: LocalModelCandidate[] = [];
  // Read at most 24 rows, three at once. Finish each batch in
  // ranking order and stop as soon as the requested number really fits.
  for (let index = 0; index < Math.min(scan.candidates.length, RECOMMENDATION_ROW_LIMIT) && fitted.length < want; index += 3) {
    const batch = scan.candidates.slice(index, index + 3);
    const sized = await Promise.all(batch.map(async (candidate): Promise<LocalModelCandidate> => {
      const download = await readDownload(candidate.tag).catch(() => null);
      return download === null ? candidate : {
        ...candidate,
        sizeGb: Math.round(download.totalBytes / 1e8) / 10,
        weightsGb: download.modelBytes / 1e9,
      };
    }));
    for (const candidate of sized) {
      if (whyNotOffered(candidate, scan.hardware.memoryGb) === null) fitted.push(candidate);
      if (fitted.length === want) break;
    }
  }
  return {
    ...scan,
    candidates: fitted,
  };
}

/**
 * Can a recommendation be produced at all? Only with llm-checker on this
 * computer. False means the local card has no way to answer.
 */
export async function recommendationsAvailable(
  deps: LocalModelDeps = liveLocalModelDeps,
): Promise<boolean> {
  return await llmCheckerAvailable(deps);
}

/**
 * Pull a model, reporting progress as it goes.
 *
 * Driven through ollama's HTTP API rather than `ollama pull`, because the API
 * emits one JSON object per progress update with real byte counts, while the
 * CLI paints a terminal progress bar that would have to be scraped.
 *
 * `onProgress` is called with a null fraction until ollama reports a total:
 * the manifest and digest phases have no size, and inventing 0% for them makes
 * a stalled download look identical to a starting one.
 */
export async function installModel(
  tag: string,
  onProgress: (progress: LocalModelInstallProgress) => void,
  options: {
    readonly signal?: AbortSignal;
    readonly origin?: string;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<LocalModelInstallResult> {
  const origin = options.origin ?? OLLAMA_ORIGIN;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const cancelFromCaller = (): void => controller.abort();
  options.signal?.addEventListener("abort", cancelFromCaller, { once: true });
  if (options.signal?.aborted) controller.abort();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let idleReject: (reason: Error) => void = () => {};
  let timedOut = false;
  let connected = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const idle = new Promise<never>((_resolve, reject) => { idleReject = reject; });
  let idleLimitMs = PULL_IDLE_TIMEOUT_MS;
  const resetIdle = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      void reader?.cancel().catch(() => {});
      idleReject(new Error("no progress"));
    }, idleLimitMs);
  };
  resetIdle();
  try {
    const response = await Promise.race([doFetch(`${origin}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: tag, stream: true }),
      signal: controller.signal,
    }), idle]);
    connected = true;
    if (!response.ok || response.body === null) {
      return { ok: false, reason: `The download failed (HTTP ${response.status}).` };
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let lastError = "";
    let completed = false;
    const processLine = (line: string): void => {
      // Success is Ollama's last word; anything after it is not about this pull.
      if (line.length === 0 || completed) return;
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { return; }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
      const event = parsed as Record<string, unknown>;
      const failure = asText(event["error"]);
      if (failure.length > 0) lastError = failure;
      const status = asText(event["status"]);
      if (status === "success") completed = true;
      // "pulling manifest" and "pulling <digest>" fetch over the network;
      // verifying, writing and removing layers are local and silent.
      if (status.length > 0) {
        idleLimitMs = /^pulling\b/i.test(status) ? PULL_IDLE_TIMEOUT_MS : PULL_LOCAL_PHASE_TIMEOUT_MS;
      }
      const total = asNumber(event["total"]);
      const progressBytes = asNumber(event["completed"]);
      resetIdle();
      onProgress({
        tag,
        fraction: total !== null && total > 0 && progressBytes !== null
          ? Math.min(1, progressBytes / total)
          : null,
        status: status || "downloading",
      });
    };
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), idle]);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // Newline-delimited JSON; a chunk can split an object in half.
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        processLine(line);
      }
      // Success is Ollama's last word; do not wait on a stream it has not closed.
      if (completed) {
        void reader.cancel().catch(() => {});
        break;
      }
    }
    processLine((buffer + decoder.decode()).trim());
    if (timedOut) return { ok: false, reason: "The download stopped after no progress. Try again." };
    if (lastError.length > 0) return { ok: false, reason: lastError };
    return completed
      ? { ok: true, tag }
      : { ok: false, reason: "The download stopped before it finished." };
  } catch (error) {
    return {
      ok: false,
      reason: timedOut
        ? "The download stopped after no progress. Try again."
        : options.signal?.aborted || (error instanceof Error && error.name === "AbortError")
          ? "cancelled"
          : connected ? "The download stopped before it finished." : "Could not reach the local model runtime.",
    };
  } finally {
    clearTimeout(idleTimer);
    options.signal?.removeEventListener("abort", cancelFromCaller);
  }
}

/**
 * Start the runtime that is installed but not listening.
 *
 * Detached and unref'd: the model server has to outlive whatever triggered it,
 * and a child tied to this process would die with the app mid-download. So it
 * also starts holding none of the app's descriptors (inheritedDescriptors.ts).
 */
export async function startLocalRuntime(
  deps: LocalModelDeps = liveLocalModelDeps,
  spawnDetached: (command: string, args: readonly string[]) => void = (
    command,
    args,
  ) => {
    const env = spawnPathEnv();
    const start = startWithoutInheritedDescriptors(command, args, env);
    const child = spawn(start.command, start.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env,
    });
    child.unref();
  },
): Promise<LocalRuntimeStatus> {
  const before = await localRuntimeStatus(deps);
  if (before.kind !== "installed-not-running") return before;
  spawnDetached("ollama", ["serve"]);
  // The server needs a moment to bind before it answers.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const status = await localRuntimeStatus(deps);
    if (status.kind === "ready") return status;
  }
  return await localRuntimeStatus(deps);
}

let runtimeStart: Promise<LocalRuntimeStatus> | null = null;

/**
 * startLocalRuntime, shared by callers that ask while a start is under way.
 *
 * The app starts a stopped runtime when it opens (localRuntimeAutostart.ts)
 * and the local-model flow starts it too. A user who picks the card while the
 * launch start is still waiting for the server to bind would otherwise spawn a
 * second `ollama serve`, which loses the race for the port and exits.
 */
export function startLocalRuntimeShared(
  start: () => Promise<LocalRuntimeStatus> = () => startLocalRuntime(),
): Promise<LocalRuntimeStatus> {
  runtimeStart ??= start().finally(() => {
    runtimeStart = null;
  });
  return runtimeStart;
}

/**
 * Evidence that Ollama ran the model: generated text, reasoning text (thinking
 * models return it apart from the answer), or a positive generated-token
 * count.
 */
function producedOutput(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const record = payload as { message?: { content?: unknown; thinking?: unknown }; eval_count?: unknown };
  const hasText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;
  return hasText(record.message?.content) || hasText(record.message?.thinking)
    || (typeof record.eval_count === "number" && record.eval_count > 0);
}

/**
 * Load the model once, the way the app will run it, and ask for a tool call.
 *
 * This is the first time the model is loaded at all, so it answers two
 * questions and keeps them apart:
 *
 * - Does it run here? It is loaded with the context the app configures
 *   (`num_ctx`), because a model that fits at Ollama's default 4,096 tokens can
 *   still fail at 32,768, and the first chat would reload it at 32,768 anyway.
 *   A refusal to load comes back as `load-failed` with Ollama's own reason,
 *   typically "model requires more system memory".
 * - Does it return a native structured call? That is `tools` or `no-tools`.
 *   It only observes Ollama's `tool_calls` field; it does not exercise Core's
 *   recovery of schema-valid text-form calls, so `no-tools` is a caveat and
 *   not proof that the model cannot use AgenC's tools.
 *
 * A probe that could not run at all is `unknown`, not capable: nothing loaded,
 * so nothing about the model can be claimed.
 */
export async function probeToolCalling(
  tag: string,
  options: {
    readonly origin?: string;
    readonly fetchImpl?: typeof fetch;
    readonly timeoutMs?: number;
  } = {},
): Promise<ToolProbeResult> {
  const origin = options.origin ?? OLLAMA_ORIGIN;
  const doFetch = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
  try {
    const ask = async (withTools: boolean): Promise<{ response: Response; payload: unknown }> => {
      const body: Record<string, unknown> = {
        model: tag,
        stream: false,
        options: { num_ctx: LOCAL_MODEL_CONTEXT_TOKENS },
        messages: [{ role: "user", content: withTools ? "What is 2+2? Use the calc tool." : "What is 2+2? Reply with the answer." }],
      };
      if (withTools) body["tools"] = [
          {
            type: "function",
            function: {
              name: "calc",
              description: "Evaluate an arithmetic expression",
              parameters: {
                type: "object",
                properties: { expr: { type: "string" } },
                required: ["expr"],
              },
            },
          },
        ];
      const response = await doFetch(`${origin}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify(body),
      });
      return { response, payload: await response.json().catch(() => null) };
    };
    let { response, payload } = await ask(true);
    const record =
      typeof payload === "object" && payload !== null
        ? (payload as { error?: unknown; message?: { tool_calls?: unknown; content?: unknown } })
        : {};
    if (!response.ok) {
      const reason = asText(record.error);
      // Ollama refuses tools up front, with a 400, for a template that has no
      // place for them. Check plain generation before claiming it can load.
      if (response.status === 400 && /does not support tools/i.test(reason)) {
        ({ response, payload } = await ask(false));
        const plain = typeof payload === "object" && payload !== null
          ? (payload as { error?: unknown; message?: { content?: unknown } })
          : {};
        if (!response.ok) {
          return {
            kind: "load-failed",
            reason: asText(plain.error) || `Ollama answered HTTP ${response.status}`,
          };
        }
        return producedOutput(payload) ? { kind: "no-tools" } : { kind: "unknown" };
      }
      return {
        kind: "load-failed",
        reason: reason.length > 0 ? reason : `Ollama answered HTTP ${response.status}`,
      };
    }
    const calls = record.message?.tool_calls;
    if (Array.isArray(calls) && calls.length > 0) return { kind: "tools" };
    return producedOutput(payload) ? { kind: "no-tools" } : { kind: "unknown" };
  } catch {
    return { kind: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}

/** Models already on this machine, so an installed pick can skip the download. */
export async function installedTags(
  deps: LocalModelDeps = liveLocalModelDeps,
): Promise<readonly string[]> {
  try {
    const payload = await deps.fetchJson(
      `${OLLAMA_ORIGIN}/api/tags`,
      PROBE_TIMEOUT_MS,
    );
    const models =
      typeof payload === "object" && payload !== null
        ? (payload as { models?: unknown }).models
        : undefined;
    if (!Array.isArray(models)) return [];
    return models
      .map((entry) =>
        typeof entry === "object" && entry !== null
          ? asText((entry as Record<string, unknown>)["name"])
          : "",
      )
      .filter((name) => name.length > 0);
  } catch {
    return [];
  }
}
