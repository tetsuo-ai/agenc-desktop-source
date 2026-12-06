import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  inspectTurnNotification,
  toUiTurnEventFromNotification,
} from "../src/main/turn-notification.js";
import { promptEventFromNotification } from "../src/vendor/agenc-sdk/events.js";
import { isSilentTurnResult, Transcript } from "../src/renderer/src/components/Transcript.js";
import { deniedActionText, deniedActionWords } from "../src/renderer/src/deniedAction.js";
import {
  createSessionProjection,
  materializeTranscript,
  reduceSessionProjection,
  type SessionProjection,
  type TranscriptItem,
} from "../src/renderer/src/sessionProjection.js";
import { unansweredUserItem } from "../src/renderer/src/sessionRecovery.js";
import type { UiTurnEvent } from "../src/shared/types.js";

/**
 * Denying a permission request is the user's decision, not an error. Core
 * ends that turn as `turn_aborted` with reason `approval_denied` and marks
 * the denied call's result `approvalDenied`; the transcript says what was
 * denied and offers no Retry or Switch model for it.
 */

const NOW = Date.parse("2026-09-22T00:00:00.000Z");

function sessionEvent(type: string, payload: Record<string, unknown>) {
  return {
    method: "event.session_event",
    params: {
      sessionId: "s-1",
      turnId: "turn-1",
      sequence: 7,
      event: { type, payload: { turnId: "turn-1", ...payload } },
    },
  };
}

function uiEvent(message: ReturnType<typeof sessionEvent>): UiTurnEvent | null {
  return toUiTurnEventFromNotification(
    inspectTurnNotification(message),
    promptEventFromNotification(message),
  );
}

function live(state: SessionProjection, event: UiTurnEvent): SessionProjection {
  return reduceSessionProjection(state, {
    type: "live_event",
    envelope: { event, operationId: "op-1", clientMessageId: "client-1", turnId: "turn-1" },
    receivedAt: NOW + 10,
  });
}

function deniedWriteTurn(): SessionProjection {
  let state = reduceSessionProjection(createSessionProjection(), {
    type: "submit_requested",
    operationId: "op-1",
    clientMessageId: "client-1",
    itemId: "user-client-1",
    content: "write the notes",
    submittedAt: NOW,
  });
  state = live(state, {
    type: "tool_call",
    requestId: "call-write",
    toolName: "Write",
    input: { file_path: "/work/outside/notes.txt", content: "w" },
  });
  const result = uiEvent(sessionEvent("tool_call_completed", {
    callId: "call-write",
    toolName: "Write",
    result: "{\"error\":\"Permission denied: Write. denied in AgenC Desktop\"}",
    isError: true,
    metadata: {
      approvalDenied: true,
      approvalFailure: { decision: "denied", source: "resolver", reason: "denied in AgenC Desktop" },
    },
  }));
  expect(result).not.toBeNull();
  return live(state, result!);
}

function endTurn(
  state: SessionProjection,
  stopReason: "stopped" | "errored",
): SessionProjection {
  return reduceSessionProjection(state, {
    type: "turn_result",
    operationId: "op-1",
    turnId: "turn-1",
    result: { stopReason, exitCode: stopReason === "stopped" ? 130 : 1, finalMessage: "" },
    receivedAt: NOW + 20,
  });
}

describe("a denied permission request", () => {
  it("keeps Core's denial marker on the tool result", () => {
    expect(uiEvent(sessionEvent("tool_call_completed", {
      callId: "call-1",
      result: "{\"error\":\"Permission denied: exec_command.\"}",
      isError: true,
      metadata: { approvalDenied: true },
    }))).toMatchObject({ type: "tool_result", requestId: "call-1", isError: true, approvalDenied: true });

    const ordinaryFailure = uiEvent(sessionEvent("tool_call_completed", {
      callId: "call-2",
      result: "no such file",
      isError: true,
    }));
    expect(ordinaryFailure).toMatchObject({ type: "tool_result", isError: true });
    expect(ordinaryFailure).not.toHaveProperty("approvalDenied");
  });

  it("does not report the approval_denied turn end as a stream failure", () => {
    expect(uiEvent(sessionEvent("turn_aborted", { reason: "approval_denied" }))).toBeNull();
  });

  it("says plainly which action was denied", () => {
    const tool = (toolName: string, input: unknown): Extract<TranscriptItem, { kind: "tool" }> => ({
      kind: "tool", id: toolName, requestId: toolName, toolName, input, state: "done", approvalDenied: true,
    });
    expect(deniedActionText(tool("Write", { file_path: "/work/outside/notes.txt" })))
      .toBe("You denied: Write to /work/outside/notes.txt");
    expect(deniedActionText(tool("exec_command", { cmd: "echo  DENY_ME" })))
      .toBe("You denied: exec_command: echo DENY_ME");
    expect(deniedActionText(tool("WebFetch", { url: "https://example.com" })))
      .toBe("You denied: WebFetch https://example.com");
    expect(deniedActionText(tool("spawn_agent", {}))).toBe("You denied: spawn_agent");
  });

  it("shows the denial, no errored marker and no retry when Core ends the turn as a user stop", () => {
    const items = materializeTranscript(endTurn(deniedWriteTurn(), "stopped"));
    const denied = items.find((item) => item.kind === "tool");
    expect(denied).toMatchObject({ toolName: "Write", approvalDenied: true });
    expect(deniedActionText(denied as Extract<TranscriptItem, { kind: "tool" }>))
      .toBe("You denied: Write to /work/outside/notes.txt");
    const marker = items.find((item) => item.kind === "turn-result");
    expect(marker).toBeDefined();
    expect(isSilentTurnResult(marker as Extract<TranscriptItem, { kind: "turn-result" }>)).toBe(true);
    expect(unansweredUserItem(items)).toBeUndefined();
  });

  it("offers no Retry or Switch model after a denial even from a daemon that reports it as errored", () => {
    const items = materializeTranscript(endTurn(deniedWriteTurn(), "errored"));
    expect(unansweredUserItem(items)).toBeUndefined();
  });

  it("still offers retry for a newer unanswered prompt after a denial", () => {
    const items = materializeTranscript(endTurn(deniedWriteTurn(), "stopped"));
    const newer: TranscriptItem = { kind: "user", id: "user-2", text: "try again" };
    expect(unansweredUserItem([...items, newer])).toBe(newer);
  });

  it("names the denied action in words in the chat look, never by the tool's id", () => {
    const tool = (toolName: string, input: unknown, stage?: "sandbox_escalation"): Extract<TranscriptItem, { kind: "tool" }> => ({
      kind: "tool", id: toolName, requestId: toolName, toolName, input, state: "done", approvalDenied: true,
      ...(stage !== undefined ? { approvalDeniedStage: stage } : {}),
    });
    // Core 0.19.37's apply_patch input, as the review recorded it.
    const patch = { input: "*** Begin Patch\n*** Update File: src/math.js\n@@\n export function add(a, b) {\n-  return a - b;\n+  return a + b;\n }\n*** End Patch\n" };
    expect(deniedActionWords(tool("apply_patch", patch), "/work")).toBe("You denied editing src/math.js");
    expect(deniedActionWords(tool("apply_patch", { input: "*** Begin Patch\n*** Add File: a.txt\n+a\n*** Update File: b.txt\n@@\n-b\n+c\n*** End Patch\n" })))
      .toBe("You denied editing 2 files");
    expect(deniedActionWords(tool("apply_patch", { input: "not a patch" }))).toBe("You denied editing a file");
    expect(deniedActionWords(tool("Write", { file_path: "/work/notes.txt", content: "x" }), "/work")).toBe("You denied writing notes.txt");
    expect(deniedActionWords(tool("Write", { file_path: "/work/outside/notes.txt" }), "/elsewhere")).toBe("You denied writing /work/outside/notes.txt");
    expect(deniedActionWords(tool("exec_command", { cmd: "echo  DENY_ME" }))).toBe("You denied running echo DENY_ME");
    expect(deniedActionWords(tool("exec_command", { cmd: "touch /x" }, "sandbox_escalation")))
      .toBe("You denied running touch /x again without the sandbox");
    expect(deniedActionWords(tool("WebFetch", { url: "https://example.com" }))).toBe("You denied fetching https://example.com");
    expect(deniedActionWords(tool("Grep", { pattern: "TODO" }))).toBe("You denied searching files for TODO");
    expect(deniedActionWords(tool("spawn_agent", {}))).toBe("You denied using spawn agent");
    expect(deniedActionWords(tool("mcp.github.create_issue", { query: "bug" }))).toBe("You denied using create issue: bug");
  });

  it("keeps main's denial line with the switch off and says it in words with it on", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u1", text: "Fix the add function", delivery: "committed" },
      { kind: "tool", id: "t1", requestId: "call-1", toolName: "apply_patch", state: "done", approvalDenied: true, turnId: "turn-1",
        input: { input: "*** Begin Patch\n*** Update File: src/math.js\n@@\n-  return a - b;\n+  return a + b;\n*** End Patch\n" } },
      { kind: "turn-result", id: "r1", ok: false, text: "turn interrupted", turnId: "turn-1", stopReason: "stopped" },
    ];
    const render = (timeline: boolean) => renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, sessionKey: "session-1", cwd: "/work", timeline,
    }));
    expect(render(false)).toContain("You denied: apply_patch</div>");
    const look = render(true);
    expect(look).toContain("You denied editing src/math.js");
    expect(look).not.toContain("apply_patch");
  });

  it("renders the denied call as its own transcript line", () => {
    const items = materializeTranscript(endTurn(deniedWriteTurn(), "stopped"));
    const html = renderToStaticMarkup(createElement(Transcript, {
      items,
      streaming: false,
      sessionKey: "session-1",
      onRetry: () => true,
    }));
    expect(html).toContain("You denied: Write to /work/outside/notes.txt");
    expect(html).not.toContain("turn errored");
  });
});
