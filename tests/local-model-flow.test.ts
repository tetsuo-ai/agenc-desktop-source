/**
 * Every branch that can stop the local-model flow, and the one that finishes.
 * No Electron, no ollama, no download: the flow's I/O is injected.
 */
import { describe, expect, it } from "vitest";

import {
  LOCAL_MODEL_PROMPT,
  readableFlowError,
  runLocalModelFlow,
  type FlowNarration,
  type LocalModelFlowIo,
} from "../src/renderer/src/localModelFlow.js";
import type {
  LocalModelCandidate,
  LocalModelScan,
  RuntimeInstallOption,
} from "../src/shared/localModels.js";

const candidate = (over: Partial<LocalModelCandidate> = {}): LocalModelCandidate => ({
  id: "yi:6b-200k-q5_0",
  label: "yi 6B",
  sizeGb: 3.8,
  requiredGb: 4.3,
  tokensPerSecond: 40.5,
  quantization: "Q5_K_M",
  score: 90.1,
  installCommand: "ollama pull yi:6b-200k-q5_0",
  tag: "yi:6b-200k-q5_0",
  modelUrl: "https://ollama.com/library/yi:6b-200k-q5_0",
  toolCapable: true,
  ...over,
});

const ollamaOption = (over: Partial<RuntimeInstallOption> = {}): RuntimeInstallOption => ({
  kind: "ollama",
  label: "Ollama",
  note: "installs here, then downloads your model",
  method: "brew",
  url: "https://ollama.com/download",
  automatic: true,
  ...over,
});

const scan = (candidates: readonly LocalModelCandidate[]): LocalModelScan => ({
  hardware: {
    cpu: "Apple M4 Pro",
    memoryGb: 17,
    backend: "Apple Metal",
    tier: "medium high",
  },
  candidates,
  droppedWithoutInstall: 0,
});

function harness(over: Partial<LocalModelFlowIo> = {}): {
  readonly io: LocalModelFlowIo;
  readonly said: FlowNarration[];
  readonly used: string[];
  readonly steps: (string | null)[];
} {
  const said: FlowNarration[] = [];
  const used: string[] = [];
  const steps: (string | null)[] = [];
  const io: LocalModelFlowIo = {
    say: (line) => said.push(line),
    step: (label) => steps.push(label),
    checkerAvailable: async () => true,
    runtimeStatus: async () => ({ kind: "ready", version: "0.12.3" }),
    startRuntime: async () => ({ kind: "ready", version: "0.12.3" }),
    scan: async () => scan([candidate()]),
    choose: async (options) => options[0] ?? null,
    install: async (tag) => ({ ok: true, tag }),
    verifyToolCalling: async () => ({ kind: "tools" }),
    runtimeOptions: async () => [ollamaOption()],
    chooseRuntime: async (options) => options[0] ?? null,
    installRuntime: async () => ({ ok: true }),
    useModel: async (chosen) => {
      used.push(chosen.tag);
    },
    installedTags: async () => [],
    ...over,
  };
  return { io, said, used, steps };
}

const texts = (said: readonly FlowNarration[]): string =>
  said.map((line) => line.text).join(" | ");

describe("the local model flow", () => {
  it("opens with the prompt the user appears to have sent", async () => {
    const { io, said } = harness();
    await runLocalModelFlow(io);
    expect(said[0]).toEqual({ kind: "user", text: LOCAL_MODEL_PROMPT });
  });

  it("installs the chosen model and points the app at it", async () => {
    const { io, said, used } = harness();
    const outcome = await runLocalModelFlow(io);
    expect(outcome).toEqual({ kind: "installed", tag: "yi:6b-200k-q5_0" });
    expect(used).toEqual(["yi:6b-200k-q5_0"]);
    expect(texts(said)).toContain("Apple M4 Pro, 17 GB usable, Apple Metal");
  });

  it("starts a runtime that is installed but stopped", async () => {
    // The common case on a machine that installed ollama and rebooted.
    let started = false;
    const { io, said } = harness({
      runtimeStatus: async () => ({ kind: "installed-not-running" }),
      startRuntime: async () => {
        started = true;
        return { kind: "ready", version: "0.12.3" };
      },
    });
    const outcome = await runLocalModelFlow(io);
    expect(started).toBe(true);
    expect(outcome.kind).toBe("installed");
  });

  it("offers to install a runtime rather than sending the user away", async () => {
    // The old behaviour named a website and gave up, which is the least
    // useful moment to hand someone a homework assignment.
    let installed: string | null = null;
    const { io } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      startRuntime: async () => ({ kind: "ready", version: "0.12.3" }),
      installRuntime: async (option) => {
        installed = option.kind;
        return { ok: true };
      },
    });
    const outcome = await runLocalModelFlow(io);
    expect(installed).toBe("ollama");
    expect(outcome.kind).toBe("installed");
  });

  it("recommends before it asks about a runtime, not after", async () => {
    // The point of the reorder: a machine with nothing installed still gets
    // told what it should run. llm-checker does not need a runtime to answer.
    const order: string[] = [];
    const { io } = harness({
      runtimeStatus: async () => {
        order.push("runtime");
        return { kind: "missing" };
      },
      startRuntime: async () => ({ kind: "ready", version: "0.12.3" }),
      scan: async () => {
        order.push("scan");
        return scan([candidate()]);
      },
      choose: async (options) => {
        order.push("choose");
        return options[0] ?? null;
      },
    });
    await runLocalModelFlow(io);
    expect(order).toEqual(["scan", "choose", "runtime"]);
  });

  it("names the model it is installing a runtime for", async () => {
    let asked: readonly RuntimeInstallOption[] = [];
    const { io } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      startRuntime: async () => ({ kind: "ready", version: "0.12.3" }),
      chooseRuntime: async (options) => {
        asked = options;
        return options[0] ?? null;
      },
    });
    await runLocalModelFlow(io);
    expect(asked.map((option) => option.kind)).toEqual(["ollama"]);
  });

  it("ends cleanly when the user will not install a runtime", async () => {
    const { io, said, used } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      chooseRuntime: async () => null,
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome).toEqual({ kind: "declined" });
    expect(used).toEqual([]);
    expect(texts(said)).toContain("Nothing installed");
  });

  it("reports a runtime install that failed", async () => {
    const { io, said } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      installRuntime: async () => ({ ok: false, reason: "brew exited 1" }),
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("brew exited 1");
  });

  it("treats a download-page handoff as a pause, not a failure", async () => {
    // Opening a page is not an error, it is the rest being out of our hands.
    const { io, said } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      runtimeOptions: async () => [
        ollamaOption({ method: "download", automatic: false, note: "opens the download page" }),
      ],
      installRuntime: async () => ({ ok: false, reason: "opened https://ollama.com/download" }),
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("Finish installing Ollama");
    expect(said.some((line) => line.kind === "error")).toBe(false);
  });

  it("stops when there is nothing it could install", async () => {
    const { io, said } = harness({
      runtimeStatus: async () => ({ kind: "missing" }),
      runtimeOptions: async () => [],
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("cannot install one automatically");
  });

  it("stops when a stopped runtime refuses to start", async () => {
    const { io } = harness({
      runtimeStatus: async () => ({ kind: "installed-not-running" }),
      startRuntime: async () => ({ kind: "installed-not-running" }),
    });
    expect((await runLocalModelFlow(io)).kind).toBe("blocked");
  });

  it("stops when llm-checker is missing, and says how to get it", async () => {
    const { io, said } = harness({ checkerAvailable: async () => false });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("npm i -g llm-checker");
    // Nothing is asked of a service any more, so the internet is no fix.
    expect(texts(said)).toContain("runs on this computer and sends nothing about it");
    expect(texts(said)).not.toMatch(/internet|reachable/i);
  });

  it("reports a scan that throws instead of dying silently", async () => {
    const { io, said } = harness({
      scan: async () => {
        throw new Error("registry unreachable");
      },
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("registry unreachable");
  });

  it("blames the recommendation, in plain words, when the recommender fails", async () => {
    // What the renderer actually receives across IPC when the main process
    // throws. Printed as is, the chat read "The hardware scan failed: Error
    // invoking remote method 'agenc:localModels:scan': Error: Could not reach
    // the model service." The hardware was read fine; the recommender was not.
    const { io, said } = harness({
      scan: async () => {
        throw new Error(
          "Error invoking remote method 'agenc:localModels:scan': Error: Could not reach the model service.",
        );
      },
    });
    expect((await runLocalModelFlow(io)).kind).toBe("blocked");
    expect(texts(said)).toContain("The model recommendation failed: Could not reach the model service.");
    expect(texts(said)).not.toContain("Error invoking remote method");
    expect(texts(said)).not.toContain("hardware scan");
  });

  it("says so when nothing fits, rather than showing an empty picker", async () => {
    const { io, said } = harness({ scan: async () => scan([]) });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(texts(said)).toContain("No model in the registry fits");
  });

  it("ends cleanly when the user takes none of them", async () => {
    const { io, said, used } = harness({ choose: async () => null });
    const outcome = await runLocalModelFlow(io);
    expect(outcome).toEqual({ kind: "declined" });
    expect(used).toEqual([]);
    expect(texts(said)).toContain("Nothing installed");
  });

  it("does not send a declining user to Settings, which cannot set up a model", async () => {
    // Settings > Providers lists models already pulled into Ollama. It cannot
    // recommend or download one, so the pointer led nowhere on a first run.
    for (const over of [{ choose: async () => null }, { runtimeStatus: async () => ({ kind: "missing" as const }), chooseRuntime: async () => null }]) {
      const { io, said } = harness(over);
      await runLocalModelFlow(io);
      expect(texts(said)).not.toContain("Settings");
    }
  });

  it("writes nothing to the chat when the model is already there", async () => {
    // The composer names the model once it is switched, and a line saying the
    // same thing is the app telling the user what is already on screen.
    const { io, said } = harness({ installedTags: async () => ["yi:6b-200k-q5_0"] });
    await runLocalModelFlow(io);
    expect(texts(said)).not.toContain("Now using");
  });

  it("skips the download for a model already installed", async () => {
    let installs = 0;
    const { io, said, used } = harness({
      installedTags: async () => ["yi:6b-200k-q5_0"],
      install: async (tag) => {
        installs += 1;
        return { ok: true, tag };
      },
    });
    const outcome = await runLocalModelFlow(io);
    expect(installs).toBe(0);
    expect(used).toEqual(["yi:6b-200k-q5_0"]);
    expect(outcome.kind).toBe("installed");
  });

  it("asks what is installed after starting a stopped runtime, not before", async () => {
    // A stopped Ollama lists nothing. Asking before it was started made a model
    // already on disk look missing, and the flow pulled it again, which fails
    // outright offline.
    let running = false;
    let installs = 0;
    const { io, used } = harness({
      runtimeStatus: async () => ({ kind: "installed-not-running" }),
      startRuntime: async () => {
        running = true;
        return { kind: "ready", version: "0.32.5" };
      },
      installedTags: async () => (running ? ["yi:6b-200k-q5_0"] : []),
      install: async (tag) => {
        installs += 1;
        return { ok: true, tag };
      },
    });
    expect((await runLocalModelFlow(io)).kind).toBe("installed");
    expect(installs).toBe(0);
    expect(used).toEqual(["yi:6b-200k-q5_0"]);
  });

  it("recognises a model Ollama lists under :latest", async () => {
    let installs = 0;
    const { io } = harness({
      scan: async () => scan([candidate({ id: "llama3.2", tag: "llama3.2", label: "llama3.2" })]),
      installedTags: async () => ["llama3.2:latest"],
      install: async (tag) => {
        installs += 1;
        return { ok: true, tag };
      },
    });
    expect((await runLocalModelFlow(io)).kind).toBe("installed");
    expect(installs).toBe(0);
  });

  it("treats a cancelled download as a decision, not a failure", async () => {
    const { io, said, used } = harness({
      install: async () => ({ ok: false, reason: "cancelled" }),
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome).toEqual({ kind: "declined" });
    expect(used).toEqual([]);
    expect(said.some((line) => line.kind === "error")).toBe(false);
  });

  it("reports a failed download as an error and installs nothing", async () => {
    const { io, said, used } = harness({
      install: async () => ({ ok: false, reason: "no space left on device" }),
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(used).toEqual([]);
    expect(texts(said)).toContain("no space left on device");
  });

  it("names the source before pulling a few gigabytes down", async () => {
    const { io, said } = harness();
    await runLocalModelFlow(io);
    expect(texts(said)).toContain(
      "Downloading yi 6B from https://ollama.com/library/yi:6b-200k-q5_0",
    );
  });

  it("says nothing about a source it does not have", async () => {
    const { io, said } = harness({
      scan: async () => scan([candidate({ modelUrl: null })]),
    });
    await runLocalModelFlow(io);
    expect(texts(said)).not.toContain("Downloading");
  });

  it("keeps a model after a negative native-tools probe without declaring tools impossible", async () => {
    // Not a rejection: a machine whose only options are small deserves one of
    // them rather than nothing.
    const { io, said, used } = harness({ verifyToolCalling: async () => ({ kind: "no-tools" }) });
    const outcome = await runLocalModelFlow(io);
    expect(outcome).toEqual({ kind: "installed", tag: "yi:6b-200k-q5_0" });
    expect(used).toEqual(["yi:6b-200k-q5_0"]);
    expect(texts(said)).toContain("did not confirm native tool calling in this check");
    expect(texts(said)).toContain("recover valid text-form tool calls");
    expect(texts(said)).toContain("tool use may still be unreliable");
    expect(texts(said)).not.toContain("cannot return tool calls");
    expect(texts(said)).not.toContain("print the call instead of making it");
    // A limitation, not a failure.
    expect(said.some((line) => line.kind === "error")).toBe(false);
  });

  it("says nothing about tools when the model has them", async () => {
    const { io, said } = harness();
    await runLocalModelFlow(io);
    expect(texts(said)).not.toContain("did not confirm native tool calling");
  });

  it("keeps the same reliability caveat for an already-installed model", async () => {
    const { io, said } = harness({
      installedTags: async () => ["yi:6b-200k-q5_0"],
      verifyToolCalling: async () => ({ kind: "no-tools" }),
    });
    expect((await runLocalModelFlow(io)).kind).toBe("installed");
    expect(texts(said)).toContain("tool use may still be unreliable");
    expect(texts(said)).not.toContain("keep it to questions");
  });

  it("starts the model before making it the app's model", async () => {
    // The check is the first time the model is loaded. Switching the app to it
    // first meant a model that could not start was already the default.
    const order: string[] = [];
    const { io } = harness({
      verifyToolCalling: async () => {
        order.push("verify");
        return { kind: "tools" };
      },
      useModel: async () => {
        order.push("use");
      },
    });
    await runLocalModelFlow(io);
    expect(order).toEqual(["verify", "use"]);
  });

  it("does not switch to a model that cannot start on this machine", async () => {
    const { io, said, used } = harness({
      verifyToolCalling: async () => ({
        kind: "load-failed",
        reason: "model requires more system memory (15.2 GiB) than is available (11.8 GiB)",
      }),
    });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(used).toEqual([]);
    expect(texts(said)).toContain("could not start on this machine");
    expect(texts(said)).toContain("model requires more system memory (15.2 GiB)");
    expect(texts(said)).not.toContain("is installed and running");
    expect(said.at(-1)?.kind).toBe("error");
  });

  it("does not switch to an installed model that cannot start either", async () => {
    const { io, said, used } = harness({
      installedTags: async () => ["yi:6b-200k-q5_0"],
      verifyToolCalling: async () => ({ kind: "load-failed", reason: "out of memory" }),
    });
    expect((await runLocalModelFlow(io)).kind).toBe("blocked");
    expect(used).toEqual([]);
    expect(texts(said)).toContain("out of memory");
  });

  it("keeps the previous default when the generation check times out", async () => {
    const { io, said, used } = harness({ verifyToolCalling: async () => ({ kind: "unknown" }) });
    const outcome = await runLocalModelFlow(io);
    expect(outcome.kind).toBe("blocked");
    expect(used).toEqual([]);
    expect(said.at(-1)?.kind).toBe("error");
    expect(texts(said)).toMatch(/try again/i);
  });

  it("offers every candidate the scan returned", async () => {
    let offered: readonly LocalModelCandidate[] = [];
    const three = [
      candidate({ tag: "a:7b", label: "a" }),
      candidate({ tag: "b:7b", label: "b" }),
      candidate({ tag: "c:7b", label: "c" }),
    ];
    const { io } = harness({
      scan: async () => scan(three),
      choose: async (options) => {
        offered = options;
        return options[1] ?? null;
      },
    });
    const outcome = await runLocalModelFlow(io);
    expect(offered.map((c) => c.tag)).toEqual(["a:7b", "b:7b", "c:7b"]);
    expect(outcome).toEqual({ kind: "installed", tag: "b:7b" });
  });
});

describe("errors shown in the setup chat", () => {
  it("drops Electron's IPC wrapper and keeps the reason", () => {
    expect(
      readableFlowError(
        new Error("Error invoking remote method 'agenc:configSet': Error: config is locked"),
        "fallback",
      ),
    ).toBe("config is locked");
    expect(readableFlowError(new Error("plain reason"), "fallback")).toBe("plain reason");
  });

  it("falls back when there is nothing to show", () => {
    expect(readableFlowError("not an error", "fallback")).toBe("fallback");
    expect(readableFlowError(new Error("Error invoking remote method 'x': "), "fallback")).toBe("fallback");
  });
});

describe("the working verb", () => {
  it("reports each step and clears itself when the flow ends", async () => {
    const { io, steps } = harness();
    await runLocalModelFlow(io);
    expect(steps).toContain("reading your hardware");
    expect(steps.some((s) => s?.startsWith("downloading yi 6B"))).toBe(true);
    // A step in progress is a passing state: it must not outlive the flow.
    expect(steps.at(-1)).toBeNull();
  });

  it("stops working while the user is deciding", async () => {
    // The picker is the user's turn, not the flow's, so no verb runs under it.
    let atChoice: (string | null)[] = [];
    const { io, steps } = harness({
      choose: async (options) => {
        atChoice = [...steps];
        return options[0] ?? null;
      },
    });
    await runLocalModelFlow(io);
    expect(atChoice.at(-1)).toBeNull();
  });

  it("clears the verb on every early exit", async () => {
    for (const broken of [
      { checkerAvailable: async () => false },
      { runtimeStatus: async () => ({ kind: "missing" as const }) },
      { scan: async () => { throw new Error("boom"); } },
      { choose: async () => null },
      { install: async () => ({ ok: false as const, reason: "disk full" }) },
    ]) {
      const { io, steps } = harness(broken);
      await runLocalModelFlow(io);
      expect(steps.at(-1), JSON.stringify(Object.keys(broken))).toBeNull();
    }
  });

  it("counts the download in the verb rather than the transcript", async () => {
    const { io, steps, said } = harness({
      install: async (tag, onProgress) => {
        onProgress({ tag, fraction: 0.5, status: "downloading" });
        return { ok: true, tag };
      },
    });
    await runLocalModelFlow(io);
    expect(steps).toContain("downloading yi 6B, 50%");
    expect(texts(said)).not.toContain("50%");
  });
});
