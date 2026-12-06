import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChangesCard } from "../src/renderer/src/components/timeline/ChangesCard.js";
import { filePatch } from "../src/renderer/src/components/timeline/changesDiff.js";
import { PictureStrip, pictureSrc } from "../src/renderer/src/components/timeline/PictureStrip.js";
import { PlanCard, planText } from "../src/renderer/src/components/timeline/PlanCard.js";
import { ReasoningPreview } from "../src/renderer/src/components/timeline/ReasoningPreview.js";
import { CommandOutput, COMMAND_OUTPUT_CAP } from "../src/renderer/src/components/timeline/CommandOutput.js";
import { ansiSpans } from "../src/renderer/src/components/timeline/ansi.js";
import { TurnUsageRow } from "../src/renderer/src/components/timeline/TurnUsageRow.js";
import { TurnEndNotice } from "../src/renderer/src/components/timeline/TurnEndNotice.js";
import type { ChangesPart, PlanPart, TurnEnd, TurnUsage } from "../src/renderer/src/components/timeline/types.js";

const changes: ChangesPart = {
  id: "changes", from: "tools", files: [{ path: "a.ts", added: 1, removed: 1, op: "update" }],
  diff: "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n--- /dev/null\n+++ b/b.ts\n@@ -0,0 +1 @@\n+second",
};
const plan: PlanPart = { id: "plan", steps: [
  { text: "Read", state: "done" }, { text: "Change", state: "running" }, { text: "Check", state: "pending" },
] };

describe("ChangesCard", () => {
  it("shows file operations, line counts and honest provenance", () => {
    const html = renderToStaticMarkup(createElement(ChangesCard, { part: changes }));
    for (const text of ["a.ts", "update", "+1", "−1", "from tool calls", 'aria-expanded="false"']) expect(html).toContain(text);
    expect(renderToStaticMarkup(createElement(ChangesCard, { part: { ...changes, from: "checkpoint" } }))).toContain("from a workspace snapshot");
  });
  it("shows a file inside the project relative to it, with the full path on hover", () => {
    const part: ChangesPart = { ...changes, files: [{ path: "/home/me/shop/src/cart.js", added: 2, removed: 2, op: "update" },
      { path: "/elsewhere/notes.md", added: 1, removed: 0, op: "add" }] };
    const html = renderToStaticMarkup(createElement(ChangesCard, { part, cwd: "/home/me/shop" }));
    expect(html).toContain('<span class="tl-path" title="/home/me/shop/src/cart.js">src/cart.js</span>');
    expect(html).toContain('<span class="tl-path" title="/elsewhere/notes.md">/elsewhere/notes.md</span>');
  });
  it("selects only the requested file for the existing stacked view", () => {
    const patch = filePatch(changes, "a.ts");
    expect(patch).toContain("*** Update File: a.ts\n@@ -1 +1 @@\n-old\n+new");
    expect(patch).not.toContain("second");
    expect(filePatch(changes, "b.ts")).toContain("*** Add File: b.ts");
    expect(filePatch(changes, "absent.ts")).toBeUndefined();
  });
  it("does not mistake removed and added header-like content for files", () => {
    const part = { ...changes, diff: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n--- old\n+++ new" };
    expect(filePatch(part, "a.ts")).toContain("--- old\n+++ new");
  });
  it("supports delete, rename, quoted paths, multiple hunks and old apply_patch inputs", () => {
    expect(filePatch({ ...changes, diff: "--- a/a.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old" }, "a.ts")).toContain("*** Delete File:");
    expect(filePatch({ ...changes, diff: '--- "a/old name"\n+++ "b/new name"\n@@ -1 +1 @@\n-a\n+b\n@@ -8 +8 @@\n-c\n+d' }, "new name")).toContain("-c\n+d");
    expect(filePatch({ ...changes, diff: "*** Begin Patch\n*** Update File: old.ts\n*** Move to: a.ts\n@@\n-old\n+new\n*** End Patch" }, "a.ts")).toContain("*** Move to: a.ts");
  });
  it("renders empty and missing diffs without inventing content", () => {
    expect(filePatch({ ...changes, diff: undefined }, "a.ts")).toBeUndefined();
    expect(renderToStaticMarkup(createElement(ChangesCard, { part: { ...changes, files: [] } }))).toContain("No changed files reported");
  });
});

describe("the plan and changes cards in the chat look", () => {
  afterEach(() => vi.unstubAllGlobals());
  const look = () => vi.stubGlobal("window", { agenc: { timeline: true } });

  it("opens the plan with the look's chevron after its words, never a system triangle", () => {
    expect(renderToStaticMarkup(createElement(PlanCard, { part: plan, defaultOpen: false }))).toMatch(/^<section[^>]*><header class="tl-head"><button[^>]*><span aria-hidden="true">▸<\/span><strong>Plan/);
    look();
    for (const defaultOpen of [false, true]) {
      const html = renderToStaticMarkup(createElement(PlanCard, { part: plan, defaultOpen }));
      expect(html).toMatch(/<strong>Plan<\/strong><span class="tl-muted">1 of 3 done<\/span><svg [^>]*class="ag-chevron /);
      expect(html).not.toMatch(/[▸▾]/);
    }
  });

  it("says no word on where the changes came from, and plain words when they are not known", () => {
    look();
    for (const from of ["tools", "checkpoint"] as const) {
      const html = renderToStaticMarkup(createElement(ChangesCard, { part: { ...changes, from } }));
      expect(html).toContain('<header class="tl-head"><strong>Changes</strong></header>');
      expect(html).not.toMatch(/from tool calls|workspace snapshot/);
    }
    const skipped = renderToStaticMarkup(createElement(ChangesCard, { part: { ...changes, from: "checkpoint", skipped: true, files: [] } }));
    expect(skipped).toContain(">Not known for this turn.</p>");
    expect(skipped).not.toContain("snapshot");
  });
});

describe("PictureStrip", () => {
  it.each([ ["made", "made this turn"], ["opened", "opened this turn"], ["attached", "given to the agent"] ] as const)("labels %s pictures", (origin, label) => {
    const html = renderToStaticMarkup(createElement(PictureStrip, { part: { id: "media", paths: ["/tmp/a b.png", "/tmp/a b.png"], origin } }));
    expect(html).toContain(label);
    expect(html.match(/class="tl-picture"/g)).toHaveLength(1);
    expect(html).toContain("agenc-media://%2Ftmp%2Fa%20b.png");
    expect(html).toContain("Open picture a b.png");
  });
  it("uses the local protocol and never turns an untrusted path into a remote fetch", () => {
    expect(pictureSrc("https://example.com/p.png")).toBe("agenc-media://https%3A%2F%2Fexample.com%2Fp.png");
    expect(pictureSrc("blob:test")).toBe("blob:test");
    expect(renderToStaticMarkup(createElement(PictureStrip, { part: { id: "empty", origin: "opened", paths: [] } }))).toBe("");
  });
});

describe("PlanCard", () => {
  it("shows all step states and copies them faithfully", () => {
    const html = renderToStaticMarkup(createElement(PlanCard, { part: plan }));
    for (const state of ["done", "running", "pending"]) expect(html).toContain(`data-state="${state}"`);
    expect(html).toContain("1 of 3 done");
    expect(planText(plan)).toBe("- [x] Read\n- [>] Change\n- [ ] Check");
  });
  it("can start collapsed and has an empty state", () => {
    expect(renderToStaticMarkup(createElement(PlanCard, { part: plan, defaultOpen: false }))).not.toContain("tl-steps");
    expect(renderToStaticMarkup(createElement(PlanCard, { part: { ...plan, steps: [] } }))).toContain("No steps yet");
  });
  it("renders agent text as text", () => {
    const html = renderToStaticMarkup(createElement(PlanCard, { part: { id: "unsafe", steps: [{ text: '<img src=x onerror="bad()">', state: "pending" }] } }));
    expect(html).toContain("&lt;img"); expect(html).not.toContain("<img");
  });
});

describe("ReasoningPreview", () => {
  it("keeps the full text out of the collapsed tree", () => {
    const html = renderToStaticMarkup(createElement(ReasoningPreview, { part: { id: "r", preview: "Checking paths", text: "Full private detail" } }));
    expect(html).toContain("Thinking"); expect(html).not.toContain("Checking paths"); expect(html).not.toContain("Full private detail");
  });
  it("expands text safely and explains missing full text", () => {
    expect(renderToStaticMarkup(createElement(ReasoningPreview, { part: { id: "r", preview: "Preview", text: "<script>bad()</script>" }, defaultOpen: true }))).toContain("&lt;script&gt;");
    expect(renderToStaticMarkup(createElement(ReasoningPreview, { part: { id: "r", preview: "" }, defaultOpen: true }))).toContain("Full reasoning was not reported");
  });
});

describe("CommandOutput", () => {
  const part = { id: "s", kind: "command" as const, tool: "Shell", title: "npm test", state: "done" as const };
  it("renders terminal colours as React spans, never markup or OSC links", () => {
    const html = renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, output: '\x1b[32mPASS\x1b[0m <img>\x1b]8;;https://bad\x07link\x1b]8;;\x07', exitCode: 0 } }));
    expect(html).toContain("color-mix(in srgb, #7ee787"); expect(html).toContain("&lt;img&gt;");
    expect(html).not.toContain("https://bad"); expect(html).not.toContain("<a");
    expect(html).toContain("Exit code 0");
  });
  it("caps output, says when it dropped output, and never guesses an exit code", () => {
    const html = renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, output: "DROP" + "x".repeat(COMMAND_OUTPUT_CAP) } }));
    expect(html).toContain("Earlier output was dropped"); expect(html).not.toContain("DROP");
    expect(html.match(/x{2,}/)?.[0].length).toBe(COMMAND_OUTPUT_CAP);
    expect(html).not.toContain("Exit code");
    expect(renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, output: "tail", outputDropped: true } }))).toContain("Earlier output was dropped");
  });
  it.each(["running", "done", "failed", "denied"] as const)("handles %s without output", state => {
    const html = renderToStaticMarkup(createElement(CommandOutput, { part: { ...part, state } }));
    expect(html).toContain(state === "running" ? "Waiting for output" : "No output reported");
    expect(html).not.toContain("Exit code 0");
  });
  it("supports extended SGR, resets styles, and removes control sequences", () => {
    const spans = ansiSpans("\x1b[1;38;2;1;2;3mRGB\x1b[0mnormal\x1b[38;5;196mred\x1b[2J\x1b]0;title\x07\x1b[31");
    expect(spans).toEqual([
      { text: "RGB", style: { fontWeight: 700, color: "rgb(1, 2, 3)" } },
      { text: "normal", style: {} }, { text: "red", style: { color: "rgb(255, 0, 0)" } },
    ]);
  });
});

describe("TurnUsageRow", () => {
  const render = (usage: TurnUsage) => renderToStaticMarkup(createElement(TurnUsageRow, { usage }));
  it("distinguishes reported zero, estimated values and missing usage", () => {
    expect(render({ mark: "reported", input: 0, output: 0, costUsd: 0 })).toContain("$0.00");
    expect(render({ mark: "estimated", input: 1500 })).toContain("1,500 input");
    expect(render({ mark: "estimated", input: 1500 })).toContain("Estimated tokens");
    const missing = render({ mark: "missing", input: 0, costUsd: 0 });
    expect(missing).toBe(""); expect(missing).not.toContain("$0"); expect(missing).not.toContain("0 input");
  });
  it("never sums cached or reasoning subsets into the input and output counts", () => {
    const html = render({ mark: "reported", input: 100, output: 50, cached: 80, reasoning: 20 });
    for (const value of ["100 input", "50 output", "80 cached", "20 reasoning"]) expect(html).toContain(value);
    expect(html).not.toContain("250");
  });
  it("shows plan sign-in without dollars", () => {
    const html = render({ mark: "reported", input: 1200, planCall: true, costUsd: 0 });
    expect(html).toContain("Plan sign-in"); expect(html).not.toContain("$");
  });
  it("does not make invalid or absent numbers into zero, or round a small cost to zero", () => {
    expect(render({ mark: "reported", input: NaN, output: -2, costUsd: Infinity })).toBe("");
    expect(render({ mark: "reported" })).toBe("");
    expect(render({ mark: "reported", costUsd: 0.000001 })).toContain("&lt; $0.0001");
  });
});

describe("TurnEndNotice", () => {
  const render = (end: TurnEnd) => renderToStaticMarkup(createElement(TurnEndNotice, { end }));
  it("does not add noise for a completed turn and says who stopped a stopped one", () => {
    expect(render({ state: "done" })).toBe("");
    expect(render({ state: "stopped", by: "user" })).toContain(">Stopped<");
  });
  it.each(["daemon_restart", "process_exit", "connection"] as const)("explains %s and whether resume is possible", cause => {
    expect(render({ state: "interrupted", cause, resumable: true })).toContain("can be resumed");
    expect(render({ state: "interrupted", cause, resumable: false })).toContain("cannot be resumed");
  });
  it.each([ ["now", "retry now"], ["later", "Try again later"], ["never", "will not help"] ] as const)("gives %s retry advice and chat usability", (retry, advice) => {
    const end = { state: "failed" as const, message: "<failure>", code: "E_TEST", retry, chatUsable: true };
    const html = render(end);
    expect(html).toContain(advice); expect(html).toContain("keep using this chat"); expect(html).toContain("&lt;failure&gt;");
    expect(render({ ...end, chatUsable: false })).toContain("Start a new chat");
  });
});

it("keeps a turn's diff out of the page's layout while an answer streams", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tl-diff \{[^}]*contain: layout style;/);
});
