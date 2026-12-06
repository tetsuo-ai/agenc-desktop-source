import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { TodoCard, checklistWrittenInLatestTurn, latestTodos } from "./TodoCard.js";

/**
 * The card is built from the arguments of the planning calls, not from the
 * runtime's answers, so it used to believe calls the runtime had refused and
 * to keep the last step spinning long after the turn that wrote it ended.
 */

const write = (
  todos: readonly { content: string; status: string }[],
  overrides: Record<string, unknown> = {},
) => ({ kind: "tool", toolName: "TodoWrite", acceptedAnswer: true, input: { todos }, ...overrides });

const prompt = { kind: "user" };

describe("the list the card shows", () => {
  it("takes the newest accepted write", () => {
    expect(
      latestTodos([
        write([{ content: "Build", status: "in_progress" }]),
        write([
          { content: "Build", status: "completed" },
          { content: "Verify", status: "in_progress" },
        ]),
      ]),
    ).toEqual([
      { content: "Build", status: "completed" },
      { content: "Verify", status: "in_progress" },
    ]);
  });

  it("ignores a write the runtime refused", () => {
    // The model omitted activeForm; the runtime rejected the call and its own
    // list still has Verify open. Believing this call struck every row through
    // and then hid the card, because a finished list is not shown.
    const rows = latestTodos([
      write([
        { content: "Build", status: "completed" },
        { content: "Verify", status: "in_progress" },
      ]),
      write(
        [
          { content: "Build", status: "completed" },
          { content: "Verify", status: "completed" },
        ],
        { acceptedAnswer: false },
      ),
    ]);
    expect(rows.map((row) => row.status)).toEqual(["completed", "in_progress"]);
  });

  it("ignores a write that has not come back yet, or that only a stopped turn marked done", () => {
    expect(
      latestTodos([
        write([{ content: "Build", status: "in_progress" }]),
        write([{ content: "Build", status: "completed" }], { acceptedAnswer: undefined }),
      ]),
    ).toEqual([{ content: "Build", status: "in_progress" }]);
  });


  it("still follows TaskCreate and TaskUpdate rows", () => {
    expect(
      latestTodos([
        { kind: "tool", toolName: "TaskCreate", acceptedAnswer: true, input: { subject: "Ship" }, output: "created #7" },
        { kind: "tool", toolName: "TaskUpdate", acceptedAnswer: true, input: { taskId: "7", status: "completed" } },
        { kind: "tool", toolName: "TaskCreate", acceptedAnswer: true, input: { subject: "Review" } },
      ]),
    ).toEqual([
      { content: "Ship", status: "completed" },
      { content: "Review", status: "pending" },
    ]);
  });
});

describe("whose turn the list belongs to", () => {
  it("is the running turn while that turn writes it", () => {
    expect(checklistWrittenInLatestTurn([prompt, write([{ content: "Build", status: "in_progress" }])])).toBe(true);
  });

  it("is not a later, unrelated turn", () => {
    expect(
      checklistWrittenInLatestTurn([
        prompt,
        write([{ content: "Build", status: "in_progress" }]),
        { kind: "user" },
      ]),
    ).toBe(false);
  });

  it("ends the moment the session moves to another turn, before that turn writes anything", () => {
    // A daemon turn starts with no prompt and no rows of its own; the session
    // already knows which turn it is on, and that is what decides.
    const items = [prompt, write([{ content: "Build", status: "in_progress" }], { turnId: "turn-2" })];
    expect(checklistWrittenInLatestTurn(items, { turnId: "turn-2" })).toBe(true);
    expect(checklistWrittenInLatestTurn(items, { turnId: "turn-3" })).toBe(false);
  });

  it("ends when the session has moved to another turn, even with no boundary row at all", () => {
    // A second transport failure with the same text is deduplicated away, so
    // the dead turn leaves nothing behind: only the turn the rows name is left.
    expect(
      checklistWrittenInLatestTurn([
        prompt,
        write([{ content: "Build", status: "in_progress" }], { turnId: "turn-2" }),
        { kind: "assistant", turnId: "turn-3" },
      ]),
    ).toBe(false);
  });

  it("stays live while the turn that wrote it is still the one running", () => {
    expect(
      checklistWrittenInLatestTurn([
        prompt,
        write([{ content: "Build", status: "in_progress" }], { turnId: "turn-2" }),
        { kind: "assistant", turnId: "turn-2" },
      ]),
    ).toBe(true);
  });

  it("ends with a turn that died on a dropped connection, which writes no result", () => {
    expect(
      checklistWrittenInLatestTurn([
        prompt,
        write([{ content: "Build", status: "in_progress" }]),
        { kind: "error" },
        { kind: "assistant" },
      ]),
    ).toBe(false);
  });

  it("ends with its own turn, even when nobody typed the next one", () => {
    // A child agent waking up, a mailbox message or a resume starts a turn with
    // no user row at all; the old card used to start pulsing again.
    expect(
      checklistWrittenInLatestTurn([
        prompt,
        write([{ content: "Build", status: "in_progress" }]),
        { kind: "turn-result" },
        { kind: "assistant" },
      ]),
    ).toBe(false);
  });

  it("keeps the card live when a prompt is committed while its own turn still runs", () => {
    // A queued prompt is committed without ending the turn it will follow, so
    // the row order says "new turn" while the session is still streaming the
    // old one. Identity is what decides, and it says the work goes on.
    expect(
      checklistWrittenInLatestTurn(
        [
          write([{ content: "Verify", status: "in_progress" }], { turnId: "A" }),
          { kind: "user" },
          { kind: "assistant", turnId: "A" },
        ],
        { turnId: "A" },
      ),
    ).toBe(true);
  });

  it("follows the operation when the turn has no name yet", () => {
    // A call can be made and answered before the daemon names the turn. The
    // operation is there from the first event, and it is the same work.
    expect(
      checklistWrittenInLatestTurn(
        [write([{ content: "Verify", status: "in_progress" }], { operationId: "op-A" })],
        { operationId: "op-A" },
      ),
    ).toBe(true);
  });

  it("does not claim a write made by another operation", () => {
    expect(
      checklistWrittenInLatestTurn(
        [write([{ content: "Verify", status: "in_progress" }], { operationId: "op-A" })],
        { operationId: "op-B", turnId: "B" },
      ),
    ).toBe(false);
  });

  it("stays paused through the next submission, which has no turn yet", () => {
    // The turn ended and a prompt was typed. Nothing about the new work is
    // named yet, and the finished list must not light up in the meantime.
    expect(
      checklistWrittenInLatestTurn([
        write([{ content: "Verify", status: "in_progress" }], { turnId: "A", operationId: "op-A" }),
        { kind: "assistant", turnId: "A" },
        { kind: "turn-result" },
        { kind: "user" },
      ]),
    ).toBe(false);
  });

  it("stops when the transcript shows the turn finished, even if the session still names it", () => {
    // A snapshot can prove the owner completed while the session's own idea of
    // the running turn is behind. The proof in the rows wins.
    expect(
      checklistWrittenInLatestTurn(
        [
          write([{ content: "Verify", status: "in_progress" }], { turnId: "A", operationId: "op-A" }),
          { kind: "assistant", turnId: "A" },
          { kind: "turn-result" },
        ],
        { turnId: "A", operationId: "op-A" },
      ),
    ).toBe(false);
  });

  it("does not claim a write that names no turn when a later row names one", () => {
    expect(
      checklistWrittenInLatestTurn([
        write([{ content: "Verify", status: "in_progress" }]),
        { kind: "assistant", turnId: "B" },
      ]),
    ).toBe(false);
  });

  it("keeps a running turn's list live when another turn's ending lands after it", () => {
    // A transcript interleaves turns: the marker for a turn that finished can
    // be ordered after rows written by a turn that is still going.
    expect(
      checklistWrittenInLatestTurn(
        [
          { kind: "assistant", turnId: "A" },
          write([{ content: "Verify", status: "in_progress" }], { turnId: "B" }),
          { kind: "turn-result", turnId: "A" },
        ],
        { turnId: "B" },
      ),
    ).toBe(true);
  });

  it("keeps a running turn's list live when another turn's failure lands after it", () => {
    expect(
      checklistWrittenInLatestTurn(
        [
          { kind: "user" },
          write([{ content: "Verify", status: "in_progress" }], { turnId: "B" }),
          { kind: "error", operationId: "op-P" },
        ],
        { turnId: "B", operationId: "op-B" },
      ),
    ).toBe(true);
  });

  it("still stops when the ending is its own", () => {
    expect(
      checklistWrittenInLatestTurn(
        [
          write([{ content: "Verify", status: "in_progress" }], { turnId: "B", operationId: "op-B" }),
          { kind: "turn-result", turnId: "B", operationId: "op-B" },
        ],
        { turnId: "B", operationId: "op-B" },
      ),
    ).toBe(false);
  });

  it("does not let an unrelated ending reopen a plan its own turn already closed", () => {
    expect(
      checklistWrittenInLatestTurn(
        [
          write([{ content: "Verify", status: "in_progress" }], { turnId: "B", operationId: "op-B" }),
          { kind: "turn-result", turnId: "B", operationId: "op-B" },
          { kind: "turn-result", turnId: "A", operationId: "op-A" },
        ],
        { turnId: "B", operationId: "op-B" },
      ),
    ).toBe(false);
  });

  it("ends a write that knew only its operation with a marker that knew only its turn", () => {
    // The call was answered before the daemon named the turn, and the marker
    // that ended that turn names only the turn. The session knows both.
    expect(
      checklistWrittenInLatestTurn(
        [
          { kind: "user" },
          write([{ content: "Verify", status: "in_progress" }], { operationId: "op-A" }),
          { kind: "assistant", turnId: "A" },
          { kind: "turn-result", turnId: "A" },
        ],
        { turnId: "A", operationId: "op-A" },
      ),
    ).toBe(false);
  });

  it("does not count a refused write as this turn's", () => {
    expect(
      checklistWrittenInLatestTurn([prompt, write([{ content: "Build", status: "in_progress" }], { acceptedAnswer: false })]),
    ).toBe(false);
  });
});

describe("a step left open by a turn that ended", () => {
  const todos = [
    { content: "Build", status: "completed" as const },
    { content: "Verify", status: "in_progress" as const },
  ];
  const markup = (working: boolean) =>
    renderToStaticMarkup(createElement(TodoCard, { todos, open: true, working, onToggle: () => {} }));

  it("reads as stopped, not as running", () => {
    expect(markup(false)).toContain("todo-row in_progress paused");
    expect(markup(false)).toContain("out of 2 tasks completed");
  });

  it("keeps its live mark while its own turn runs", () => {
    expect(markup(true)).not.toContain("paused");
    expect(markup(true)).toContain("working");
  });
});
