import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";
import {
  absenceMeansSessionDied,
  deadSessionRecoveryAction,
  failedAdmissionRetryItem,
  recoverySessionRequest,
  unansweredUserItem,
} from "../src/renderer/src/sessionRecovery.js";

const defaults = {
  cwd: "/work/default",
  model: "gpt-5.6-luna",
  provider: "openai",
  permissionMode: "default" as const,
};

describe("a session's absence from the listing", () => {
  const base = {
    activeSessionId: "session_a",
    seenGeneration: 3,
    connectionGeneration: 3,
    seenIds: new Set(["session_a", "session_b"]),
    liveIds: new Set(["session_b"]),
  };

  it("means it died when it vanishes inside one connection", () => {
    expect(absenceMeansSessionDied(base)).toBe(true);
  });

  it("means nothing across a reconnect", () => {
    // Live: an in-app daemon restart re-listed sessions, the active one came
    // back absent because it was merely closed, and its pending message was
    // re-sent into a fresh session that redid finished work.
    expect(
      absenceMeansSessionDied({ ...base, connectionGeneration: 4 }),
    ).toBe(false);
  });

  it("means nothing for a session this connection never saw", () => {
    expect(
      absenceMeansSessionDied({ ...base, seenIds: new Set(["session_b"]) }),
    ).toBe(false);
  });

  it("means nothing while the session is still listed, or with none active", () => {
    expect(
      absenceMeansSessionDied({ ...base, liveIds: new Set(["session_a", "session_b"]) }),
    ).toBe(false);
    expect(absenceMeansSessionDied({ ...base, activeSessionId: null })).toBe(false);
  });
});

describe("dead session recovery", () => {
  it("continues with the dead session's contract instead of current defaults", () => {
    expect(
      recoverySessionRequest(
        { cwd: "/work/original" },
        {
          provider: "xai",
          model: "grok-4.6",
          permissionMode: "bypassPermissions",
          projectless: true,
        },
        { provider: "openai", model: "gpt-5.6-terra" },
        defaults,
      ),
    ).toEqual({
      cwd: "/work/original",
      provider: "xai",
      model: "grok-4.6",
      permissionMode: "bypassPermissions",
      projectless: true,
      lightMode: false,
    });
  });

  it("uses live model identity and a validated permission fallback", () => {
    expect(
      recoverySessionRequest(
        undefined,
        { permissionMode: "not-a-mode" },
        { provider: "anthropic", model: "claude-sonnet-4-5" },
        { ...defaults, permissionMode: "plan" },
      ),
    ).toEqual({
      cwd: "/work/default",
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      permissionMode: "plan",
      projectless: false,
      lightMode: false,
    });
  });

  it("keeps remembered identity after the daemon drops the dead session", () => {
    expect(
      recoverySessionRequest(undefined, undefined, undefined, defaults, {
        cwd: "/work/remembered",
        provider: "xai",
        model: "grok-4.5",
        permissionMode: "acceptEdits",
        projectless: true,
      }),
    ).toEqual({
      cwd: "/work/remembered",
      provider: "xai",
      model: "grok-4.5",
      permissionMode: "acceptEdits",
      projectless: true,
      lightMode: false,
    });
  });

  it("allows one automatic resend, then opens a blank recovery session", () => {
    const base = {
      alreadyHandled: false,
      cooldownElapsed: true,
      hasPrompt: true,
      hasWorkspace: true,
    };

    expect(
      deadSessionRecoveryAction({ ...base, isContinuation: false }),
    ).toBe("continue-and-resend");
    expect(
      deadSessionRecoveryAction({ ...base, isContinuation: true }),
    ).toBe("fresh-without-resend");
    expect(
      deadSessionRecoveryAction({
        ...base,
        alreadyHandled: true,
        isContinuation: true,
      }),
    ).toBe("ignore");
    expect(
      deadSessionRecoveryAction({
        ...base,
        isContinuation: false,
        cooldownElapsed: false,
      }),
    ).toBe("hand-back");
  });
});

describe("empty turn retry", () => {
  const user: Extract<TranscriptItem, { kind: "user" }> = {
    kind: "user",
    id: "user-1",
    text: "try this",
    delivery: "committed",
    clientMessageId: "client-1",
  };

  it("ignores bookkeeping and offers the unanswered user message", () => {
    expect(
      unansweredUserItem([
        user,
        {
          kind: "tool",
          id: "tool-1",
          requestId: "request-1",
          toolName: "search",
          state: "done",
        },
        { kind: "turn-result", id: "result-1", ok: false, text: "turn errored" },
      ]),
    ).toBe(user);
  });

  it("does not offer retry after visible assistant output or an error row", () => {
    expect(
      unansweredUserItem([
        user,
        { kind: "assistant", id: "assistant-1", text: "answer" },
      ]),
    ).toBeUndefined();
    expect(
      unansweredUserItem([
        user,
        { kind: "error", id: "error-1", text: "send failed" },
      ]),
    ).toBeUndefined();
  });

  it("does not turn an intentional stop into an empty-answer warning", () => {
    const stopped = {
      kind: "turn-result" as const,
      id: "stopped-1",
      ok: false,
      text: "turn interrupted",
      stopReason: "stopped" as const,
    };
    expect(unansweredUserItem([user, stopped])).toBeUndefined();

    const newerUser = { ...user, id: "user-2", text: "try again" };
    expect(unansweredUserItem([user, stopped, newerUser])).toBe(newerUser);
  });

  it("creates a new submission after a terminal provider failure", () => {
    expect(failedAdmissionRetryItem(user)).toBeUndefined();
    const failed = { ...user, delivery: "failed" as const };
    expect(failedAdmissionRetryItem(failed)).toBe(failed);
  });

  it("wires the empty-turn action to the same retry callback", () => {
    const source = readFileSync(
      new URL(
        "../src/renderer/src/components/SessionView.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    expect(source).toContain("onClick={() => void onRetry(emptyTurnUser)}");
    expect(source).toMatch(/>\s*Retry\s*<\/button>/);
  });
});
