import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { activityVerb, Transcript } from "../src/renderer/src/components/Transcript.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { StepRow, stepLabel } from "../src/renderer/src/components/ActivityGroup.js";
import { stepSummary, timelinePlan, workedLabel } from "../src/renderer/src/timeline.js";
import { createTurnModelCache } from "../src/renderer/src/turnModel.js";
import {
  BASELINE_CASES,
  DENIED_AND_PLAIN,
  FAILED_TURN,
  FINISHED_TURN,
  RUNNING_TURN,
} from "./timelineFixtures.js";

const NO_KEEP = { keep: () => false, absorbed: new Set<string>() };

function render(items: readonly TranscriptItem[], streaming: boolean, timeline?: boolean): string {
  return renderToStaticMarkup(
    createElement(Transcript, {
      items,
      streaming,
      sessionKey: "s1",
      cwd: "/w",
      turnStartedAt: 0,
      ...(timeline !== undefined ? { timeline } : {}),
    }),
  );
}

describe("timeline plan", () => {
  it("reuses a finished fold across deltas and updates it when a step gains an inline outcome", () => {
    const options = { ...NO_KEEP, cache: createTurnModelCache() };
    const fold = timelinePlan(FINISHED_TURN, false, options).blockAt.get("a1");
    expect(fold?.kind).toBe("fold");
    const items: TranscriptItem[] = [...FINISHED_TURN,
      { kind: "user", id: "u2", text: "Next", delivery: "committed" },
      { kind: "assistant", id: "a4", text: "Working", turnId: "turn-2" },
    ];
    expect(timelinePlan(items, true, options).blockAt.get("a1")).toBe(fold);
    const changed = timelinePlan(items, true, { ...options, keep: item => item.id === "t2" });
    expect(changed.hidden.has("t2")).toBe(false);
    expect(changed.blockAt.get("a1")?.steps.map(step => step.id)).not.toContain("t2");
    const updated = items.map(item => item.kind === "tool" && item.id === "t2" ? { ...item, output: "Late result" } : item);
    const late = timelinePlan(updated, true, options).blockAt.get("a1")?.steps.find(step => step.id === "t2");
    expect(late?.kind === "tool" && late.item.output).toBe("Late result");
  });

  it("folds a cleanly ended turn's work and keeps the final answer", () => {
    const plan = timelinePlan(FINISHED_TURN, false, NO_KEEP);
    const fold = plan.blockAt.get("a1");
    expect(fold?.kind).toBe("fold");
    if (fold?.kind !== "fold") return;
    expect(fold.durationMs).toBe(72_400);
    expect(fold.steps.map((step) => step.id)).toEqual(["a1", "t1", "t2", "t3", "a2", "t4", "t5"]);
    expect([...plan.hidden].sort()).toEqual(["a1", "a2", "t1", "t2", "t3", "t4", "t5"]);
    expect(plan.hidden.has("a3")).toBe(false);
    expect(plan.hidden.has("u1")).toBe(false);
    expect(plan.hidden.has("r1")).toBe(false);
  });

  it("never folds the answer, even a short closing note after the last tool", () => {
    const items: TranscriptItem[] = [
      ...FINISHED_TURN.slice(0, 8),
      { kind: "assistant", id: "short", text: "Done.", turnId: "turn-1" },
      FINISHED_TURN[9]!,
    ];
    const plan = timelinePlan(items, false, NO_KEEP);
    expect(plan.hidden.has("short")).toBe(false);
    expect(plan.hidden.has("t5")).toBe(true);
  });

  it("folds the whole turn when it ended with no answer", () => {
    const items = FINISHED_TURN.filter((item) => item.id !== "a3");
    const plan = timelinePlan(items, false, NO_KEEP);
    expect(plan.hidden.has("a2")).toBe(true);
    expect(plan.hidden.has("t5")).toBe(true);
  });

  it("does not fold a plain answer without tool calls", () => {
    const plan = timelinePlan(DENIED_AND_PLAIN.slice(4), false, NO_KEEP);
    expect(plan.blockAt.size).toBe(0);
    expect(plan.hidden.size).toBe(0);
  });

  it("keeps what the person must see: kept items stay in the chat", () => {
    const plan = timelinePlan(FINISHED_TURN, false, {
      keep: (item) => item.id === "t2",
      absorbed: new Set(),
    });
    expect(plan.hidden.has("t2")).toBe(false);
    expect(plan.hidden.has("t3")).toBe(true);
  });

  it("does not fold a failed or stopped turn; its tool calls group instead and the error stays", () => {
    const plan = timelinePlan(FAILED_TURN, false, NO_KEEP);
    expect([...plan.blockAt.values()].map((block) => block.kind)).toEqual(["group"]);
    expect(plan.hidden.has("e1")).toBe(false);
    const stopped = FINISHED_TURN.map((item) =>
      item.kind === "turn-result" ? { ...item, stopReason: "stopped" as const } : item,
    );
    const stoppedPlan = timelinePlan(stopped, false, NO_KEEP);
    expect([...stoppedPlan.blockAt.values()].every((block) => block.kind === "group")).toBe(true);
    expect(stoppedPlan.hidden.has("a3")).toBe(false);
  });

  it("groups a running turn's tool calls; a shown note splits groups, absorbed narration joins", () => {
    const plan = timelinePlan(RUNNING_TURN, true, NO_KEEP);
    const group = plan.blockAt.get("t1");
    expect(group?.kind).toBe("group");
    if (group?.kind !== "group") return;
    expect(group.live).toBe(true);
    expect(group.steps.map((step) => step.id)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(plan.hidden.has("a1")).toBe(false);

    const withNotes: TranscriptItem[] = [
      ...FINISHED_TURN.slice(0, 9),
    ];
    const shown = timelinePlan(withNotes, true, NO_KEEP);
    expect([...shown.blockAt.keys()]).toEqual(["t1", "t4"]);
    const absorbed = timelinePlan(withNotes, true, { keep: () => false, absorbed: new Set(["a2"]) });
    expect([...absorbed.blockAt.keys()]).toEqual(["t1"]);
    expect(absorbed.hidden.has("a2")).toBe(true);
    // Only the last group of a running turn is live.
    const live = [...shown.blockAt.values()].map((block) => block.kind === "group" && block.live);
    expect(live).toEqual([false, true]);
  });

  it("an idle transcript without a turn-result groups nothing", () => {
    expect(timelinePlan(RUNNING_TURN, false, NO_KEEP).blockAt.size).toBe(0);
  });

  it("names what happened in the ticker's own words", () => {
    const tools = FINISHED_TURN.filter((item): item is Extract<TranscriptItem, { kind: "tool" }> => item.kind === "tool");
    expect(stepSummary(tools, activityVerb)).toBe("Ran 2 commands, read 2 files, edited 1 file");
    expect(stepSummary([{ ...tools[0]!, toolName: "TodoWrite" }, { ...tools[0]!, toolName: "TodoWrite" }], activityVerb))
      .toBe("Updated the plan");
    expect(stepSummary([{ ...tools[0]!, toolName: "mcp.weather.forecast" }], activityVerb)).toBe("Used 1 tool");
    // A write that failed wrote nothing ("Wrote 2 files · 1 failed" once said otherwise); a failed command still ran.
    const write = { kind: "tool" as const, id: "w1", requestId: "w1", toolName: "Write", state: "done" as const, settled: true,
      input: { file_path: "/work/a.txt", content: "a" } };
    expect(stepSummary([write, { ...write, id: "w2", requestId: "w2", isError: true }], activityVerb)).toBe("Wrote 1 file");
    expect(stepSummary([{ ...write, isError: true }], activityVerb)).toBe("");
    expect(stepSummary([tools[0]!, { ...tools[0]!, id: "c2", isError: true }], activityVerb)).toBe("Ran 2 commands");
    // A tool the chat does not have never ran, whatever its name.
    const absent = { ...tools[0]!, id: "c3", isError: true, output: "<tool_use_error>Error: No such tool available: Bash</tool_use_error>" };
    const kept = { ...absent, id: "c4", toolName: "spawn_agent", output: JSON.stringify({ tool_use_id: "call_1", is_error: true, content: absent.output }) };
    expect(stepSummary([tools[0]!, absent, kept], activityVerb)).toBe("Ran 1 command");
    expect(stepSummary([absent], activityVerb)).toBe("");
    expect(stepSummary([{ ...absent, output: "sh: No such tool available" }], activityVerb)).toBe("Ran 1 command");
    expect(workedLabel(72_400, (ms) => `${Math.floor(ms / 1000)}s`)).toBe("Worked for 72s");
    expect(workedLabel(undefined, String)).toBe("Worked");
  });
});

describe("step labels", () => {
  it("names the file a patch edits", () => {
    const patch = "*** Begin Patch\n*** Update File: src/math.js\n@@\n-  return a - b;\n+  return a + b;\n*** End Patch";
    const item = { kind: "tool", id: "p1", requestId: "p1", toolName: "apply_patch", input: { input: patch }, state: "done" } as const;
    expect(stepLabel(item)).toBe("Edited math.js");
    expect(stepLabel({ ...item, state: "running" })).toBe("Editing math.js");
    expect(renderToStaticMarkup(createElement(StepRow, { item }))).toContain("Edited math.js");
  });
});

describe("timeline in the transcript", () => {
  it("shows one Worked for line, the summary and the answer for a finished turn", () => {
    const html = render(FINISHED_TURN, false, true);
    expect(html).toContain("Worked for 1m 12s");
    expect(html).toContain("Ran 2 commands, read 2 files, edited 1 file");
    expect(html).toContain("The math test passes now.");
    expect(html).not.toContain("Let me look at the test first.");
    expect(html.match(/data-timeline="fold"/g)?.length).toBe(1);
    expect(html).toContain('aria-expanded="false"');
    // Under the answer only Copy (product decision, 2026-11-18): the Worked for line already says how long it took.
    expect(html).toContain('tl-answer-actions');
    expect(html).not.toContain('aria-label="Turn usage"');
  });

  it("shows a running turn's group with the current step as its live line", () => {
    const html = render(RUNNING_TURN, true, true);
    expect(html).toContain('data-timeline="group"');
    expect(html).toContain("Ran 1 command, read 2 files");
    expect(html).toContain('class="tl-live"');
    expect(html).toContain("Running npm run lint");
    expect(html).toContain("Let me look at the test first.");
  });

  it("leaves out a live line that only repeats the ticker's verb", () => {
    const generic = RUNNING_TURN.map(item => item.id === "t4" && item.kind === "tool"
      ? { ...item, toolName: "mcp__some_server__do_thing", input: { job_id: "j1", wait: true } } : item);
    const html = render(generic, true, true);
    expect(html).toContain('data-timeline="group"');
    expect(html).toContain("Ran 1 command, read 2 files");
    expect(html).not.toContain('class="tl-live"');
    // A Market step says what it does, which the ticker's "working" does not (rt11-b).
    const market = RUNNING_TURN.map(item => item.id === "t4" && item.kind === "tool"
      ? { ...item, toolName: "mcp__agenc_market__market_status", input: { job_id: "j1", wait: true } } : item);
    expect(render(market, true, true)).toContain('<div class="tl-live">Checking on jobs</div>');
  });

  it("keeps errors and denied calls in the chat", () => {
    const failed = render(FAILED_TURN, false, true);
    expect(failed).toContain("The provider stopped answering.");
    expect(failed).not.toContain("Worked for");
    const denied = render(DENIED_AND_PLAIN, false, true);
    expect(denied).not.toContain("Worked for");
    expect(denied).toContain("I left the build folder alone.");
    expect(denied).toContain("You are welcome.");
    // The same line as with the switch off, the action in words instead of the tool's id.
    expect(render(DENIED_AND_PLAIN, false, false)).toContain('<div class="status-line" data-item-id="t1">You denied: system.bash: rm -rf build</div>');
    expect(denied).toContain('<div class="status-line" data-item-id="t1">You denied running rm -rf build</div>');
  });

  it("uses no long dash in the new words", () => {
    for (const c of Object.values(BASELINE_CASES)) {
      expect(render(c.items, c.streaming, true)).not.toMatch(/—/);
    }
  });

  it("with the switch off renders exactly as before the timeline work", () => {
    for (const [name, c] of Object.entries(BASELINE_CASES)) {
      // The running ticker shows the wall clock since turnStartedAt; that
      // one span is the only part that differs between two renders.
      const clock = (html: string): string => html.replace(/ · \d+h \d+m · /g, " · CLOCK · ");
      const baseline = clock(readFileSync(`tests/fixtures/timeline/${name}.html`, "utf8").trimEnd());
      expect(clock(render(c.items, c.streaming)), name).toBe(baseline);
      expect(clock(render(c.items, c.streaming, false)), name).toBe(baseline);
    }
  });
});
