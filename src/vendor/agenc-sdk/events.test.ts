import { describe, expect, it } from "vitest";

import { promptEventFromNotification, terminalStatusFromNotification } from "./events.js";

describe("terminalStatusFromNotification", () => {
  it("recognizes Core's dedicated turn_failed marker and preserves its bounded public reason", () => {
    expect(terminalStatusFromNotification({
      method: "event.session_event",
      params: { turnId: "turn-1", event: {
        type: "turn_failed",
        payload: { turnId: "turn-1", code: "compact_failed", message: "x".repeat(2_100), debug: "secret" },
      } },
    })).toEqual({ code: 1, message: "x".repeat(2_000) });
  });

  it("keeps malformed or mismatched failure markers nonterminal", () => {
    for (const payload of [
      { turnId: "turn-1", code: "invalid code", message: "failed" },
      { turnId: "turn-1", code: "compact_failed", message: { debug: "private" } },
      { turnId: "turn-other", code: "compact_failed", message: "failed" },
    ]) {
      expect(terminalStatusFromNotification({
        method: "event.session_event",
        params: { turnId: "turn-1", event: { type: "turn_failed", payload } },
      })).toBeNull();
    }
    expect(terminalStatusFromNotification({
      method: "event.session_event",
      params: { event: { type: "turn_failed", payload: { code: "compact_failed", message: "failed" } } },
    })).toBeNull();
  });

  it("preserves an empty public message for compatibility with Core's terminal contract", () => {
    expect(terminalStatusFromNotification({
      method: "event.session_event",
      params: { event: { type: "turn_failed", payload: {
        turnId: "turn-1", code: "compact_failed", message: "",
      } } },
    })).toEqual({ code: 1, message: "" });
  });

  it("keeps recoverable nested tool errors nonterminal", () => {
    expect(
      terminalStatusFromNotification({
        method: "event.session_event",
        params: {
          event: {
            id: "call-recoverable",
            type: "error",
            recoverableToolError: true,
            payload: {
              message: "edit rejected before mutation",
            },
          },
        },
      }),
    ).toBeNull();
  });

  it("keeps every nested error event nonterminal: Core closes a failed turn with turn_failed", () => {
    // Observed on a real session: Core emitted these while the turn went on
    // for another minute and then closed it with turn_complete.
    for (const payload of [
      {
        cause: "schema_validation_failed",
        message:
          "<tool_use_error>InputValidationError: MultiEdit failed due to the following issues:\nThe required parameter `edits` is missing</tool_use_error>",
      },
      {
        cause: "schema_validation_failed",
        message:
          "<tool_use_error>InputValidationError: shell_workspace_file_write_disallowed: Unable to confirm workspace write targets for this shell command.</tool_use_error>",
      },
      { message: "maximum turns exceeded" },
    ]) {
      expect(
        terminalStatusFromNotification({
          method: "event.session_event",
          params: {
            sessionId: "s-1",
            turnId: "turn-1",
            event: { id: "turn-error", type: "error", payload },
          },
        }),
      ).toBeNull();
    }
  });

  it("keeps canonical agent error statuses terminal", () => {
    expect(
      terminalStatusFromNotification({
        method: "event.agent_status",
        params: {
          status: "error",
          runStatus: "errored",
          message: "agent failed",
        },
      }),
    ).toEqual({
      code: 1,
      message: "agent failed",
    });
  });
});

describe("promptEventFromNotification permission requests", () => {
  const plan = "# Plan\n\n- add the search route\n";
  const planFilePath = "/home/user/.agenc/plans/harbor-engine-c43c1bf4.md";

  it("keeps the plan Core attaches to an ExitPlanMode request beside its tool input", () => {
    expect(promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", eventId: "event:28134", requestId: "event:28134",
        callId: "call-exit-plan", toolName: "ExitPlanMode", permissions: ["tool.use"],
        reason: "Permission required to use ExitPlanMode",
        input: { plan, planFilePath }, planContent: plan, planFilePath,
      },
    })).toEqual({
      type: "permission_request", eventId: "event:28134", requestId: "event:28134",
      callId: "call-exit-plan", toolName: "ExitPlanMode", permissions: ["tool.use"],
      reason: "Permission required to use ExitPlanMode",
      input: { plan, planFilePath }, planContent: plan, planFilePath,
    });
  });

  it("drops plan fields that are not text", () => {
    const event = promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", requestId: "request-1", toolName: "ExitPlanMode", permissions: ["tool.use"],
        planContent: { text: plan }, planFilePath: 7,
      },
    });
    expect(event).toMatchObject({ type: "permission_request", requestId: "request-1" });
    expect(event).not.toHaveProperty("planContent");
    expect(event).not.toHaveProperty("planFilePath");
  });

  // Core's own shape (runtime/src/session/event-log.ts, FileWriteApprovalPreview):
  // one of three tagged states, never a plain string.
  it("keeps the existing content a Write or Edit would overwrite beside its tool input", () => {
    const overwritten = "line one\nline two\n";
    expect(promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", eventId: "event:9001", requestId: "request-write", callId: "call-write",
        toolName: "Write", permissions: ["tool.use"],
        input: { file_path: "/tmp/example.txt", content: "new line one\n" },
        fileWritePreview: { kind: "existing", content: overwritten },
      },
    })).toEqual({
      type: "permission_request", eventId: "event:9001", requestId: "request-write", callId: "call-write",
      toolName: "Write", permissions: ["tool.use"],
      input: { file_path: "/tmp/example.txt", content: "new line one\n" },
      fileWritePreview: { kind: "existing", content: overwritten },
    });
  });

  it("keeps a missing-file preview, which carries no content", () => {
    const event = promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", requestId: "request-write", toolName: "Write", permissions: ["tool.use"],
        fileWritePreview: { kind: "missing" },
      },
    });
    expect(event).toMatchObject({ type: "permission_request", fileWritePreview: { kind: "missing" } });
  });

  it("keeps an unavailable preview and its reason", () => {
    const event = promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", requestId: "request-write", toolName: "Write", permissions: ["tool.use"],
        fileWritePreview: { kind: "unavailable", reason: "file is a symlink outside the workspace" },
      },
    });
    expect(event).toMatchObject({
      type: "permission_request",
      fileWritePreview: { kind: "unavailable", reason: "file is a symlink outside the workspace" },
    });
  });

  it("drops a fileWritePreview that is not one of Core's three known shapes", () => {
    for (const malformed of [
      "line one\nline two\n", // the old plain-string shape: no longer trusted
      { kind: "existing" }, // existing without content
      { kind: "existing", content: 7 }, // content not text
      { kind: "unavailable" }, // unavailable without reason
      { kind: "unavailable", reason: null }, // reason not text
      { kind: "future-kind", content: "x" }, // a kind Core has not defined yet
      null,
      42,
      ["existing"],
    ]) {
      const event = promptEventFromNotification({
        method: "event.permission_request",
        params: {
          sessionId: "session-1", requestId: "request-write", toolName: "Write", permissions: ["tool.use"],
          fileWritePreview: malformed,
        },
      });
      expect(event, JSON.stringify(malformed)).toMatchObject({ type: "permission_request", requestId: "request-write" });
      expect(event, JSON.stringify(malformed)).not.toHaveProperty("fileWritePreview");
    }
  });

  it("leaves fileWritePreview off a request that carries none", () => {
    const event = promptEventFromNotification({
      method: "event.permission_request",
      params: {
        sessionId: "session-1", requestId: "request-bash", toolName: "Bash", permissions: ["shell"],
        input: { command: "pwd" },
      },
    });
    expect(event).not.toHaveProperty("fileWritePreview");
  });
});
