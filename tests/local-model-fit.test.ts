/**
 * Which recommended artifacts the local card may offer.
 *
 * The rows below are real: the recommendation service's answer for an 8 GB
 * Apple M1 (6 GB usable), captured on 2026-09-23. Taken as given, that answer
 * offered a 14 GB FP16 download as needing 4.1 GB, a base model that cannot
 * follow a chat, and three Q2_K models, to the most common Mac there is.
 */
import { describe, expect, it } from "vitest";

import {
  LOCAL_MODEL_CONTEXT_TOKENS,
  localModelMemoryGb,
  whyNotOffered,
  type LocalModelCandidate,
} from "../src/shared/localModels.js";

function row(
  tag: string,
  paramsB: number | null,
  sizeGb: number | null,
  requiredGb: number | null,
  weightsGb: number | null = null,
): LocalModelCandidate {
  return {
    id: tag,
    label: tag,
    paramsB,
    sizeGb,
    weightsGb,
    requiredGb,
    tokensPerSecond: 40,
    quantization: "Q4_K_M",
    score: 90,
    installCommand: `ollama pull ${tag}`,
    tag,
    modelUrl: `https://ollama.com/library/${tag}`,
    toolCapable: true,
  };
}

/** The service's twelve rows for an 8 GB Apple M1, in its order. */
const M1_8GB = [
  row("mistral:7b-instruct-q2_K", 7, 2.1, 2.7),
  row("deepseek-r1:7b-qwen-distill-fp16", 7, 14, 4.1),
  row("qwen2.5-coder:7b-base-q2_K", 7, 2.1, 2.7),
  row("llama3.2:3b-instruct-q6_K", 3, 2.3, 2.7),
  row("qwen2.5:7b-instruct-q2_K", 7, 2.1, 2.7),
  row("command-r7b-arabic:7b-02-2025-fp16", 7, 14, 4.1),
  row("qwen2.5-coder:3b-base-q6_K", 3, 2.3, 2.7),
  row("qwen2:7b-instruct-q2_K", 7, 2.1, 2.7),
  row("granite4:7b-a1b-h", 7, 3.5, 4.1),
  row("qwen2.5:3b-instruct-q6_K", 3, 2.3, 2.7),
  row("smollm2:1.7b-instruct-q6_K", 1.7, 1.3, 1.7),
  row("yi:6b", 6, 3, 3.5),
];

const offered = (rows: readonly LocalModelCandidate[], usableGb: number): string[] =>
  rows.filter((candidate) => whyNotOffered(candidate, usableGb) === null).map((c) => c.tag);

describe("what the local card may offer", () => {
  it("keeps only what an 8 GB Mac can run as an agent", () => {
    expect(offered(M1_8GB, 6)).toEqual([
      "llama3.2:3b-instruct-q6_K",
      "granite4:7b-a1b-h",
      "qwen2.5:3b-instruct-q6_K",
      "smollm2:1.7b-instruct-q6_K",
      "yi:6b",
    ]);
  });

  it("drops an artifact whose download is larger than the memory it claims to need", () => {
    // The registry labels these FP16 files Q3_K. A 14 GB download cannot run
    // in 4.1 GB, so neither figure on the row can be trusted.
    const fp16 = row("deepseek-r1:7b-qwen-distill-fp16", 7, 14, 4.1);
    expect(whyNotOffered(fp16, 6)).toMatch(/download/);
    expect(whyNotOffered(fp16, 64)).toMatch(/download/);
  });

  it("drops base models, which complete text and cannot hold a chat", () => {
    for (const tag of [
      "qwen2.5-coder:7b-base-q4_K_M",
      "qwen2.5-coder:3b-base-q6_K",
      "llama2:7b-text",
      "llama3:8b-text-q4_K_M",
    ]) {
      expect(whyNotOffered(row(tag, 7, 3.5, 4.1), 64), tag).toMatch(/base/);
    }
  });

  it("drops quantizations below 4 bits, which break tool calls", () => {
    for (const tag of [
      "mistral:7b-instruct-q2_K",
      "qwen2.5:7b-instruct-q3_K_M",
      "llama3.1:8b-instruct-q3_K_S",
      "phi3:3.8b-iq2_xs",
    ]) {
      expect(whyNotOffered(row(tag, 7, 2.1, 2.7), 64), tag).toMatch(/4-bit/);
    }
    for (const tag of [
      "mistral:7b",
      "qwen2.5:7b-instruct-q4_K_M",
      "yi:6b-200k-q5_0",
      "llama3.2:3b-instruct-q6_K",
      "qwen2.5:0.5b-instruct-q8_0",
      "deepseek-r1:1.5b-qwen-distill-q4_K_M",
      "granite4:7b-a1b-h",
    ]) {
      expect(whyNotOffered(row(tag, 7, 3.5, 4.1), 64), tag).toBeNull();
    }
  });

  it("sizes a model at the context the app loads it with", () => {
    // The registry quotes memory at a 4,096 token context. The app loads every
    // local model at 32,768, and a 7B model's cache grows by about 1.6 GB on
    // the way: 4.1 GB quoted, about 5.7 GB in use.
    expect(LOCAL_MODEL_CONTEXT_TOKENS).toBe(32_768);
    expect(localModelMemoryGb(row("qwen2.5:7b", 7, 3.5, 4.1))).toBeCloseTo(5.7, 1);
  });

  it("drops a model that fits the quoted figure but not the real context", () => {
    // 9.5 GB quoted fits 11 GB usable. At 32,768 tokens it needs about 12.7.
    const fourteen = row("qwen2.5:14b", 14, 9, 9.5);
    expect(whyNotOffered(fourteen, 11)).toMatch(/needs 12\.\d GB/);
    expect(whyNotOffered(fourteen, 17)).toBeNull();
  });

  it("sizes a row with no memory figure from its download instead", () => {
    const unquoted = row("qwen2.5:7b", 7, 4.7, null);
    expect(localModelMemoryGb(unquoted)).toBeGreaterThan(4.7);
    expect(whyNotOffered(unquoted, 4)).toMatch(/needs/);
  });

  it("sizes a model by its real weights once the registry has been read", () => {
    // deepseek-r1:7b: quoted at 4.1 GB, served as 4.68 GB of weights. With a
    // 32,768 token cache that is about 7.0 GB, which is what a 7B model was
    // measured holding in Ollama at that context.
    const real = row("deepseek-r1:7b", 7, 4.7, 4.1, 4.68);
    expect(localModelMemoryGb(real)).toBeCloseTo(7.0, 1);
    expect(whyNotOffered(real, 6)).toMatch(/needs 7\.0 GB/);
    // A real size above the quoted memory figure is not a contradiction.
    expect(whyNotOffered(real, 17)).toBeNull();
  });

  it("holds back a row whose 32k memory need cannot be computed", () => {
    expect(whyNotOffered(row("mystery:7b", null, null, null), 6)).toMatch(/unknown/i);
  });

  it("holds back models when usable memory is unknown", () => {
    expect(whyNotOffered(row("qwen2.5:14b", 14, 9, 9.5), 0)).toMatch(/unknown/i);
  });

  it("reserves a 32k cache when weights are known but params are missing", () => {
    const candidate = row("mystery:7b", null, 4.7, 4.1, 4.68);
    expect(localModelMemoryGb(candidate)).toBeGreaterThan(5.18);
    expect(whyNotOffered(candidate, 5.5)).toMatch(/needs/);
  });
});
