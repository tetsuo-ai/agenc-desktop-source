/**
 * The fixtures here are real `llm-checker registry-recommend --json` output
 * captured from v3.8.1 on an Apple M4 Pro, not invented shapes. Every field
 * name the parser reads is a field the tool actually emits.
 */
import { describe, expect, it } from "vitest";

import {
  candidateFromRegistryRow,
  llmCheckerAvailable,
  localRuntimeStatus,
  scanLocalModels,
  installedTags,
  type LocalModelDeps,
} from "./localModels.js";
import { tagFromInstallCommand } from "../shared/localModels.js";

const HARDWARE = {
  bestBackend: "metal",
  backendName: "Apple Metal",
  totalVRAM: 24,
  effectiveMemory: 17,
  gpuModel: "Apple M4 Pro",
  cpuModel: "Apple M4 Pro",
  systemRAM: 24,
  hardwareTier: "medium_high",
};

const OLLAMA_ROW = {
  model: "yi",
  artifact: "yi:6b-200k-q5_0",
  source: "ollama",
  score: 90.1,
  params_b: 6,
  quantization: "Q5_K_M",
  size_gb: 3.8,
  required_gb: 4.3,
  estimated_tps: 40.5,
  runtime: "ollama",
  install_command: "ollama pull yi:6b-200k-q5_0",
};

/** Real: asking for runtime ollama still returns Hugging Face rows. */
const HUGGINGFACE_ROW = {
  model: "Qwen/Qwen2-1.5B-Instruct-GGUF",
  source: "huggingface",
  score: 90.1,
  size_gb: null,
  install_command: "",
};

const deps = (
  stdout: string,
  overrides: Partial<LocalModelDeps> = {},
): LocalModelDeps => ({
  exec: async () => stdout,
  fetchJson: async () => {
    throw new Error("not reachable");
  },
  ...overrides,
});

describe("reading a model tag out of an install command", () => {
  it("takes the tag from pull and run", () => {
    expect(tagFromInstallCommand("ollama pull yi:6b-200k-q5_0")).toBe(
      "yi:6b-200k-q5_0",
    );
    expect(tagFromInstallCommand("  ollama run phi3:mini  ")).toBe("phi3:mini");
  });

  it("refuses a command shape it does not recognise", () => {
    // Guessing here would configure a model that was never installed.
    expect(tagFromInstallCommand("")).toBeNull();
    expect(tagFromInstallCommand("brew install ollama")).toBeNull();
    expect(tagFromInstallCommand("ollama pull a b")).toBeNull();
    expect(tagFromInstallCommand("huggingface-cli download Qwen/x")).toBeNull();
  });
});

describe("turning a registry row into a candidate", () => {
  it("keeps a row that can actually be installed", () => {
    expect(candidateFromRegistryRow(OLLAMA_ROW)).toEqual({
      id: "yi:6b-200k-q5_0",
      label: "yi 6B",
      // Kept on its own, not only in the label: the context cache it needs
      // grows with it (localModelMemoryGb).
      paramsB: 6,
      sizeGb: 3.8,
      // Unknown until the Ollama registry is asked, after the ranking.
      weightsGb: null,
      requiredGb: 4.3,
      tokensPerSecond: 40.5,
      quantization: "Q5_K_M",
      score: 90.1,
      installCommand: "ollama pull yi:6b-200k-q5_0",
      tag: "yi:6b-200k-q5_0",
      // The registry writes this as `ollama://library/<tag>`, which is not a
      // link. Both paths resolve it the same way so the local fallback shows
      // the same source the service does.
      modelUrl: "https://ollama.com/library/yi:6b-200k-q5_0",
      // Unknown, not false. The local CLI cannot say whether a model returns
      // tool calls, and claiming it cannot would hide it behind a warning it
      // may not deserve. The flow probes the installed model instead.
      toolCapable: null,
    });
  });

  it("drops a row with no install path", () => {
    // The registry ranks these alongside installable ones. Offering one is a
    // dead end for whoever picks it.
    expect(candidateFromRegistryRow(HUGGINGFACE_ROW)).toBeNull();
  });

  it("drops rubbish rather than throwing", () => {
    expect(candidateFromRegistryRow(null)).toBeNull();
    expect(candidateFromRegistryRow("yi")).toBeNull();
    expect(candidateFromRegistryRow({})).toBeNull();
    expect(
      candidateFromRegistryRow({ install_command: "ollama pull x" }),
    ).toBeNull();
  });
});

describe("scanning for candidates", () => {
  const payload = (rows: readonly unknown[]): string =>
    JSON.stringify({ hardware: HARDWARE, recommendations: rows });

  it("reads the hardware block the tool actually emits", async () => {
    const scan = await scanLocalModels(3, deps(payload([OLLAMA_ROW])));
    expect(scan.hardware).toEqual({
      cpu: "Apple M4 Pro",
      // effectiveMemory, not totalVRAM: 17 is what decides what fits.
      memoryGb: 17,
      backend: "Apple Metal",
      tier: "medium high",
    });
  });

  it("returns only installable candidates and counts what it dropped", async () => {
    const scan = await scanLocalModels(
      3,
      deps(payload([OLLAMA_ROW, HUGGINGFACE_ROW, OLLAMA_ROW])),
    );
    expect(scan.candidates.map((c) => c.tag)).toEqual(["yi:6b-200k-q5_0"]);
    expect(scan.droppedWithoutInstall).toBe(1);
  });

  it("never offers the same tag twice", async () => {
    // The registry lists several quantizations of one model; three rows that
    // resolve to one tag would read as three ways to say the same thing.
    const scan = await scanLocalModels(
      3,
      deps(payload([OLLAMA_ROW, { ...OLLAMA_ROW, score: 80 }])),
    );
    expect(scan.candidates).toHaveLength(1);
  });

  it("stops at the number asked for", async () => {
    const rows = ["a", "b", "c", "d", "e"].map((name) => ({
      ...OLLAMA_ROW,
      model: name,
      install_command: `ollama pull ${name}:7b`,
    }));
    const scan = await scanLocalModels(3, deps(payload(rows)));
    expect(scan.candidates).toHaveLength(3);
  });

  it("asks for more rows than it needs", async () => {
    // The tool's --limit applies before the install filter, so asking for
    // exactly three and dropping one would leave two.
    let asked: readonly string[] = [];
    await scanLocalModels(3, {
      exec: async (_command, args) => {
        asked = args;
        return payload([OLLAMA_ROW]);
      },
      fetchJson: async () => ({}),
    });
    const limit = Number(asked[asked.indexOf("--limit") + 1]);
    expect(limit).toBeGreaterThanOrEqual(12);
    expect(asked).toContain("--json");
    expect(asked).toContain("registry-recommend");
  });

  it("offers from the local registry only what the service path would offer", async () => {
    // The same rules on both paths: a FP16 file quoted below its own size, a
    // base model and a Q2_K model are not offered from either.
    const unfit = [
      { ...OLLAMA_ROW, model: "deepseek-r1", params_b: 7, size_gb: 14, required_gb: 4.1, install_command: "ollama pull deepseek-r1:7b-qwen-distill-fp16" },
      { ...OLLAMA_ROW, model: "qwen2.5-coder", params_b: 7, size_gb: 2.1, required_gb: 2.7, install_command: "ollama pull qwen2.5-coder:7b-base-q2_K" },
      { ...OLLAMA_ROW, model: "mistral", params_b: 7, size_gb: 2.1, required_gb: 2.7, install_command: "ollama pull mistral:7b-instruct-q2_K" },
    ];
    const scan = await scanLocalModels(3, deps(payload([...unfit, OLLAMA_ROW])));
    expect(scan.candidates.map((c) => c.tag)).toEqual(["yi:6b-200k-q5_0"]);
    expect(scan.candidates[0]?.paramsB).toBe(6);
  });

  it("asks the local registry for as many rows as the service allows", async () => {
    let asked: readonly string[] = [];
    await scanLocalModels(3, {
      exec: async (_command, args) => {
        asked = args;
        return payload([OLLAMA_ROW]);
      },
      fetchJson: async () => ({}),
    });
    expect(Number(asked[asked.indexOf("--limit") + 1])).toBe(24);
  });
});

describe("local runtime status", () => {
  it("is ready when something answers on the ollama port", async () => {
    const status = await localRuntimeStatus({
      exec: async () => "ollama version 0.1.0",
      fetchJson: async () => ({ version: "0.12.3" }),
    });
    expect(status).toEqual({ kind: "ready", version: "0.12.3" });
  });

  it("separates installed-but-stopped from missing", async () => {
    // This is the common case on a machine that installed ollama and rebooted.
    // Offering to install it again would be the wrong answer.
    const stopped = await localRuntimeStatus({
      exec: async () => "ollama version 0.1.0",
      fetchJson: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(stopped).toEqual({ kind: "installed-not-running" });

    const missing = await localRuntimeStatus({
      exec: async () => {
        throw new Error("command not found");
      },
      fetchJson: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(missing).toEqual({ kind: "missing" });
  });
});

describe("llm-checker presence", () => {
  it("reports absence rather than throwing", async () => {
    expect(
      await llmCheckerAvailable({
        exec: async () => {
          throw new Error("command not found: llm-checker");
        },
        fetchJson: async () => ({}),
      }),
    ).toBe(false);
    expect(
      await llmCheckerAvailable({
        exec: async () => "3.8.1",
        fetchJson: async () => ({}),
      }),
    ).toBe(true);
  });
});

describe("already installed models", () => {
  it("lists the tags ollama holds", async () => {
    const tags = await installedTags({
      exec: async () => "",
      fetchJson: async () => ({
        models: [{ name: "phi3:mini" }, { name: "yi:6b-200k-q5_0" }],
      }),
    });
    expect(tags).toEqual(["phi3:mini", "yi:6b-200k-q5_0"]);
  });

  it("is empty, not broken, when nothing is serving", async () => {
    const tags = await installedTags({
      exec: async () => "",
      fetchJson: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(tags).toEqual([]);
  });
});
