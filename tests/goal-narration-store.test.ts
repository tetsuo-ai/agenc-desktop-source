import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  GOAL_NARRATION_KEY,
  GOAL_NARRATION_MAX_ITEMS,
  GOAL_NARRATION_MAX_SESSIONS,
  missingGoalItems,
  rememberedGoalItems,
  rememberGoalItems,
} from "../src/renderer/src/goalNarrationStore.js";
import { goalAppliedNote } from "../src/renderer/src/components/GoalApply.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const RUN = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const apply = { runId: RUN, cwd: "/work/project", commit: "ea3a258".padEnd(40, "0") };

describe("a Goal's words in its chat survive a restart", () => {
  it("keeps a chat's Goal items in order, with the closing message's Apply target", () => {
    const storage = memoryStorage();
    rememberGoalItems("chat-1", [{ kind: "user", id: "goal-ask:1", text: "Add slugify" }], storage);
    rememberGoalItems("chat-1", [{ kind: "assistant", id: `goal-stage:${RUN}:plan#1`, text: "Plan: add src/slug.js" }], storage);
    rememberGoalItems("chat-1", [{ kind: "assistant", id: `goal-result:${RUN}`, text: "Done.", goalApply: apply }], storage);

    expect(rememberedGoalItems("chat-1", storage)).toEqual([
      { kind: "user", id: "goal-ask:1", text: "Add slugify" },
      { kind: "assistant", id: `goal-stage:${RUN}:plan#1`, text: "Plan: add src/slug.js" },
      { kind: "assistant", id: `goal-result:${RUN}`, text: "Done.", goalApply: apply },
    ]);
    expect(rememberedGoalItems("chat-2", storage)).toEqual([]);
  });

  it("puts back only what the loaded chat does not show", () => {
    const storage = memoryStorage();
    rememberGoalItems("chat-1", [
      { kind: "user", id: "goal-ask:1", text: "Add slugify" },
      { kind: "assistant", id: `goal-result:${RUN}`, text: "Done.", goalApply: apply },
    ], storage);
    const shown: TranscriptItem[] = [{ kind: "user", id: "goal-ask:1", text: "Add slugify" }];
    expect(missingGoalItems(rememberedGoalItems("chat-1", storage), shown).map((item) => item.id)).toEqual([
      `goal-result:${RUN}`,
    ]);
  });

  it("replaces an item kept under the same id instead of repeating it", () => {
    const storage = memoryStorage();
    rememberGoalItems("chat-1", [{ kind: "assistant", id: "goal-cancel:x", text: "Cancelling the goal run." }], storage);
    rememberGoalItems("chat-1", [{ kind: "assistant", id: "goal-cancel:x", text: "Cancelling the goal run." }], storage);
    expect(rememberedGoalItems("chat-1", storage)).toHaveLength(1);
  });

  it("bounds what it keeps: the newest items per chat and the most recent chats", () => {
    const storage = memoryStorage();
    for (let i = 0; i < GOAL_NARRATION_MAX_ITEMS + 5; i += 1) {
      rememberGoalItems("chat-1", [{ kind: "assistant", id: `m${i}`, text: `m${i}` }], storage);
    }
    const kept = rememberedGoalItems("chat-1", storage);
    expect(kept).toHaveLength(GOAL_NARRATION_MAX_ITEMS);
    expect(kept[0]!.id).toBe("m5");

    for (let i = 0; i < GOAL_NARRATION_MAX_SESSIONS + 3; i += 1) {
      rememberGoalItems(`chat-${i + 10}`, [{ kind: "assistant", id: "x", text: "x" }], storage);
    }
    const stored = JSON.parse(storage.data.get(GOAL_NARRATION_KEY)!) as { sessions: unknown[] };
    expect(stored.sessions).toHaveLength(GOAL_NARRATION_MAX_SESSIONS);
    expect(rememberedGoalItems("chat-1", storage)).toEqual([]);
  });

  it("ignores what it cannot read and keeps no other kind of item", () => {
    const storage = memoryStorage();
    storage.setItem(GOAL_NARRATION_KEY, "{not json");
    expect(rememberedGoalItems("chat-1", storage)).toEqual([]);
    rememberGoalItems("chat-1", [{ kind: "status", id: "s", text: "status" } as TranscriptItem], storage);
    expect(rememberedGoalItems("chat-1", storage)).toEqual([]);
    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(() => rememberGoalItems("chat-1", [{ kind: "user", id: "u", text: "t" }], throwing)).not.toThrow();
    expect(rememberedGoalItems("chat-1", throwing)).toEqual([]);
  });
});

describe("the Apply button", () => {
  it("says where the change went", () => {
    expect(goalAppliedNote("fast-forward")).toBe("Applied to your files.");
    expect(goalAppliedNote("merged")).toBe("Applied to your files with a merge commit.");
    expect(goalAppliedNote("already-applied")).toBe("Already in your files.");
  });

  it("is offered on a completed run's closing message only, and wired end to end", () => {
    const app = source("src/renderer/src/App.tsx");
    expect(app).toMatch(/id: `goal-result:\$\{status\.runId\}`/);
    expect(app).toMatch(/\.\.\.\(!failed && applyCwd !== null\s*\?\s*\{\s*goalApply: \{/);
    expect(app).toMatch(/missingGoalItems\(rememberedGoalItems\(sessionId\), transcriptForSession\(state, sessionId\)\)/);
    expect(source("src/renderer/src/components/Transcript.tsx")).toMatch(
      /\{item\.goalApply !== undefined && <GoalApply target=\{item\.goalApply\} \/>\}/,
    );
    const preload = source("src/preload/index.ts");
    expect(preload).toContain('ipcRenderer.invoke("agenc:goalApply", request)');
    expect(preload).toContain('ipcRenderer.invoke("agenc:goalApplyState", request)');
    const ipc = source("src/main/ipc.ts");
    expect(ipc).toMatch(/"agenc:goalApply",[\s\S]*?applyGoalRun\(/);
    expect(ipc).toMatch(/"agenc:goalApplyState",[\s\S]*?goalRunApplyState\(/);
  });
});


it("reports whether a result was saved so recovery can survive full storage", () => {
  const item = { kind: "assistant" as const, id: "goal-result:run", text: "Done." };
  expect(rememberGoalItems("chat", [item], { getItem: () => null, setItem: () => {} })).toBe(true);
  expect(rememberGoalItems("chat", [item], { getItem: () => null, setItem: () => { throw new Error("storage full"); } })).toBe(false);
});
