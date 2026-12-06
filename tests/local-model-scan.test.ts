/**
 * How the local model card picks: llm-checker on this computer, then the
 * Ollama registry's real sizes. No service is asked.
 */
import { describe, expect, it } from "vitest";

import { recommendationsAvailable, scanLocalModels, scanModels } from "../src/main/localModels.js";
import type { LocalModelDeps } from "../src/main/localModels.js";
import type { ModelDownload } from "../src/main/ollamaManifest.js";

const LOCAL_ROWS = {
  hardware: { cpuModel: "Apple M4 Pro", effectiveMemory: 17, backendName: "Apple Metal" },
  recommendations: [
    {
      model: "local-pick",
      params_b: 7,
      size_gb: 3.5,
      score: 70,
      install_command: "ollama pull local-pick:7b",
    },
  ],
};

/** llm-checker present, answering with `body`. */
function localDeps(body: unknown = LOCAL_ROWS, over: Partial<LocalModelDeps> = {}): LocalModelDeps {
  return {
    exec: async (command) => {
      if (command !== "llm-checker") throw new Error("ENOENT");
      return JSON.stringify(body);
    },
    fetchJson: async () => {
      throw new Error("not used");
    },
    ...over,
  };
}

/** llm-checker absent. */
const noLocalDeps: LocalModelDeps = {
  exec: async () => {
    throw new Error("ENOENT");
  },
  fetchJson: async () => {
    throw new Error("not used");
  },
};

const unread = async (): Promise<ModelDownload | null> => null;

describe("picking with llm-checker", () => {
  it("uses llm-checker's answer", async () => {
    const scan = await scanModels(3, localDeps(), unread);
    expect(scan.candidates[0]?.tag).toBe("local-pick:7b");
    expect(scan.hardware.cpu).toBe("Apple M4 Pro");
  });

  it("fails plainly when llm-checker is not there", async () => {
    await expect(scanModels(3, noLocalDeps, unread)).rejects.toThrow(/ENOENT/);
  });

  it("treats an empty answer as an answer", async () => {
    const scan = await scanModels(3, localDeps({ recommendations: [] }), unread);
    expect(scan.candidates).toEqual([]);
  });

  it("asks for general models, not coding ones", async () => {
    // A coding-specialised model is tuned for completion and cannot return a
    // tool call, so it cannot drive this app.
    let args: readonly string[] = [];
    await scanModels(
      3,
      localDeps(LOCAL_ROWS, {
        exec: async (command, passed) => {
          if (command !== "llm-checker") throw new Error("ENOENT");
          args = passed;
          return JSON.stringify(LOCAL_ROWS);
        },
      }),
      unread,
    );
    expect(args).toContain("--category");
    expect(args[args.indexOf("--category") + 1]).toBe("general");
  });

  it("carries a link to the model's page", async () => {
    const scan = await scanModels(3, localDeps(), unread);
    expect(scan.candidates[0]?.modelUrl).toBe(
      "https://ollama.com/library/local-pick:7b",
    );
  });
});

describe("sizing the offer from the registry the model comes from", () => {
  const reply = (usableGb: number, rows: readonly Record<string, unknown>[]) => ({
    hardware: { cpuModel: "Apple M1", effectiveMemory: usableGb, backendName: "Apple Metal" },
    recommendations: rows,
  });
  const row = (tag: string, paramsB: number, sizeGb: number, requiredGb: number) => ({
    model: tag.split(":")[0],
    params_b: paramsB,
    size_gb: sizeGb,
    required_gb: requiredGb,
    install_command: `ollama pull ${tag}`,
  });
  /** Real manifest totals, read from registry.ollama.ai on 2026-09-23. */
  const REAL: Record<string, number> = {
    "deepseek-r1:7b": 4_683_074_953,
    "mistral:7b": 4_372_824_384,
    "llama3.2:3b-instruct-q6_K": 2_643_830_368,
    "qwen2.5:3b-instruct-q6_K": 2_538_000_000,
    "smollm2:1.7b-instruct-q6_K": 1_400_000_000,
  };
  const registry = async (tag: string): Promise<ModelDownload | null> =>
    REAL[tag] === undefined ? null : { totalBytes: REAL[tag], modelBytes: REAL[tag] - 2_000 };

  it("shows the size the registry will actually send", async () => {
    // The recommender said 3.5 GB; the pull is 4.68 GB.
    const answer = reply(17, [row("deepseek-r1:7b", 7, 3.5, 4.1)]);
    const scan = await scanModels(3, localDeps(answer), registry);
    expect(scan.candidates[0]?.sizeGb).toBe(4.7);
  });

  it("re-checks the fit with the real weights, and fills the gap from further down", async () => {
    // 6 GB usable. On the estimate a 7B model fits (5.7 GB at 32k); on its
    // real 4.68 GB of weights it needs about 7.0 and does not.
    const answer = reply(6, [
      row("deepseek-r1:7b", 7, 3.5, 4.1),
      row("llama3.2:3b-instruct-q6_K", 3, 2.3, 2.7),
      row("qwen2.5:3b-instruct-q6_K", 3, 2.3, 2.7),
      row("smollm2:1.7b-instruct-q6_K", 1.7, 1.3, 1.7),
    ]);
    const scan = await scanModels(3, localDeps(answer), registry);
    expect(scan.candidates.map((c) => c.tag)).toEqual([
      "llama3.2:3b-instruct-q6_K",
      "qwen2.5:3b-instruct-q6_K",
      "smollm2:1.7b-instruct-q6_K",
    ]);
  });

  it("continues beyond six estimated fits until real weights yield three offers", async () => {
    const rows = Array.from({ length: 6 }, (_, index) => row(`oversized${index}:7b`, 7, 3.5, 4.1));
    rows.push(row("viable1:3b", 3, 2.3, 2.7), row("viable2:3b", 3, 2.3, 2.7), row("viable3:3b", 3, 2.3, 2.7));
    const answer = reply(6, rows);
    let active = 0;
    let peak = 0;
    const checked: string[] = [];
    const read = async (tag: string): Promise<ModelDownload> => {
      checked.push(tag);
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      const bytes = tag.startsWith("oversized") ? 4_700_000_000 : 2_500_000_000;
      return { totalBytes: bytes, modelBytes: bytes };
    };
    const scan = await scanModels(3, localDeps(answer), read);
    expect(scan.candidates.map((candidate) => candidate.tag)).toEqual(["viable1:3b", "viable2:3b", "viable3:3b"]);
    expect(checked).toContain("viable3:3b");
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("reads the registry for a row that came with no size estimate", async () => {
    const bare = (tag: string) => ({ model: tag.split(":")[0], install_command: `ollama pull ${tag}` });
    const answer = reply(17, [bare("sized:3b"), bare("unsized:3b")]);
    const read = async (tag: string): Promise<ModelDownload | null> =>
      tag === "sized:3b" ? { totalBytes: 2_500_000_000, modelBytes: 2_400_000_000 } : null;
    const scan = await scanModels(3, localDeps(answer), read);
    // The first fits on its real weights; the second never gets a size, so
    // nothing can promise it fits.
    expect(scan.candidates.map((candidate) => candidate.tag)).toEqual(["sized:3b"]);
  });

  it("keeps a sized row for a tag whose first row had no estimate", async () => {
    const bare = { model: "dup", install_command: "ollama pull dup:3b" };
    const answer = reply(17, [bare, row("dup:3b", 3, 2.3, 2.7)]);
    // The registry read fails, so only llm-checker's estimate can size it.
    const scan = await scanModels(3, localDeps(answer), async () => null);
    expect(scan.candidates.map((candidate) => candidate.tag)).toEqual(["dup:3b"]);
    expect(scan.candidates[0]?.requiredGb).toBe(2.7);
  });

  it("lets a sized row replace an unsized one after the list is full", async () => {
    const bare = (tag: string) => ({ model: tag.split(":")[0], install_command: `ollama pull ${tag}` });
    const answer = reply(17, [bare("a:3b"), bare("b:3b"), bare("c:3b"), row("a:3b", 3, 2.3, 2.7), row("d:3b", 3, 2.3, 2.7)]);
    const scan = await scanLocalModels(3, localDeps(answer));
    expect(scan.candidates.map((candidate) => candidate.tag)).toEqual(["a:3b", "b:3b", "c:3b"]);
    expect(scan.candidates[0]?.requiredGb).toBe(2.7);
  });

  it("keeps the estimate when the registry cannot be read", async () => {
    const answer = reply(17, [row("unknown:7b", 7, 3.5, 4.1)]);
    const scan = await scanModels(3, localDeps(answer), registry);
    expect(scan.candidates[0]?.sizeGb).toBe(3.5);
    expect(scan.candidates[0]?.requiredGb).toBe(4.1);
  });
});

describe("whether the local card can be offered at all", () => {
  it("is available when llm-checker is installed", async () => {
    expect(await recommendationsAvailable(localDeps())).toBe(true);
  });

  it("is unavailable without it", async () => {
    expect(await recommendationsAvailable(noLocalDeps)).toBe(false);
  });
});
