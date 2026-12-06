/**
 * Context is the conversation the next call carries, not the sum of what
 * every call inside a turn already sent.
 */
import { describe, expect, it } from "vitest";

import {
  contextFraction,
  estimateContextTokens,
} from "../src/renderer/src/components/TokenCore.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";

const user = (id: string, text: string): TranscriptItem => ({
  kind: "user",
  id,
  text,
});
const assistant = (id: string, text: string): TranscriptItem => ({
  kind: "assistant",
  id,
  text,
});
const tool = (id: string, name: string, input: unknown): TranscriptItem => ({
  kind: "tool",
  id,
  requestId: id,
  toolName: name,
  input,
  state: "done",
});

describe("estimateContextTokens", () => {
  it("is zero on an empty transcript", () => {
    expect(estimateContextTokens([])).toBe(0);
  });

  it("counts the system baseline once the conversation starts", () => {
    const one = estimateContextTokens([user("u1", "hi")]);
    expect(one).toBeGreaterThan(16_000);
    expect(one).toBeLessThan(18_000);
  });

  it("grows with the conversation", () => {
    const short = estimateContextTokens([user("u1", "hi")]);
    const longer = estimateContextTokens([
      user("u1", "hi"),
      assistant("a1", "x".repeat(40_000)),
    ]);
    expect(longer - short).toBe(10_000);
  });

  it("counts tool calls and their input", () => {
    const withTool = estimateContextTokens([
      user("u1", "hi"),
      tool("t1", "WebFetch", { url: "x".repeat(4_000) }),
    ]);
    expect(withTool - estimateContextTokens([user("u1", "hi")])).toBeGreaterThan(
      1_000,
    );
  });

  it("keeps a real browsing session well inside its window", () => {
    // What the old reading produced: a two-turn session at 656k of a 500k
    // window, because a fifteen-tool turn re-sent the conversation fifteen
    // times and the sum was read as context.
    const items: TranscriptItem[] = [user("u1", "explore agenc.ag")];
    for (let i = 0; i < 15; i += 1) {
      items.push(tool(`t${i}`, "browser_navigate", { url: "https://agenc.ag" }));
      items.push(assistant(`a${i}`, "x".repeat(2_000)));
    }
    const estimate = estimateContextTokens(items);
    expect(estimate).toBeLessThan(500_000);
    expect(contextFraction(estimate, 500_000)).toBeLessThan(0.15);
  });
});

describe("contextFraction", () => {
  it("clamps to the window", () => {
    expect(contextFraction(600_000, 500_000)).toBe(1);
    expect(contextFraction(-5, 500_000)).toBe(0);
    expect(contextFraction(250_000, 500_000)).toBe(0.5);
  });
});
