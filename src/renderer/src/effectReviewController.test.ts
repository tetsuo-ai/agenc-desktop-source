import { describe, expect, it } from "vitest";
import type { EffectReview, EffectReviewRecord } from "../../shared/types.js";
import type { ResolveToolCallCommand } from "./resolveCommand.js";
import { EffectReviewController, type EffectReviewState } from "./effectReviewController.js";
import { effectEvidenceLine } from "./effectReviewCommand.js";
import { toolDisplayName } from "../../shared/toolNames.js";

function review(callId: string, stepId: string, sequence: number): EffectReview {
  const sha = String(sequence).padStart(64, "0");
  return {
    attempt: { runId: "run-1", stepId, unknownEventId: `event-${sequence}`, unknownSequence: sequence },
    toolCallId: callId,
    toolName: "browser_evaluate",
    arguments: "{}",
    output: "IPC lost",
    reason: "acknowledgement_lost",
    evidenceRef: `desktop-effect-review:sha256:${sha}`,
    evidenceSha256: sha,
    evidence: "{}",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const flush = () => new Promise((done) => setTimeout(done, 0));

/** Core's pending list, answered only when a test says so. */
function harness(initial: EffectReview[], running = false) {
  let core = [...initial];
  const reads: ReturnType<typeof deferred<readonly EffectReview[] | null>>[] = [];
  const answers: { command: ResolveToolCallCommand; reply: ReturnType<typeof deferred<boolean>> }[] = [];
  const states: EffectReviewState[] = [];
  const controller = new EffectReviewController("session-1", {
    read: () => { const read = deferred<readonly EffectReview[] | null>(); reads.push(read); return read.promise; },
    resolve: (command) => { const reply = deferred<boolean>(); answers.push({ command, reply }); return reply.promise; },
  }, (state) => states.push(state), running);
  return {
    controller, reads, answers,
    get state() { return controller.state; },
    set core(value: EffectReview[]) { core = value; },
    /** Answer the oldest unanswered read with Core's current list. */
    async serveRead() { reads.shift()!.resolve([...core]); await flush(); },
  };
}

const keys = (reviews: readonly EffectReview[]) => reviews.map((item) => `${item.toolCallId}@${item.attempt.stepId}`);

describe("effect review card state", () => {
  it("answers the exact attempt, removes only it, and reads Core again after every outcome", async () => {
    const first = review("call-1", "tool:turn-1:call-1", 3);
    const retry = review("call-1", "tool:turn-2:call-1", 7);
    const h = harness([first, retry]);
    await h.serveRead();
    expect(keys(h.state.reviews)).toEqual(["call-1@tool:turn-1:call-1", "call-1@tool:turn-2:call-1"]);

    const sent = h.controller.answer(first, "confirmed_no_effect");
    expect(h.answers[0]!.command).toMatchObject({ toolCallId: "call-1", attempt: first.attempt, evidenceSha256: first.evidenceSha256 });
    // One answer at a time.
    await h.controller.answer(retry, "confirmed_committed");
    expect(h.answers).toHaveLength(1);
    h.answers[0]!.reply.resolve(true);
    await flush();
    // The retry shares the call id and stays listed.
    expect(keys(h.state.reviews)).toEqual(["call-1@tool:turn-2:call-1"]);
    h.core = [retry];
    await h.serveRead();
    await sent;
    expect(keys(h.state.reviews)).toEqual(["call-1@tool:turn-2:call-1"]);

    // A refused answer (a stale record) keeps nothing local and reconciles.
    const refused = h.controller.answer(retry, "remains_unknown");
    h.answers[1]!.reply.resolve(false);
    await flush();
    expect(h.state.sendFailed).toBe(true);
    h.core = [];
    await h.serveRead();
    await refused;
    expect(h.state.reviews).toEqual([]);

    // A thrown answer also reconciles.
    h.core = [first];
    const reread = h.controller.refresh();
    await h.serveRead();
    await reread;
    const thrown = h.controller.answer(first, "confirmed_no_effect");
    h.answers[2]!.reply.reject(new Error("socket closed"));
    await flush();
    expect(h.reads).toHaveLength(1);
    await h.serveRead();
    await thrown;
    expect(keys(h.state.reviews)).toEqual(["call-1@tool:turn-1:call-1"]);
    expect(h.state.sendFailed).toBe(true);
  });

  it("ignores an older read that returns after a newer one", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    const h = harness([one]);
    const older = h.reads[0]!;
    void h.controller.refresh();
    h.reads[1]!.resolve([]);
    await flush();
    older.resolve([one]);
    await flush();
    expect(h.state.reviews).toEqual([]);
  });

  it("keeps a deferred answer from touching the list of a new turn", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    const two = review("call-2", "tool:turn-1:call-2", 5);
    const h = harness([one, two]);
    await h.serveRead();
    const sent = h.controller.answer(one, "confirmed_no_effect");
    h.controller.setRunning(true);
    expect(h.state.reviews).toEqual([]);
    h.answers[0]!.reply.resolve(true);
    await sent;
    // No read while the turn runs; the list stays empty and the answer is done.
    expect(h.reads).toHaveLength(0);
    expect(h.state.sendingKey).toBeNull();
    expect(h.state.reviews).toEqual([]);
    h.core = [two];
    h.controller.setRunning(false);
    await h.serveRead();
    expect(keys(h.state.reviews)).toEqual(["call-2@tool:turn-1:call-2"]);
  });

  it("does nothing after the view closes, so a session switch cannot leak an answer into another list", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    const h = harness([one]);
    await h.serveRead();
    const sent = h.controller.answer(one, "confirmed_committed");
    const before = h.state;
    h.controller.dispose();
    h.answers[0]!.reply.resolve(true);
    await sent;
    expect(h.state).toBe(before);
    expect(h.reads).toHaveLength(0);
    await h.controller.refresh();
    expect(h.reads).toHaveLength(0);
  });

  it("drops a review settled by another client on the next read", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    const h = harness([one]);
    await h.serveRead();
    h.core = [];
    void h.controller.refresh();
    await h.serveRead();
    expect(h.state.reviews).toEqual([]);
  });

  it("reports a failed read, and a refresh tries again", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    const h = harness([one]);
    h.reads.shift()!.reject(new Error("Core's retained effect evidence is incomplete."));
    await flush();
    expect(h.state).toMatchObject({ readFailed: true, reviews: [] });
    void h.controller.refresh();
    await h.serveRead();
    expect(h.state.readFailed).toBe(false);
    expect(keys(h.state.reviews)).toEqual(["call-1@tool:turn-1:call-1"]);
  });

  it("shows nothing on a Core that cannot check the exact attempt", async () => {
    const h = harness([]);
    h.reads.shift()!.resolve(null);
    await flush();
    expect(h.state).toMatchObject({ reviews: [], readFailed: false });
  });

  it("keeps how much of the chat's action record Core read, and calls a bare list or a failure whole", async () => {
    const one = review("call-1", "tool:turn-1:call-1", 3);
    // The chat look's reads of a split record, then a failed read, then the plain read.
    const answers: (readonly EffectReview[] | EffectReviewRecord | Error)[] = [
      { reviews: [one], record: "partial" }, { reviews: [], record: "split" }, new Error("daemon overloaded"), [one],
    ];
    const controller = new EffectReviewController("session-1", {
      read: async () => { const next = answers.shift()!; if (next instanceof Error) throw next; return next; },
      resolve: async () => false,
    }, () => {}, false);
    await flush();
    expect(controller.state).toMatchObject({ record: "partial", readFailed: false });
    expect(keys(controller.state.reviews)).toEqual(["call-1@tool:turn-1:call-1"]);
    await controller.refresh();
    expect(controller.state).toMatchObject({ record: "split", readFailed: false, reviews: [] });
    await controller.refresh();
    expect(controller.state).toMatchObject({ record: "whole", readFailed: true, reviews: [] });
    await controller.refresh();
    expect(controller.state).toMatchObject({ record: "whole", readFailed: false });
    expect(keys(controller.state.reviews)).toEqual(["call-1@tool:turn-1:call-1"]);
    // A new turn starts from nothing known, like the list.
    answers.push({ reviews: [], record: "split" });
    await controller.refresh();
    expect(controller.state.record).toBe("split");
    controller.setRunning(true);
    expect(controller.state).toMatchObject({ record: "whole", reviews: [], readFailed: false });
  });

  it("waits for the turn to end before the first read", async () => {
    const h = harness([review("call-1", "tool:turn-1:call-1", 3)], true);
    expect(h.reads).toHaveLength(0);
    h.controller.setRunning(false);
    await h.serveRead();
    expect(h.state.reviews).toHaveLength(1);
  });
});

describe("effect review card text", () => {
  it("names the tool the way the approval card does: an MCP tool without its server prefix", () => {
    expect(toolDisplayName("mcp.lane.lane_fail")).toBe("lane_fail");
    expect(toolDisplayName("mcp.agenc-desktop-control.browser_evaluate")).toBe("browser_evaluate");
    expect(toolDisplayName("Bash")).toBe("Run a command");
  });

  it("shows one evidence line: when it was recorded and a short fingerprint", () => {
    const sha = "f287de0517a963a5839c3a85fd6bbdeb9ed5166518d30640f4fa3c504732f9df";
    const time = new Date("2026-09-26T13:44:57.303Z").toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    expect(effectEvidenceLine({ recordedAt: "2026-09-26T13:44:57.303Z", evidenceSha256: sha })).toBe(`Recorded ${time}, fingerprint f287de05…`);
    expect(effectEvidenceLine({ evidenceSha256: sha })).toBe("Recorded, fingerprint f287de05…");
  });
});
