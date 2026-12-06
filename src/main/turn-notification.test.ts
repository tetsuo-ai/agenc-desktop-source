import { describe, expect, it } from "vitest";

import { promptEventFromNotification, type JsonObject } from "../vendor/agenc-sdk/index.js";
import {
  inspectTurnNotification,
  notificationBelongsToTurn,
  toUiTurnEventFromNotification,
} from "./turn-notification.js";

function sessionEvent(
  type: string,
  payload: JsonObject,
  overrides: JsonObject = {},
): JsonObject {
  return {
    jsonrpc: "2.0",
    method: "event.session_event",
    params: {
      sessionId: "session-a",
      eventId: `event-${type}`,
      sequence: 9,
      runId: "run-a",
      historyEpoch: "epoch-a",
      ...overrides,
      event: {
        id: `inner-${type}`,
        type,
        payload,
      },
    },
  };
}

describe("turn notification normalization", () => {
  it("preserves model identity and optional per-call usage dimensions", () => {
    const message = sessionEvent("token_count", {
      promptTokens: 10, completionTokens: 5, totalTokens: 15,
      model: "claude-opus", provider: "anthropic", cachedInputTokens: 50,
      cacheCreationInputTokens: 20, reasoningOutputTokens: 3, webSearchRequests: 1,
    });
    expect(toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message))).toMatchObject({
      type: "context_usage", promptTokens: 10, completionTokens: 5, totalTokens: 15,
      model: "claude-opus", provider: "anthropic", cachedInputTokens: 50,
      cacheCreationInputTokens: 20, reasoningOutputTokens: 3, webSearchRequests: 1,
    });
  });
  it.each([
    ["history_cleared", {}, "cleared"],
    ["transcript_epoch", { reason: "compaction_rollback" }, "compaction_rollback"],
  ] as const)(
    "preserves the %s boundary and its new history identity",
    (type, payload, reason) => {
      const message = sessionEvent(type, payload, {
        runId: "run-b",
        historyEpoch: "epoch-b",
        sequence: 1,
      });
      const raw = inspectTurnNotification(message);

      expect(
        toUiTurnEventFromNotification(
          raw,
          promptEventFromNotification(message),
        ),
      ).toEqual({
        type: "history_reset",
        reason,
        eventId: `event-${type}`,
        sequence: 1,
        runId: "run-b",
        historyEpoch: "epoch-b",
      });
    },
  );

  it("correlates a durable user message by client message identity", () => {
    const raw = inspectTurnNotification(
      sessionEvent("user_message", {
        message: "hello",
        messageId: "client-message-a",
      }),
    );

    expect(raw).toMatchObject({
      eventId: "event-user_message",
      sequence: 9,
      runId: "run-a",
      historyEpoch: "epoch-a",
      userMessageId: "client-message-a",
    });
    expect(
      notificationBelongsToTurn(raw, {
        clientMessageId: "client-message-a",
        messageObserved: false,
      }),
    ).toBe(true);
    expect(
      notificationBelongsToTurn(raw, {
        clientMessageId: "somebody-else",
        messageObserved: false,
      }),
    ).toBe(false);
    expect(
      notificationBelongsToTurn(raw, {
        clientMessageId: "somebody-else",
        messageObserved: true,
        turnId: "local-turn",
      }),
    ).toBe(false);
    expect(
      toUiTurnEventFromNotification(
        raw,
        promptEventFromNotification(
          sessionEvent("user_message", {
            message: "hello",
            messageId: "client-message-a",
          }),
        ),
      ),
    ).toMatchObject({
      type: "user_message_committed",
      text: "hello",
      messageId: "client-message-a",
      eventId: "event-user_message",
    });
  });

  it("recognizes legacy session notifications nested under msg", () => {
    const raw = inspectTurnNotification({
      method: "event.session_event",
      params: {
        sessionId: "session-a",
        msg: {
          id: "legacy-user-event",
          type: "user_message",
          payload: {
            message: "hello",
            messageId: "client-message-a",
          },
        },
      },
    });

    expect(raw).toMatchObject({
      eventType: "user_message",
      eventId: "legacy-user-event",
      userMessageId: "client-message-a",
    });
  });

  it("rejects broadcasts for another daemon turn", () => {
    const raw = inspectTurnNotification({
      method: "event.agent_status",
      params: {
        sessionId: "session-a",
        eventId: "status-a",
        sequence: 11,
        status: "running",
        runStatus: "running",
        turnId: "other-turn",
      },
    });

    expect(
      notificationBelongsToTurn(raw, {
        clientMessageId: "client-message-a",
        messageObserved: true,
        turnId: "local-turn",
      }),
    ).toBe(false);
  });

  it("rejects a different client message before turn identity is known", () => {
    const raw = inspectTurnNotification({
      method: "event.message_chunk",
      params: {
        sessionId: "session-a",
        eventId: "chunk-a",
        sequence: 10,
        clientMessageId: "another-client-message",
        delta: "not ours",
      },
    });

    expect(
      notificationBelongsToTurn(raw, {
        clientMessageId: "client-message-a",
        messageObserved: true,
      }),
    ).toBe(false);
  });

  it("drops identityless prior-turn tails between the user marker and turn start", () => {
    const owner = {
      clientMessageId: "client-message-a",
      messageObserved: true,
    } as const;
    const staleCommit = inspectTurnNotification(
      sessionEvent("agent_message", { message: "previous answer" }),
    );
    const staleTerminal = inspectTurnNotification({
      method: "event.agent_status",
      params: {
        sessionId: "session-a",
        status: "completed",
        exitCode: 0,
      },
    });
    const localStart = inspectTurnNotification(
      sessionEvent(
        "turn_started",
        {},
        {
          turnId: "local-turn",
          clientMessageId: "client-message-a",
        },
      ),
    );

    expect(notificationBelongsToTurn(staleCommit, owner)).toBe(false);
    expect(notificationBelongsToTurn(staleTerminal, owner)).toBe(false);
    expect(notificationBelongsToTurn(localStart, owner)).toBe(true);
  });

  it("requires exact turn or client identity after binding", () => {
    const owner = {
      clientMessageId: "client-message-a",
      messageObserved: true,
      turnId: "local-turn",
    } as const;

    expect(
      notificationBelongsToTurn(
        inspectTurnNotification(
          sessionEvent("agent_message", { message: "identityless" }),
        ),
        owner,
      ),
    ).toBe(false);
    expect(
      notificationBelongsToTurn(
        inspectTurnNotification(
          sessionEvent(
            "agent_message",
            { message: "ours" },
            { turnId: "local-turn" },
          ),
        ),
        owner,
      ),
    ).toBe(true);
  });

  it("preserves delta and committed-message identities without text guesses", () => {
    const deltaMessage: JsonObject = {
      method: "event.message_chunk",
      params: {
        sessionId: "session-a",
        eventId: "event-agent_message_delta",
        sequence: 9,
        runId: "run-a",
        historyEpoch: "epoch-a",
        turnId: "turn-a",
        messageId: "assistant-a",
        delta: "ha",
      },
    };
    const commitMessage = sessionEvent(
      "agent_message",
      { message: "haha" },
      { turnId: "turn-a", messageId: "assistant-a" },
    );
    const deltaRaw = inspectTurnNotification(deltaMessage);
    const commitRaw = inspectTurnNotification(commitMessage);

    expect(
      toUiTurnEventFromNotification(
        deltaRaw,
        promptEventFromNotification(deltaMessage),
      ),
    ).toMatchObject({
      type: "text_delta",
      delta: "ha",
      eventId: "event-agent_message_delta",
      sequence: 9,
      turnId: "turn-a",
      messageId: "assistant-a",
    });
    expect(
      toUiTurnEventFromNotification(
        commitRaw,
        promptEventFromNotification(commitMessage),
      ),
    ).toMatchObject({
      type: "message_committed",
      text: "haha",
      eventId: "event-agent_message",
      turnId: "turn-a",
      messageId: "assistant-a",
    });
  });

  it.each([
    ["plan", true],
    ["bypassPermissions", false],
  ] as const)(
    "normalizes authoritative runtime permission mode %s",
    (permissionMode, active) => {
      const message = sessionEvent("run_runtime_settings_changed", {
        runId: "run-a",
        epoch: 3,
        permissionMode,
      });

      expect(
        toUiTurnEventFromNotification(
          inspectTurnNotification(message),
          promptEventFromNotification(message),
        ),
      ).toEqual({
        type: "plan_mode_changed",
        active,
        eventId: "event-run_runtime_settings_changed",
        sequence: 9,
        runId: "run-a",
        historyEpoch: "epoch-a",
      });
    },
  );

  it.each([
    ["mode_changed_to_plan", true],
    ["mode_exited_plan", false],
  ] as const)(
    "normalizes the compatibility warning %s",
    (cause, active) => {
      const message = sessionEvent("warning", {
        cause,
        message: "mode changed",
      });

      expect(
        toUiTurnEventFromNotification(
          inspectTurnNotification(message),
          promptEventFromNotification(message),
        ),
      ).toMatchObject({ type: "plan_mode_changed", active });
    },
  );

  it("does not infer plan state from unrelated warnings", () => {
    const message = sessionEvent("warning", {
      cause: "stream_model_failed",
      message: "provider unavailable",
    });

    expect(
      toUiTurnEventFromNotification(
        inspectTurnNotification(message),
        promptEventFromNotification(message),
      ),
    ).toMatchObject({ type: "stream_failed" });
  });

it("turns a tool completion into a tool_result with readable output", () => {
    const message = sessionEvent("tool_call_completed", {
      callId: "call-9",
      result: "total 12\ndrwxr-xr-x .\n\n[exec exit_code=0 wall_time=0.06s tokens=93]",
      isError: false,
    });
    const raw = inspectTurnNotification(message);

    expect(
      toUiTurnEventFromNotification(
        raw,
        promptEventFromNotification(message),
      ),
    ).toMatchObject({
      type: "tool_result",
      requestId: "call-9",
      output: "total 12\ndrwxr-xr-x .",
    });
  });

  it("reads MCP-style content parts and keeps the error flag", () => {
    const message = sessionEvent("tool_call_completed", {
      callId: "call-10",
      result: [{ type: "text", text: "no such file" }],
      isError: true,
    });
    const raw = inspectTurnNotification(message);

    expect(
      toUiTurnEventFromNotification(
        raw,
        promptEventFromNotification(message),
      ),
    ).toMatchObject({
      type: "tool_result",
      requestId: "call-10",
      output: "no such file",
      isError: true,
    });
  });
});
