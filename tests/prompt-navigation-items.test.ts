import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { promptNavigationItemsFrom } from "../src/renderer/src/components/Transcript.js";
import { goalClosingMessage } from "../src/renderer/src/goalNarration.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";

describe("prompt navigation item projection", () => {
  it("hides cancelled Goal costs in previews and restores them only on opt-in", () => {
    const summary = goalClosingMessage({
      runId: "run", status: "cancelled", cancelledByUser: true, costUsd: 2.5, costEstimated: true,
    });
    const items: readonly TranscriptItem[] = [
      { kind: "user", id: "prompt-1", text: "First prompt" },
      { kind: "assistant", id: "answer-1", text: "Estimated cost: $3.00." },
      { kind: "user", id: "goal-ask:run", text: "Build it" },
      { kind: "assistant", id: "goal-result:run", text: summary },
      { kind: "user", id: "prompt-3", text: "Third prompt" },
      { kind: "user", id: "prompt-4", text: "Fourth prompt" },
    ];
    for (const setting of [undefined, false, true, false]) {
      const previews = promptNavigationItemsFrom(items, setting);
      expect(previews).toHaveLength(4);
      expect(previews[0]?.preview).toBe("Estimated cost: $3.00.");
      expect(previews[1]?.preview).toBe(setting
        ? summary
        : "You stopped the Goal. Your files are unchanged.");
    }
    expect(items[3]).toHaveProperty("text", summary);
    // Changing only the preference must invalidate the production preview memo.
    const source = readFileSync(new URL("../src/renderer/src/components/Transcript.tsx", import.meta.url), "utf8");
    // The streaming renderer passes its cached markdown as a third argument (cx-stream).
    expect(source).toMatch(/\(\) => promptNavigationItemsFrom\(items, showCostInGoals(?:, markdownOf)?\),\s*\[items, showCostInGoals(?:, markdownOf)?\]/);
  });

  it("creates one marker per user prompt and previews its latest answer", () => {
    const items: readonly TranscriptItem[] = [
      { kind: "user", id: 'prompt:\"special\"]', text: "First prompt" },
      { kind: "assistant", id: "progress", text: "Working on it" },
      { kind: "assistant", id: "answer", text: "Final answer" },
      { kind: "status", id: "status", text: "complete" },
      { kind: "user", id: "prompt-2", text: "Second prompt" },
    ];

    expect(promptNavigationItemsFrom(items)).toEqual([
      {
        id: 'prompt:\"special\"]',
        label: "First prompt",
        preview: "Final answer",
      },
      { id: "prompt-2", label: "Second prompt" },
    ]);
  });

  it("uses visible user copy rather than transport-only attachment lines", () => {
    const items: readonly TranscriptItem[] = [
      {
        kind: "user",
        id: "attachment",
        text: "Review this\n\nAttached file: /tmp/design.png",
      },
      {
        kind: "user",
        id: "attachment-only",
        text: "Attached file: /tmp/reference.png",
      },
    ];

    expect(promptNavigationItemsFrom(items)).toEqual([
      { id: "attachment", label: "Review this" },
      { id: "attachment-only", label: "Attachment prompt" },
    ]);
  });
});
