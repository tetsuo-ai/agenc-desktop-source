/**
 * The welcome screen's local model card sends nothing about this computer
 * anywhere. Its pick comes from a local llm-checker, and the only network
 * reads are the Ollama registry's sizes for the model names it picked.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { recommendationsAvailable, scanModels, type LocalModelDeps } from "../src/main/localModels.js";

const LOCAL = JSON.stringify({
  hardware: { cpuModel: "Apple M4 Pro", effectiveMemory: 17, backendName: "Apple Metal" },
  recommendations: [{ model: "local-pick", params_b: 3, size_gb: 2, required_gb: 2.5, install_command: "ollama pull local-pick:3b" }],
});

const deps = (llmChecker: boolean): LocalModelDeps => ({
  exec: async (command, args) => {
    if (command === "llm-checker" && llmChecker) return args[0] === "--version" ? "1.0.0" : LOCAL;
    throw new Error("ENOENT");
  },
  fetchJson: async () => { throw new Error("offline"); },
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("the local model card and the computer's details", () => {
  it("asks no service: no request to models.agenc.ag, and no computer details on any request", async () => {
    const sent: { url: string; body: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown, init?: { body?: unknown }) => {
      sent.push({ url: String(input), body: String(init?.body ?? "") });
      throw new TypeError("fetch failed");
    }));
    const scan = await scanModels(3, deps(true));
    expect(scan.candidates.map((candidate) => candidate.tag)).toEqual(["local-pick:3b"]);
    expect(scan.hardware.cpu).toBe("Apple M4 Pro");
    expect(sent.some(({ url }) => url.includes("models.agenc.ag"))).toBe(false);
    for (const { url, body } of sent) {
      expect(url).toMatch(/^https:\/\/registry\.ollama\.ai\//);
      expect(`${url} ${body}`).not.toMatch(/M4|cpu|gpu|vram|ram_gb|backend|metal/i);
    }
  });

  it("is offered only when llm-checker is on this computer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await recommendationsAvailable(deps(true))).toBe(true);
    expect(await recommendationsAvailable(deps(false))).toBe(false);
  });

  it("leaves no recommendation service in the app's source", () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx|mjs|cjs|js)$/.test(name)) files.push(path);
      }
    };
    walk(new URL("../src", import.meta.url).pathname);
    const hits = files.filter((file) => /models\.agenc\.ag|AGENC_MODEL_SERVICE_URL|v1\/recommend/.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
