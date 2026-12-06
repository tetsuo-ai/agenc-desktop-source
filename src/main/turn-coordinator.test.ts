import { describe, expect, it } from "vitest";

import type { PromptRequest } from "../shared/types.js";
import {
  cancellationResultIsStale,
  prepareReservedTurn,
  shouldDispatchReservedTurn,
  TurnAdmissionRegistry,
  type RegisteredTurn,
} from "./turn-coordinator.js";

interface TestTurn extends RegisteredTurn {
  cancelRequested: boolean;
}

const request = (
  sessionId: string,
  operationId: string,
): PromptRequest => ({
  sessionId,
  operationId,
  clientMessageId: `message-${operationId}`,
  content: `prompt-${operationId}`,
});

function admit(
  registry: TurnAdmissionRegistry<TestTurn>,
  value: PromptRequest,
) {
  return registry.admit(value, {
    daemonConnected: true,
    acceptedAt: "2026-08-17T00:00:00.000Z",
    create: () => ({
      sessionId: value.sessionId,
      operationId: value.operationId,
      clientMessageId: value.clientMessageId,
      cancelRequested: false,
    }),
  });
}

describe("TurnAdmissionRegistry", () => {
  it("reserves synchronously per session while allowing other sessions", () => {
    const registry = new TurnAdmissionRegistry<TestTurn>();
    const first = admit(registry, request("session-a", "one"));
    const overlap = admit(registry, request("session-a", "two"));
    const other = admit(registry, request("session-b", "three"));

    expect(first.admission.accepted).toBe(true);
    expect(overlap.admission).toMatchObject({
      accepted: false,
      code: "TURN_IN_PROGRESS",
      activeOperationId: "one",
    });
    expect(other.admission.accepted).toBe(true);
    expect(registry.values().map((turn) => turn.operationId)).toEqual([
      "one",
      "three",
    ]);
  });

  it("does not let stale cleanup release the current owner", () => {
    const registry = new TurnAdmissionRegistry<TestTurn>();
    const admitted = admit(registry, request("session-a", "one"));
    const turn = admitted.turn!;
    const staleCopy = { ...turn };

    expect(registry.release(staleCopy)).toBe(false);
    expect(registry.get("session-a")).toBe(turn);
    expect(registry.release(turn)).toBe(true);
    expect(registry.get("session-a")).toBeUndefined();
  });

  it("rejects stale cancellation identities", () => {
    const registry = new TurnAdmissionRegistry<TestTurn>();
    admit(registry, request("session-a", "current"));

    expect(
      registry.classifyCancel({
        sessionId: "session-a",
        operationId: "old",
      }).result,
    ).toMatchObject({ accepted: false, code: "STALE_OPERATION" });
    expect(
      registry.classifyCancel({
        sessionId: "session-a",
        operationId: "current",
      }).result,
    ).toMatchObject({ accepted: true, operationId: "current" });
  });

  it("detects a daemon turn that changed before cancellation", () => {
    expect(
      cancellationResultIsStale("turn-a", {
        cancelled: false,
        stale: true,
        activeTurnId: "turn-b",
      }),
    ).toBe(true);
    expect(
      cancellationResultIsStale("turn-a", {
        cancelled: true,
        activeTurnId: "turn-a",
      }),
    ).toBe(false);
  });

  it("keeps cancelled submitting work from dispatching", () => {
    const registry = new TurnAdmissionRegistry<TestTurn>();
    const turn = admit(registry, request("session-a", "one")).turn!;

    turn.cancelRequested = true;
    expect(shouldDispatchReservedTurn(turn)).toBe(false);
  });

  it("propagates setup failures before any turn can dispatch", async () => {
    await expect(
      prepareReservedTurn(
        { cancelRequested: false },
        {
          connect: () => Promise.reject(new Error("resume transport failed")),
          isOwner: () => true,
          currentSession: () => undefined,
          resume: () => Promise.resolve("unused"),
          saveSession: () => {},
        },
      ),
    ).rejects.toThrow("resume transport failed");
  });

  it("stops setup when cancellation wins before resume", async () => {
    const turn = { cancelRequested: false };
    let resumed = false;
    const result = await prepareReservedTurn(turn, {
      connect: async () => {
        turn.cancelRequested = true;
        return "client";
      },
      isOwner: () => true,
      currentSession: () => undefined,
      resume: async () => {
        resumed = true;
        return "session";
      },
      saveSession: () => {},
    });

    expect(result).toEqual({ ready: false, reason: "cancelled" });
    expect(resumed).toBe(false);
  });

  it("exposes active ownership for renderer reload snapshots", () => {
    const registry = new TurnAdmissionRegistry<TestTurn>();
    admit(registry, request("session-a", "one"));

    expect(registry.values()).toEqual([
      expect.objectContaining({
        sessionId: "session-a",
        operationId: "one",
        clientMessageId: "message-one",
      }),
    ]);
  });
});
