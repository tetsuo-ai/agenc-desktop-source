/**
 * Setting up a local model, as a fixed sequence rather than an agent turn.
 *
 * The user picked a card; from there the steps are known, so nothing here asks
 * a model what to do next. The flow narrates itself into the chat so the work
 * is visible where work is normally visible, and every branch that can stop it
 * stops it with a sentence rather than silence.
 *
 * All I/O is injected, so the whole sequence is testable without Electron,
 * without ollama and without a download.
 */

import type {
  LocalModelCandidate,
  LocalModelInstallProgress,
  LocalModelInstallResult,
  LocalModelScan,
  LocalRuntimeStatus,
  RuntimeInstallOption,
  ToolProbeResult,
} from "../../shared/localModels.js";
import { sameOllamaModel } from "../../shared/localModels.js";

/**
 * What the flow leaves in the chat.
 *
 * Progress is NOT in here. A step in progress is a passing state, so it goes
 * to the ticker the same way a model's working verb does, and disappears when
 * the step is over. Only what is still true afterwards is written down.
 */
export interface FlowNarration {
  readonly kind: "user" | "assistant" | "error";
  readonly text: string;
}

export interface LocalModelFlowIo {
  /** Put a line in the chat. Permanent. */
  readonly say: (line: FlowNarration) => void;
  /**
   * What the flow is doing right now, as a short action phrase, or null when
   * it is doing nothing. Shown as the working verb, not as chat history.
   */
  readonly step: (label: string | null) => void;
  readonly checkerAvailable: () => Promise<boolean>;
  readonly runtimeStatus: () => Promise<LocalRuntimeStatus>;
  readonly startRuntime: () => Promise<LocalRuntimeStatus>;
  readonly scan: () => Promise<LocalModelScan>;
  /** Show the three and wait. Null means the user declined all of them. */
  readonly choose: (
    candidates: readonly LocalModelCandidate[],
  ) => Promise<LocalModelCandidate | null>;
  /** What this machine could install, and how. Empty means nothing to offer. */
  readonly runtimeOptions: () => Promise<readonly RuntimeInstallOption[]>;
  /** Show them and wait. Null means the user would rather not. */
  readonly chooseRuntime: (
    options: readonly RuntimeInstallOption[],
  ) => Promise<RuntimeInstallOption | null>;
  /** Put the runtime on the machine. Resolves to what to say about it. */
  readonly installRuntime: (
    option: RuntimeInstallOption,
  ) => Promise<{ readonly ok: boolean; readonly reason?: string }>;
  readonly install: (
    tag: string,
    onProgress: (progress: LocalModelInstallProgress) => void,
  ) => Promise<LocalModelInstallResult>;
  /** Point the app at the model that was just installed. */
  readonly useModel: (candidate: LocalModelCandidate) => Promise<void>;
  /**
   * Load the model once, as the app will run it, and ask for a tool call.
   *
   * Asked rather than assumed. Nothing in the registry, in Ollama's own
   * capability list, or in the model's template reliably answers whether it
   * returns structured calls, and nothing before this load shows whether it
   * runs on this machine at all.
   */
  readonly verifyToolCalling: (tag: string) => Promise<ToolProbeResult>;
  /**
   * The tags the runtime holds right now, so a second run does not download
   * again. Asked after the runtime is running: a stopped Ollama lists nothing.
   */
  readonly installedTags: () => Promise<readonly string[]>;
}

export type LocalModelFlowOutcome =
  | { readonly kind: "installed"; readonly tag: string }
  | { readonly kind: "declined" }
  | { readonly kind: "blocked"; readonly reason: string };

/** The prompt the user appears to have sent. */
export const LOCAL_MODEL_PROMPT = "find the best model for my hardware";

/**
 * An error's message as the setup chat should show it.
 *
 * Every step of this flow crosses IPC, and Electron rejects an invoke with
 * "Error invoking remote method '<channel>': Error: <message>". That wrapper
 * is plumbing, not a reason, and printed as is it buried the one sentence the
 * user could act on.
 */
export function readableFlowError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const text = error.message
    .replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/u, "")
    .trim();
  return text.length > 0 ? text : fallback;
}

/**
 * Get a runtime ready, asking to install one if there is none.
 *
 * Returns null when there is a runtime to download into, or the outcome the
 * flow should stop with. Split out because the alternative is five more
 * early returns inside an already long sequence.
 */
async function ensureRuntime(
  io: LocalModelFlowIo,
  done: <T>(outcome: T) => T,
): Promise<LocalModelFlowOutcome | null> {
  let status = await io.runtimeStatus();

  // Installed but stopped is fixable without asking the user anything.
  if (status.kind === "installed-not-running") {
    io.step("starting the local runtime");
    status = await io.startRuntime();
  }

  if (status.kind === "missing") {
    const options = await io.runtimeOptions();
    if (options.length === 0) {
      const reason =
        "No local model runtime is installed, and this machine cannot install one automatically. Install Ollama from ollama.com, then choose this again.";
      io.say({ kind: "error", text: reason });
      return done({ kind: "blocked", reason });
    }

    io.step(null);
    const option = await io.chooseRuntime(options);
    if (option === null) {
      io.say({
        kind: "assistant",
        text: "Nothing installed.",
      });
      return done({ kind: "declined" });
    }

    io.step(`installing ${option.label}`);
    const installed = await io.installRuntime(option);
    if (!installed.ok) {
      // A download-page option is not a failure, it is a handoff: the page is
      // open and the rest is out of our hands until they come back.
      const reason = option.automatic
        ? `${option.label} could not be installed: ${installed.reason ?? "unknown error"}`
        : `Finish installing ${option.label}, then choose this again.`;
      io.say({
        kind: option.automatic ? "error" : "assistant",
        text: reason,
      });
      return done({ kind: "blocked", reason });
    }

    io.step(`starting ${option.label}`);
    status = await io.startRuntime();
  }

  if (status.kind !== "ready") {
    const reason =
      "The local model runtime is installed but did not start. Start it and choose this again.";
    io.say({ kind: "error", text: reason });
    return done({ kind: "blocked", reason });
  }
  return null;
}

/**
 * Report the direct Ollama probe, not a blanket verdict on agent capability.
 * Core can recover schema-valid text-form calls to advertised tools, which
 * this native-tool_calls-only probe does not exercise. A failed check still
 * merits a reliability caveat; it neither proves tools impossible nor makes
 * unsupported or malformed model output executable.
 */
function noteToolSupport(
  io: LocalModelFlowIo,
  chosen: LocalModelCandidate,
  probe: ToolProbeResult,
): void {
  if (probe.kind !== "no-tools") return;
  io.say({
    kind: "assistant",
    text: `${chosen.label} did not confirm native tool calling in this check. AgenC can recover valid text-form tool calls, but tool use may still be unreliable; verify results or choose a stronger model for complex tasks.`,
  });
}

/**
 * Load the model before the app is pointed at it.
 *
 * Returns the probe, or the outcome to stop with when the model cannot run
 * here. The order matters: switching first made a model that could not load
 * the app's default, and then reported the failure as a missing tool call.
 */
async function startModel(
  io: LocalModelFlowIo,
  chosen: LocalModelCandidate,
  downloaded: boolean,
): Promise<{ readonly probe: ToolProbeResult } | { readonly stop: LocalModelFlowOutcome }> {
  io.step(`starting ${chosen.label}`);
  const probe = await io.verifyToolCalling(chosen.tag);
  if (probe.kind === "unknown") {
    const reason = `Could not confirm ${chosen.label} can run. Try again.`;
    io.say({ kind: "error", text: reason });
    return { stop: { kind: "blocked", reason } };
  }
  if (probe.kind !== "load-failed") return { probe };
  const reason = `${chosen.label}${downloaded ? " is downloaded but" : ""} could not start on this machine: ${probe.reason}. It was not made the app's model.`;
  io.say({ kind: "error", text: reason });
  return { stop: { kind: "blocked", reason } };
}

function sizeText(candidate: LocalModelCandidate): string {
  return candidate.sizeGb === null
    ? "size unknown"
    : `${candidate.sizeGb.toFixed(1)} GB`;
}

/**
 * The whole sequence.
 *
 * Every early return narrates why. A flow that stops without saying anything
 * leaves the user staring at a chat that did nothing, which is worse than an
 * error, because there is nothing to act on.
 */
export async function runLocalModelFlow(
  io: LocalModelFlowIo,
): Promise<LocalModelFlowOutcome> {
  io.say({ kind: "user", text: LOCAL_MODEL_PROMPT });
  // Whatever happens below, the verb does not outlive the flow.
  const done = <T,>(outcome: T): T => {
    io.step(null);
    return outcome;
  };

  if (!(await io.checkerAvailable())) {
    const reason =
      "Picking a model for this computer needs llm-checker, which runs on this computer and sends nothing about it. Install it with npm i -g llm-checker, then try again.";
    io.say({ kind: "error", text: reason });
    return done({ kind: "blocked", reason });
  }

  // The recommendation comes first, and the runtime after it: llm-checker
  // does not need a runtime to say what this machine should run. The flow used
  // to stop here when ollama was missing, which meant the most interesting
  // answer was withheld from exactly the people who had not set anything up.
  io.step("reading your hardware");
  let scan: LocalModelScan;
  try {
    scan = await io.scan();
  } catch (error) {
    // What fails here is the recommendation: llm-checker could not run or
    // gave an answer that could not be read.
    const detail = readableFlowError(error, "");
    const reason = detail === ""
      ? "The model recommendation failed."
      : `The model recommendation failed: ${detail}`;
    io.say({ kind: "error", text: reason });
    return done({ kind: "blocked", reason });
  }

  const { cpu, memoryGb, backend } = scan.hardware;
  io.say({
    kind: "assistant",
    text: `${cpu}, ${memoryGb} GB usable, ${backend}. Here is what fits.`,
  });

  if (scan.candidates.length === 0) {
    const reason =
      "No model in the registry fits this machine's memory budget.";
    io.say({ kind: "error", text: reason });
    return done({ kind: "blocked", reason });
  }

  io.step(null);
  const chosen = await io.choose(scan.candidates);
  if (chosen === null) {
    io.say({
      kind: "assistant",
      text: "Nothing installed.",
    });
    return done({ kind: "declined" });
  }

  // Now, and only now, does it matter what is on the machine.
  const runtime = await ensureRuntime(io, done);
  if (runtime !== null) return runtime;

  return done(await installAndUse(io, chosen));
}

/** Put a model in place, note what it can do, and report how it went. */
async function installAndUse(
  io: LocalModelFlowIo,
  chosen: LocalModelCandidate,
): Promise<LocalModelFlowOutcome> {
  const done = <T,>(outcome: T): T => outcome;

  // A model already pulled needs no download, and saying so is more honest
  // than showing a progress bar that jumps straight to done.
  const installed = await io.installedTags();
  if (installed.some((tag) => sameOllamaModel(tag, chosen.tag))) {
    const started = await startModel(io, chosen, false);
    if ("stop" in started) return done(started.stop);
    io.step(`using ${chosen.label}`);
    await io.useModel(chosen);
    noteToolSupport(io, chosen, started.probe);
    return done({ kind: "installed", tag: chosen.tag });
  }

  // Say where it comes from before pulling it. A model is a few gigabytes off
  // the internet, and a user is entitled to see the source before it starts.
  if (chosen.modelUrl !== null) {
    io.say({
      kind: "assistant",
      text: `Downloading ${chosen.label} from ${chosen.modelUrl}`,
    });
  }

  io.step(`downloading ${chosen.label}, ${sizeText(chosen)}`);
  const result = await io.install(chosen.tag, (progress) => {
    io.step(
      progress.fraction === null
        ? `downloading ${chosen.label}`
        : `downloading ${chosen.label}, ${Math.round(progress.fraction * 100)}%`,
    );
  });
  if (!result.ok) {
    const reason =
      result.reason === "cancelled"
        ? "Download cancelled. Nothing was installed."
        : `The download failed: ${result.reason}`;
    io.say({
      kind: result.reason === "cancelled" ? "assistant" : "error",
      text: reason,
    });
    return done(
      result.reason === "cancelled"
        ? { kind: "declined" }
        : { kind: "blocked", reason },
    );
  }

  const started = await startModel(io, chosen, true);
  if ("stop" in started) return done(started.stop);
  io.step(`using ${chosen.label}`);
  await io.useModel(chosen);
  io.say({
    kind: "assistant",
    text: `${chosen.label} is installed and running on this machine. It is now the model this app uses.`,
  });
  noteToolSupport(io, chosen, started.probe);
  return done({ kind: "installed", tag: chosen.tag });
}
