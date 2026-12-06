import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  Transcript,
  planNarration,
  stepClosedBy,
  stepReportText,
} from "../src/renderer/src/components/Transcript.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";

/**
 * A long plan used to read as silence: the sentence the model writes each
 * time it closes a step was a "short crumb between tool calls" and folded
 * into the ticker, so the chat showed nothing until the last step. The
 * note around a step completion is the progress report; it renders.
 */

let seq = 0;
const id = (): string => `i${(seq += 1)}`;
const user = (text: string): TranscriptItem => ({ kind: "user", id: id(), text });
const assistant = (text: string): TranscriptItem => ({
  kind: "assistant",
  id: id(),
  text,
});
const tool = (
  toolName: string,
  input: unknown,
  output?: string,
): TranscriptItem => ({
  kind: "tool",
  id: id(),
  requestId: id(),
  toolName,
  input,
  state: "done",
  // The runtime answered this call: the card and the notes only believe
  // planning calls that came back, because a stopped turn also marks
  // everything still running as done.
  settled: true,
  acceptedAnswer: true,
  ...(output !== undefined ? { output } : {}),
});
const done = (): TranscriptItem => ({
  kind: "turn-result",
  id: id(),
  ok: true,
  text: "",
});

function fourStepPlan(): {
  readonly items: TranscriptItem[];
  readonly close: (taskId: string) => TranscriptItem;
} {
  const items: TranscriptItem[] = [
    user("build a small game in four steps"),
    tool("TaskCreate", { subject: "Set up the canvas" }, "Created task #1"),
    tool("TaskCreate", { subject: "Move the player" }, "Created task #2"),
    tool("TaskCreate", { subject: "Spawn obstacles" }, "Created task #3"),
    tool("TaskCreate", { subject: "Score and restart" }, "Created task #4"),
  ];
  return {
    items,
    close: (taskId) => tool("TaskUpdate", { taskId, status: "completed" }),
  };
}

describe("plan step notes", () => {
  it("folds a silently closed step with its call in the timeline: the plan card says it", () => {
    const plan = fourStepPlan();
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      tool("Write", { file_path: "game.js" }),
      plan.close("1"),
      tool("TaskUpdate", { taskId: "2", status: "in_progress" }),
      tool("Write", { file_path: "player.js" }),
      assistant("The player moves now."),
      done(),
    ];
    expect(planNarration(items, false).stepReportByToolId.size).toBe(1);
    const timeline = renderToStaticMarkup(createElement(Transcript, { items, timeline: true, streaming: false }));
    expect(timeline).not.toContain("Completed:");
    expect(timeline).toContain("updated the plan");
    // Without the timeline the step still carries its line.
    expect(renderToStaticMarkup(createElement(Transcript, { items, streaming: false }))).toContain("Completed: Set up the canvas. Next: Move the player.");
  });

  it("names the step a TaskUpdate closed and the one that stands next", () => {
    const plan = fourStepPlan();
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      tool("Write", { file_path: "game.js" }),
      plan.close("1"),
      tool("TaskUpdate", { taskId: "2", status: "in_progress" }),
    ];
    expect(stepClosedBy(items, items.length - 2)).toEqual({
      done: ["Set up the canvas"],
      next: "Move the player",
    });
    // Starting a step closes nothing.
    expect(stepClosedBy(items, items.length - 1)).toBeNull();
    expect(
      stepReportText({ done: ["Set up the canvas"], next: "Move the player" }),
    ).toBe("Completed: Set up the canvas. Next: Move the player.");
    expect(stepReportText({ done: ["Score and restart"], next: undefined })).toBe(
      "Completed: Score and restart. That was the last step.",
    );
  });

  it("reads a TodoWrite that flips a todo to completed as closing that step", () => {
    const items: TranscriptItem[] = [
      user("go"),
      tool("TodoWrite", {
        todos: [
          { content: "Set up the canvas", status: "in_progress" },
          { content: "Move the player", status: "pending" },
        ],
      }),
      tool("TodoWrite", {
        todos: [
          { content: "Set up the canvas", status: "completed" },
          { content: "Move the player", status: "in_progress" },
        ],
      }),
    ];
    expect(stepClosedBy(items, 2)).toEqual({
      done: ["Set up the canvas"],
      next: "Move the player",
    });
    expect(stepClosedBy(items, 1)).toBeNull();
  });

  it("keeps the short note the model writes right after closing a step", () => {
    const plan = fourStepPlan();
    const note = assistant("Canvas is up. Next I make the player move.");
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      tool("Write", { file_path: "game.js" }),
      plan.close("1"),
      note,
      tool("TaskUpdate", { taskId: "2", status: "in_progress" }),
      tool("Write", { file_path: "player.js" }),
      assistant("All four steps are done; open index.html to play."),
      done(),
    ];
    const { absorbedNoteIds, stepReportByToolId, stepNoteIds } = planNarration(
      items,
      false,
    );
    expect(absorbedNoteIds.has(note.id)).toBe(false);
    // The model spoke, so no synthesized line doubles it, and the note is
    // part of the progress trail while the closing answer is not.
    expect(stepReportByToolId.size).toBe(0);
    expect(stepNoteIds.has(note.id)).toBe(true);
    expect(stepNoteIds.has(items.at(-2)!.id)).toBe(false);
  });

  it("keeps the note written just before the step is marked completed", () => {
    const plan = fourStepPlan();
    const note = assistant("Canvas done, marking it and moving on.");
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      tool("Write", { file_path: "game.js" }),
      note,
      plan.close("1"),
      tool("Write", { file_path: "player.js" }),
      done(),
    ];
    const { absorbedNoteIds, stepReportByToolId, stepNoteIds } = planNarration(
      items,
      false,
    );
    expect(absorbedNoteIds.has(note.id)).toBe(false);
    expect(stepReportByToolId.size).toBe(0);
    expect(stepNoteIds.has(note.id)).toBe(true);
  });

  it("synthesizes the line for a step closed without a word", () => {
    const plan = fourStepPlan();
    const closeOne = plan.close("1");
    const closeTwo = plan.close("2");
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      tool("Write", { file_path: "game.js" }),
      closeOne,
      tool("TaskUpdate", { taskId: "2", status: "in_progress" }),
      tool("Write", { file_path: "player.js" }),
      closeTwo,
      tool("TaskUpdate", { taskId: "3", status: "in_progress" }),
      tool("Write", { file_path: "obstacles.js" }),
      done(),
    ];
    const { stepReportByToolId } = planNarration(items, false);
    expect(stepReportByToolId.get(closeOne.id)).toBe(
      "Completed: Set up the canvas. Next: Move the player.",
    );
    expect(stepReportByToolId.get(closeTwo.id)).toBe(
      "Completed: Move the player. Next: Spawn obstacles.",
    );
  });

  it("waits for the note while the turn is still streaming", () => {
    const plan = fourStepPlan();
    const closeOne = plan.close("1");
    const items = [
      ...plan.items,
      tool("TaskUpdate", { taskId: "1", status: "in_progress" }),
      closeOne,
    ];
    expect(planNarration(items, true).stepReportByToolId.size).toBe(0);
    expect(planNarration(items, false).stepReportByToolId.get(closeOne.id)).toBe(
      "Completed: Set up the canvas. Next: Move the player.",
    );
  });

  it("still folds ordinary crumbs between tool calls into the ticker", () => {
    const crumb = assistant("Reading the file now.");
    const answer = assistant("Here is what the file does.");
    const items = [
      user("what does main.ts do"),
      tool("Read", { file_path: "main.ts" }),
      crumb,
      tool("Read", { file_path: "util.ts" }),
      answer,
      done(),
    ];
    const { absorbedNoteIds, stepReportByToolId } = planNarration(items, false);
    expect(absorbedNoteIds.has(crumb.id)).toBe(true);
    expect(absorbedNoteIds.has(answer.id)).toBe(false);
    expect(stepReportByToolId.size).toBe(0);
  });
});
