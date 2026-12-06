import { createElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { StepList, timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { ReasoningPreview } from "../src/renderer/src/components/timeline/ReasoningPreview.js";
import type { TimelineAsk } from "../src/renderer/src/components/timeline/askHistory.js";
import type { ToolItem } from "../src/renderer/src/sessionProjection.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";
import { FINISHED_TURN } from "./timelineFixtures.js";

const tool = FINISHED_TURN[2] as ToolItem;
const opts = { keep: () => false, absorbed: new Set<string>() };
const ask: TimelineAsk = { id: "p", state: "answered", type: "permission", answer: "Allowed once",
  request: { pendingId: "p", sessionId: "s", turnId: "turn-1", requestId: "permission1", callId: "call-t4", permissions: [], toolName: "FileEdit" } };

it("4 names actions in plain words and omits tool discovery", () => {
  for (const [name, expected] of [["TodoWrite", "Updated the plan"], ["AskUserQuestion", "Asked you"], ["mcp.agenc-desktop-control.market_delegate", "Handed a job to Claude Code"]]) {
    expect(timelineStepTitle({ ...tool, toolName: name!, input: { agent: "claude-code" } })).toBe(expected);
  }
  const discovery = { ...tool, toolName: "system.searchTools" };
  expect(timelinePlan([discovery], true, opts).blockAt.size).toBe(0);
});
it("23 reports a recovered command only in its step", () => {
  const items = FINISHED_TURN.map(item => item.id === tool.id ? { ...tool, isError: true } : item);
  expect(html(createElement(Transcript, { items, timeline: true, streaming: false }))).not.toContain("1 failed");
});
it("44 places approval on its call and formats narration", () => {
  const fold = timelinePlan(FINISHED_TURN, false, { ...opts, asks: [ask] }).blockAt.get("a1")!;
  expect(fold.steps.map(s => s.id)).toEqual(["a1","t1","t2","t3","a2","t4","p","t5"]);
  expect(html(createElement(StepList, { steps: [{ kind: "note", id: "a", text: "Changed `total`" }] }))).toMatch(/<code[^>]*>total<\/code>/);
});
it("45 keeps the thinking text behind a simple disclosure", () => {
  const out = html(createElement(ReasoningPreview, { part: {id: "r", preview: "Private detail"} }));
  expect(out).toContain("Thinking");
  expect(out).not.toContain("Private detail");
  // Among the work's rows it reads as one: its word, then the rows' chevron.
  expect(out).toMatch(/<span>Thinking<\/span><svg[^>]*class="ag-chevron /);
  expect(out).not.toMatch(/[▸▾]/);
});
it("63 folds the answered question into the turn's work instead of beside the conversation", () => {
  // Owner 2026-11-18: an answered question is history, like an answered permission.
  const question = { ...ask, request: { ...ask.request, toolName: "AskUserQuestion" }, answer: "Which color? Blue" };
  const plan = timelinePlan(FINISHED_TURN, false, { ...opts, asks: [question] });
  expect(plan.blockAt.get("a1")!.steps.map(s => s.id)).toEqual(["a1","t1","t2","t3","a2","t4","p","t5"]);
  expect([...plan.asksAfter.values()].flat()).toEqual([]);
  const out = html(createElement(Transcript, { items: FINISHED_TURN, timeline: true, streaming: false, asks: [question] }));
  expect(out).not.toContain("Which color? Blue");
  // Opened, the work says it on the call that asked.
  expect(html(createElement(StepList, { steps: plan.blockAt.get("a1")!.steps }))).toContain("Which color? Blue");
  // A question still waiting keeps its place outside the work.
  const waiting = { ...question, state: "pending" as const, answer: undefined };
  expect([...timelinePlan(FINISHED_TURN, false, { ...opts, asks: [waiting] }).asksAfter.values()].flat()).toEqual([waiting]);
});
it("7 pauses the live line for a pending permission", () => {
  const out = html(createElement(Transcript, {items: FINISHED_TURN.slice(0,5), timeline: true, streaming: true, asks: [{ ...ask, state: "pending" }]}));
  expect(out).toContain("Waiting for you");
  expect(out).not.toMatch(/class="turn-ticker"[^<]*[0-9]/);
});
it("7 keeps the turn's work line in place while it waits for the person", () => {
  // The look's one-row live work rides on the ticker's row, which "Waiting for you" replaces.
  vi.stubGlobal("window", { agenc: { timeline: true }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  try {
    const items = FINISHED_TURN.slice(0, 5);
    const waiting = html(createElement(Transcript, { items, timeline: true, streaming: true, asks: [{ ...ask, state: "pending" }] }));
    expect(waiting).toContain("Waiting for you");
    expect(waiting).toContain('data-timeline="group"');
    expect(waiting).toContain("Ran 1 command, read 2 files");
    const working = html(createElement(Transcript, { items, timeline: true, streaming: true }));
    expect(working).not.toContain('data-timeline="group"');
    expect(working).toMatch(/class="turn-ticker".*Ran 1 command, read 2 files/);
  } finally {
    vi.unstubAllGlobals();
  }
});
it("7 counts no tokens for a new turn that has written nothing yet", () => {
  // The answer before it is not being written: its length is not the new turn's tokens.
  const items = [...FINISHED_TURN, { kind: "user" as const, id: "u2", text: "One more", delivery: "committed" as const },
    { ...tool, id: "t9", requestId: "call-t9", state: "running" as const, settled: false, output: undefined, turnId: "turn-2" }];
  const out = html(createElement(Transcript, { items, timeline: true, streaming: true, turnStartedAt: Date.now() }));
  expect(out).not.toMatch(/\d+ tokens/);
  // Its own words count.
  const writing = html(createElement(Transcript, { items: [...items, { kind: "assistant" as const, id: "a9", text: "x".repeat(400), turnId: "turn-2" }], timeline: true, streaming: true, turnStartedAt: Date.now() }));
  expect(writing).toMatch(/100 tokens/);
});
it("61 uses a steady working label from the first frame", () => {
  const out = html(createElement(Transcript, {items: FINISHED_TURN.slice(0,1), timeline: true, streaming: true}));
  expect(out).toContain("Working");
});

it("62 uses admission time and removes overlapping waits from the fold", async () => {
  const {reduceTurnExtras} = await import("../src/renderer/src/turnExtras.js");
  const turn = {sessionId:"s", turnId:"turn-1", operationId:"o", clientMessageId:"c", startedAt:new Date(1000).toISOString(), permissionRequestIds:[], elicitationRequestIds:[]};
  let extras = reduceTurnExtras({}, {kind:"turn-state", turn:{...turn, phase:"streaming"}}, 1000);
  extras = reduceTurnExtras(extras, {kind:"turn-state", turn:{...turn, phase:"awaiting_user"}}, 4000);
  extras = reduceTurnExtras(extras, {kind:"turn-state", turn:{...turn, phase:"awaiting_user"}}, 4500);
  extras = reduceTurnExtras(extras, {kind:"turn-state", turn:{...turn, phase:"streaming"}}, 34000);
  extras = reduceTurnExtras(extras, {kind:"turn-result", ...turn, result:{stopReason:"completed",exitCode:0,finalMessage:"done"}}, 40000);
  const fold = timelinePlan(FINISHED_TURN,false,{...opts,extras:extras.s}).blockAt.get("a1");
  expect(fold).toMatchObject({durationMs:9000});
});

it("23 recognizes the passing test at the end of a Codex edit command", () => {
  function renderRerun(command: string) {
    const items = FINISHED_TURN.map(item => item.kind !== "tool" ? item :
      item.id === "t1" ? { ...item, isError: true } :
      item.id === "t5" ? { ...item, input: { command } } : item);
    return html(createElement(Transcript, { items, timeline: true, streaming: false }));
  }
  expect(renderRerun("sed -i 's/x/y/' cart.js && npm test -- math")).not.toContain("1 failed");
  expect(renderRerun("echo 'rerun && npm test -- math'")).toContain("1 failed");
  expect(renderRerun("cd other && npm test -- math")).toContain("1 failed");
});
