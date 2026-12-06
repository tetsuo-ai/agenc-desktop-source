/**
 * Runtime abort reasons must never reach the chat as agent speech.
 */
import { describe, expect, it } from "vitest";

import {
  isSilentRuntimeAbort,
  isSilentTurnResult,
  repeatedAbortIds,
  runtimeAbortText,
} from "../src/renderer/src/components/Transcript.js";

describe("runtimeAbortText", () => {
  it("explains a bare reason", () => {
    expect(runtimeAbortText("provider_overrun")).toMatch(/budget guardrail/i);
    expect(runtimeAbortText("provider_switched")).toMatch(/model was switched/i);
    expect(runtimeAbortText("user_interrupt")).toMatch(/at your request/i);
  });

  it("never reads a daemon stop out of text", () => {
    // That notice comes only from the structured turn_aborted{process_killed}
    // event; an assistant reply or an error can say "process_killed" too.
    expect(runtimeAbortText("process_killed")).toBeNull();
    expect(runtimeAbortText("execution admission cancelled: process_killed")).toBeNull();
    expect(isSilentRuntimeAbort("process_killed")).toBe(false);
  });

  it("strips the wrappers the runtime ships it in", () => {
    const wrapped = [
      "execution admission cancelled: provider_overrun",
      "AdmissionDeniedError: execution admission cancelled: provider_overrun",
      "⨯ execution admission cancelled: provider_overrun",
      "  provider_overrun  ",
    ];
    for (const text of wrapped) {
      expect(runtimeAbortText(text)).toMatch(/budget guardrail/i);
    }
  });

  it("silences a manual stop without silencing actionable aborts", () => {
    expect(isSilentRuntimeAbort("user_interrupt")).toBe(true);
    expect(
      isSilentRuntimeAbort(
        "AdmissionDeniedError: execution admission cancelled: user_interrupt",
      ),
    ).toBe(true);
    expect(isSilentRuntimeAbort("provider_overrun")).toBe(false);
    expect(isSilentRuntimeAbort("interrupted")).toBe(false);
    expect(
      isSilentTurnResult({
        kind: "turn-result",
        id: "stopped",
        ok: false,
        text: "turn interrupted",
        stopReason: "stopped",
      }),
    ).toBe(true);
    expect(
      isSilentTurnResult({
        kind: "turn-result",
        id: "errored",
        ok: false,
        text: "turn errored",
        stopReason: "errored",
      }),
    ).toBe(false);
  });

  it("collapses the rows one abort arrives on", () => {
    // The exact shape of the reported turn: streamed text, committed
    // message, the error, and the failed turn result.
    const items = [
      { id: "u1", text: "explore the page agenc.ag" },
      { id: "a1", text: "Landing page loaded." },
      { id: "a2", text: "provider_overrun" },
      { id: "e1", text: "AdmissionDeniedError: execution admission cancelled: provider_overrun" },
      { id: "e2", text: "execution admission cancelled: provider_overrun" },
      { id: "r1", text: "provider_overrun" },
    ];
    expect([...repeatedAbortIds(items)]).toEqual(["e1", "e2", "r1"]);
  });

  it("hides a generic terminal error only when canonical same-turn detail is shown", () => {
    const generic = { kind: "turn-result" as const, id: "failure", ok: false, text: "turn errored" };
    expect(isSilentTurnResult({ ...generic, failureDetailShown: true })).toBe(true);
    expect(isSilentTurnResult(generic)).toBe(false);
    expect(isSilentTurnResult({ ...generic, text: "Connection lost", failureDetailShown: true })).toBe(false);
    expect(isSilentTurnResult({ ...generic, ok: true, text: "turn complete", failureDetailShown: true })).toBe(false);
  });

  it("hides a repeat even with other lines interleaved", () => {
    const items = [
      { id: "u1", kind: "user", text: "research" },
      { id: "e1", text: "provider_overrun" },
      { id: "s1", text: "turn interrupted" },
      { id: "e2", text: "provider_overrun" },
    ];
    expect([...repeatedAbortIds(items)]).toEqual(["e2"]);
  });

  it("explains a later, different abort again", () => {
    const items = [
      { id: "a1", text: "provider_overrun" },
      { id: "a2", text: "provider_overrun" },
      { id: "a3", text: "Back to work." },
      { id: "a4", text: "provider_switched" },
    ];
    expect([...repeatedAbortIds(items)]).toEqual(["a2"]);
  });

  it("leaves real answers alone", () => {
    const answers = [
      "The provider_overrun happens when a step exceeds its reservation.",
      "provider_overrun is an internal reason",
      "Here is your essay about printing presses.",
      "",
    ];
    for (const text of answers) {
      expect(runtimeAbortText(text)).toBeNull();
    }
  });
});
