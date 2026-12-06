import { goalTerminalMessage } from "./goalRunDetails.js";
import { describe, expect, it } from "vitest";
import { goalClosingMessage, goalRunEndNotice } from "../renderer/src/goalNarration.js";
import { goalProviderWait, readGoalStopDetail } from "./goalRunDetails.js";

const failedStep = (sequence: number, finalMessage: string) => ({
  sequence, eventId: `event:${sequence}`, runId: "wf-1", category: "effect", kind: "effect_result", event: "effect_result",
  payload: { stepId: "workflow.plan", outcome: "failed", evidence: { stage: "workflow.plan", attempt: 1, child: { status: "failed", finalMessage } } },
});
const page = (events: object[], hasMore = false): any => ({
  source: { kind: "run_journal" }, gap: null, events, hasMore,
  nextAfterSequence: (events.at(-1) as { sequence?: number } | undefined)?.sequence ?? 0,
});

describe("why a stopped Goal's step failed", () => {
  it("is the last failed child's own message in the run's journal", async () => {
    const reads: number[] = [];
    const detail = await readGoalStopDetail("wf-1", async ({ afterSequence = 0 }) => {
      reads.push(afterSequence);
      return afterSequence === 0
        ? page([failedStep(24, "workflow plan child errored: execution admission deny: unpriced_under_hard_cap")], true)
        : page([failedStep(35, "workflow plan child errored: zai error: Z.AI code 1113 reports insufficient balance"),
          { sequence: 37, eventId: "event:37", runId: "wf-1", category: "run", kind: "run_terminal", event: "run_terminal",
            payload: { status: "failed", stopReason: "step_retries_exhausted", finalMessage: "workflow.plan failed terminally after 2 attempt(s)" } }]);
    });
    expect(detail).toBe("workflow plan child errored: zai error: Z.AI code 1113 reports insufficient balance");
    expect(reads).toEqual([0, 24]);
  });

  it("reports verification after a provider error was recovered by a successful retry", async () => {
    const events = [
      failedStep(1, "workflow plan child errored: zai error: insufficient balance"),
      { kind: "effect_result", payload: { stepId: "workflow.plan", outcome: "committed" } },
      { kind: "effect_result", payload: { stepId: "workflow.verify", outcome: "failed" } },
      { kind: "run_terminal", payload: { status: "failed", stopReason: "verification_failed" } },
    ];
    const detail = await readGoalStopDetail("wf-1", async () => page(events));
    expect(detail).toBeNull();
    const input = { runId: "wf-1", status: "failed", stopReason: "verification_failed", detail };
    expect(goalClosingMessage(input)).toBe("The Goal stopped: verification did not establish that the goal was complete. Your files are unchanged.");
    expect(goalRunEndNotice(input).text).toBe("The Goal stopped: verification did not establish that the goal was complete.");
  });

  it("explains exhausted DeepSeek credits from the terminally failed child's journal message", async () => {
    const message = "turn_failed: deepseek error: provider credits or billing quota exhausted";
    const failure = failedStep(1, message);
    failure.payload.stepId = "workflow.implement";
    const detail = await readGoalStopDetail("wf-1", async () => page([
      failure,
      { kind: "run_terminal", payload: { status: "failed", stopReason: "step_retries_exhausted",
        finalMessage: "workflow.implement failed terminally after 2 attempt(s)" } },
    ]));
    expect(detail).toBe(message);
    expect(goalClosingMessage({ runId: "wf-1", status: "failed", stopReason: "step_retries_exhausted", detail }))
      .toBe("The Goal stopped: DeepSeek says the account has no credits left. Your files are unchanged.");
  });

  it.each([
    "workflow plan child errored: zai error: insufficient balance",
    "turn_failed: deepseek error: provider credits or billing quota exhausted",
  ])("only uses the terminal stage's detail despite an earlier failure: %s", async (message) => {
    const terminal = { kind: "run_terminal", payload: { status: "failed", stopReason: "step_retries_exhausted",
      finalMessage: "workflow.implement failed terminally after 2 attempt(s)" } };
    const oldFailure = failedStep(1, message);
    expect(await readGoalStopDetail("wf-1", async () => page([oldFailure, terminal]))).toBeNull();
    const implementation = failedStep(2, "workflow implement child errored: gemini error: rejected");
    implementation.payload.stepId = "workflow.implement";
    expect(await readGoalStopDetail("wf-1", async () => page([oldFailure, implementation, terminal])))
      .toBe(implementation.payload.evidence.child.finalMessage);
    for (const outcome of ["committed", "failed"]) {
      const retry = { kind: "effect_result", payload: { stepId: "workflow.implement", outcome } };
      expect(await readGoalStopDetail("wf-1", async () => page([oldFailure, implementation, retry, terminal])))
        .toBeNull();
    }
  });

  it("is null when the journal records no failed child, or cannot be read", async () => {
    expect(await readGoalStopDetail("wf-1", async () => page([]))).toBeNull();
    expect(await readGoalStopDetail("wf-1", async () => ({ ...page([]), source: { kind: "unavailable" } }))).toBeNull();
  });
});

describe("a Goal step waiting on its provider", () => {
  it("is read from the running step in Core's run.status", () => {
    const steps = [
      { stepId: "workflow.intake", stage: "workflow.intake", status: "committed", attempts: 1 },
      { stepId: "workflow.plan", stage: "workflow.plan", status: "running", attempts: 1,
        providerWait: { cause: "provider_rate_limited", message: "The provider is limiting requests. Retrying in 30 s.", retryAt: "2026-09-26T20:00:30.000Z" } },
    ];
    expect(goalProviderWait(steps)).toEqual({
      providerWait: { cause: "provider_rate_limited", message: "The provider is limiting requests. Retrying in 30 s.", retryAt: "2026-09-26T20:00:30.000Z" },
    });
    const outage = [{ ...steps[1], providerWait: { cause: "provider_outage_wait", message: "grok unavailable; retry 1 in 30 s" } }];
    expect(goalProviderWait(outage)).toEqual({ providerWait: { cause: "provider_outage_wait", message: "grok unavailable; retry 1 in 30 s" } });
  });

  it("is absent on older Core, on a step that is not running, and on a malformed field", () => {
    expect(goalProviderWait(undefined)).toEqual({});
    expect(goalProviderWait([{ status: "running" }])).toEqual({});
    expect(goalProviderWait([{ status: "committed", providerWait: { cause: "provider_rate_limited", message: "x" } }])).toEqual({});
    expect(goalProviderWait([{ status: "running", providerWait: { cause: "provider_rate_limited", message: "  " } }])).toEqual({});
    expect(goalProviderWait([{ status: "running", providerWait: "waiting" }])).toEqual({});
  });
});


describe("Core terminal reason projected into Desktop", () => {
  it.each([
    "A required verification command failed or timed out.",
    "The verification commands passed, but the verifier judged the result partial or incomplete.",
    "The verification commands passed, but the verifier judged the result incorrect.",
    "The verification commands passed, but the verifier did not return a verdict.",
  ])("preserves the existing run.result output: %s", finalMessage => {
    const projected = goalTerminalMessage({ output: { available: true, finalMessage } });
    expect(projected).toEqual({ finalMessage });
    const input = { runId: "run-1", status: "failed", stopReason: "verification_failed", ...projected };
    expect(goalClosingMessage(input)).toContain(finalMessage);
    expect(goalRunEndNotice(input).text).toContain(finalMessage);
  });
  it.each([undefined, null, {}, { finalMessage: "wrong level" }, { output: null }, { output: { available: true, finalMessage: null } }, { output: { available: false, finalMessage: "unavailable" } }, { output: { available: true, finalMessage: "  " } }])(
    "omits missing terminal messages", workflow => expect(goalTerminalMessage(workflow)).toEqual({}),
  );
});


describe("recovering a stopped Goal's worktree", () => {
  it.each(["workflow.worktree", "workflow.worktree#2"])("recovers committed %s only while its directory exists", async (stepId) => {
    const { readGoalWorktree } = await import("./goalRunDetails.js");
    const events = [{ kind: "effect_result", payload: { stepId, outcome: "committed",
      evidence: { worktree: { path: "/repo/.worktrees/run", branch: "agenc/run" } } } }];
    expect(await readGoalWorktree("wf-1", async () => page(events), async () => true))
      .toEqual({ worktreePath: "/repo/.worktrees/run", branch: "agenc/run" });
    expect(await readGoalWorktree("wf-1", async () => page(events), async () => false)).toBeNull();
    expect(await readGoalWorktree("wf-1", async () => page([{ ...events[0], payload: { ...events[0]!.payload, outcome: "failed" } }]), async () => true)).toBeNull();
  });
});
