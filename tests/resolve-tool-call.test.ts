import { readFileSync } from "node:fs";
import { DAEMON_METHOD } from "../src/main/daemon-methods.js";

import { describe, expect, it } from "vitest";

import {
  isStaleEffectReviewError,
  parseResolveToolCallRequest,
  resolveToolCallParams,
} from "../src/main/resolve-tool-call.js";
import { routeComposerSubmission } from "../src/renderer/src/resolveCommand.js";

const SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

describe("standalone /resolve command routing", () => {
  it("routes complete evidence to recovery instead of normal chat", () => {
    expect(
      routeComposerSubmission(
        `/resolve call_m59th confirmed_no_effect local-file-read ${SHA}`,
      ),
    ).toEqual({
      kind: "resolve",
      command: {
        toolCallId: "call_m59th",
        disposition: "confirmed_no_effect",
        evidenceRef: "local-file-read",
        evidenceSha256: SHA,
      },
    });
  });

  it("routes a bare disposition as the user's own attestation, with no evidence file", () => {
    // Core records the attestation itself as the operator evidence; Desktop
    // neither invents a reference nor manufactures a digest.
    expect(
      routeComposerSubmission("/resolve call_m59th confirmed_no_effect"),
    ).toEqual({
      kind: "resolve",
      command: {
        toolCallId: "call_m59th",
        disposition: "confirmed_no_effect",
        attestation: "operator",
      },
    });
  });

  it("keeps ordinary messages on the existing message path", () => {
    expect(routeComposerSubmission("  continue building  ")).toEqual({
      kind: "message",
      text: "continue building",
    });
    expect(routeComposerSubmission("/resolver is not a command")).toEqual({
      kind: "message",
      text: "/resolver is not a command",
    });
    expect(routeComposerSubmission("please run /resolve later")).toEqual({
      kind: "message",
      text: "please run /resolve later",
    });
  });

  it.each([
    ["/resolve", "Usage:"],
    ["/resolve call_x", "Usage:"],
    ["/resolve call_x confirmed_no_effect local-file-read", "Usage:"],
    ["/resolve call_x guessed", "Disposition"],
    [`/resolve call_x guessed local-file-read ${SHA}`, "Disposition"],
    ["/resolve call_x confirmed_no_effect local-file-read short", "SHA-256"],
    [
      `/resolve call_x confirmed_no_effect local-file-read ${SHA}\ncontinue`,
      "single-line",
    ],
  ])("rejects malformed recovery input: %s", (input, message) => {
    const routed = routeComposerSubmission(input);
    expect(routed.kind).toBe("invalid-resolve");
    if (routed.kind === "invalid-resolve") {
      expect(routed.message).toContain(message);
    }
  });
});

describe("resolve tool-call IPC validation", () => {
  it("accepts only the evidence-bearing request passed to Core", () => {
    const request = {
      sessionId: "session_123",
      toolCallId: "call_m59th",
      disposition: "confirmed_no_effect",
      evidenceRef: "local-file-read",
      evidenceSha256: SHA,
    };
    expect(parseResolveToolCallRequest(request)).toEqual({
      ok: true,
      value: request,
    });
  });

  it("accepts an operator attestation without evidence fields", () => {
    const request = {
      sessionId: "session_123",
      toolCallId: "call_m59th",
      disposition: "remains_unknown",
      attestation: "operator",
    };
    expect(parseResolveToolCallRequest(request)).toEqual({
      ok: true,
      value: request,
    });
  });

  it("rejects an attestation mixed with evidence or of another kind", () => {
    for (const extra of [
      { attestation: "operator", evidenceRef: "local-file-read", evidenceSha256: SHA },
      { attestation: "system" },
    ]) {
      expect(
        parseResolveToolCallRequest({
          sessionId: "session_123",
          toolCallId: "call_m59th",
          disposition: "confirmed_no_effect",
          ...extra,
        }).ok,
      ).toBe(false);
    }
  });

  it("forwards exactly one of attestation or evidence to Core", () => {
    expect(
      resolveToolCallParams({
        sessionId: "session_123",
        toolCallId: "call_m59th",
        disposition: "confirmed_no_effect",
        attestation: "operator",
      }),
    ).toEqual({
      sessionId: "session_123",
      toolCallId: "call_m59th",
      disposition: "confirmed_no_effect",
      attestation: "operator",
    });
    expect(
      resolveToolCallParams({
        sessionId: "session_123",
        toolCallId: "call_m59th",
        disposition: "confirmed_no_effect",
        evidenceRef: "local-file-read",
        evidenceSha256: SHA,
      }),
    ).toEqual({
      sessionId: "session_123",
      toolCallId: "call_m59th",
      disposition: "confirmed_no_effect",
      evidenceRef: "local-file-read",
      evidenceSha256: SHA,
    });
  });

  it("rejects legacy or fabricated evidence shapes at the IPC boundary", () => {
    expect(
      parseResolveToolCallRequest({
        sessionId: "session_123",
        toolCallId: "call_m59th",
      }),
    ).toEqual({ ok: false, message: "Invalid resolution disposition." });
    expect(
      parseResolveToolCallRequest({
        sessionId: "session_123",
        toolCallId: "call_m59th",
        disposition: "confirmed_no_effect",
        evidenceRef: "local-file-read",
        evidenceSha256: "0".repeat(63),
      }),
    ).toEqual({
      ok: false,
      message: "Evidence SHA-256 must contain exactly 64 hexadecimal characters.",
    });
  });

  it("uses a dedicated RPC path, never message.send", () => {
    const daemon = readFileSync(
      new URL("../src/main/daemon.ts", import.meta.url),
      "utf8",
    );
    const start = daemon.indexOf("async resolveToolCall(");
    const end = daemon.indexOf("async #sessionFor(", start);
    const method = daemon.slice(start, end);
    // The bridge names methods through the typed map (src/main/daemon-methods.ts),
    // so the wire name is checked through the constant it resolves to.
    expect(method).toContain("DAEMON_METHOD.sessionResolveToolCall");
    expect(DAEMON_METHOD.sessionResolveToolCall).toBe("session.resolveToolCall");
    expect(method).not.toContain('"message.send"');
    expect(method).not.toContain("DAEMON_METHOD.messageSend");
  });

  it("reads effect reviews without resuming or attaching the chat", () => {
    // transcript() resumes the chat and attaches this app to its live
    // events. Done from the review card, that gave a Goal's chat a cursor
    // after its goal message was written, and the message sorted last.
    const daemon = readFileSync(
      new URL("../src/main/daemon.ts", import.meta.url),
      "utf8",
    );
    const start = daemon.indexOf("async effectReviews(");
    const method = daemon.slice(start, daemon.indexOf("async resolveToolCall(", start));
    expect(method).toContain("this.#readTranscriptRunId(client, sessionId)");
    for (const call of ["this.transcript(", "resumeSession(", "#sessionFor(", "#turnClientFor(", "#adoptLiveTurn("]) {
      expect(method).not.toContain(call);
    }
  });

  it("reviews on the session's attached turn connection, never the main one", () => {
    // Core accepts a review only from a client attached to that session on
    // the same connection; the main control connection attaches to nothing.
    const daemon = readFileSync(
      new URL("../src/main/daemon.ts", import.meta.url),
      "utf8",
    );
    const start = daemon.indexOf("async resolveToolCall(");
    const method = daemon.slice(start, daemon.indexOf("async #sessionFor(", start));
    expect(method).toContain("await this.#sessionFor(request.sessionId)");
    expect(method).toContain("await this.#turnClientFor(request.sessionId)");
    expect(method).toContain("this.#liveId(request.sessionId)");
    expect(method).not.toContain("#requireClient()");
  });
});

describe("exact recorded attempt (Core protocol 1.20)", () => {
  const attempt = {
    runId: "conv-1",
    stepId: "tool:turn-2:call_m59th",
    unknownEventId: "event:41",
    unknownSequence: 41,
  };
  const evidence = {
    sessionId: "session-1",
    toolCallId: "call_m59th",
    disposition: "confirmed_no_effect",
    evidenceRef: "local-file-read",
    evidenceSha256: SHA,
  };

  it("forwards the attempt with evidence or an attestation, exactly as validated", () => {
    const parsed = parseResolveToolCallRequest({ ...evidence, attempt });
    expect(parsed).toEqual({ ok: true, value: { ...evidence, attempt } });
    if (parsed.ok) expect(resolveToolCallParams(parsed.value)).toEqual({ ...evidence, attempt });
    const attested = parseResolveToolCallRequest({
      sessionId: "session-1", toolCallId: "call_m59th", disposition: "remains_unknown", attestation: "operator", attempt,
    });
    expect(attested.ok && resolveToolCallParams(attested.value)).toEqual({
      sessionId: "session-1", toolCallId: "call_m59th", disposition: "remains_unknown", attestation: "operator", attempt,
    });
  });

  it("sends no attempt when the request has none, so a typed /resolve keeps the earlier rule", () => {
    const parsed = parseResolveToolCallRequest(evidence);
    expect(parsed.ok && "attempt" in resolveToolCallParams(parsed.value)).toBe(false);
  });

  it("rejects a malformed attempt at the IPC boundary", () => {
    for (const bad of [
      "event:41",
      null,
      { ...attempt, callId: "call_m59th" },
      { runId: "conv-1", stepId: "tool:turn-2:call_m59th", unknownEventId: "event:41" },
      { ...attempt, stepId: "has space" },
      { ...attempt, unknownEventId: "" },
      { ...attempt, unknownSequence: 0 },
      { ...attempt, unknownSequence: 4.5 },
      { ...attempt, unknownSequence: "41" },
    ]) {
      expect(parseResolveToolCallRequest({ ...evidence, attempt: bad })).toEqual({
        ok: false,
        message: "Invalid recorded attempt.",
      });
    }
  });

  it("recognizes Core's stale-attempt refusal", () => {
    expect(isStaleEffectReviewError({ code: -32602, data: { code: "EFFECT_REVIEW_STALE" } })).toBe(true);
    expect(isStaleEffectReviewError({ code: -32602, data: { code: "INVALID_ARGUMENT" } })).toBe(false);
    expect(isStaleEffectReviewError(new Error("EFFECT_REVIEW_STALE"))).toBe(false);
  });
});
