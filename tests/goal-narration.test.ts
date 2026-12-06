import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cleanGoalStageMessage,
  goalClosingMessage,
  goalDeliveredCommit,
  goalRunEndNotice,
  goalStopDetailReason,
  goalStoppedSentence,
  goalStageChildRunId,
  goalStageNarration,
} from "../src/renderer/src/goalNarration.js";

// Goal E2E 2026-09-25, run wf-1420ce58 (DeepSeek, default mode): every stage
// committed, yet the chat showed only the plan and implement messages, then
// "Done". The verify stage asked for "<run>:verify#1", which Core never
// names (its child is "<run>:verify-agent#1"), and the review stage's final
// message is Core's review record, pure JSON, which the cleaner drops. The
// closing "Done" never said the change is a commit outside every branch, so
// the project's files looked untouched.
const run = "wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9";
const reviewRecord = "{\"artifact\":{\"bytes\":1672,\"digest\":\"sha256:2c861a22dc1481d6f30a50037de1d884ec538fbea5dbce60a543fe34d7e87756\",\"recordedAt\":\"2026-09-25T18:52:53.330Z\",\"role\":\"independent_review\",\"step\":{\"runId\":\"wf-1420ce58-8cf6-4ab3-a06d-5bbbd07934f9\",\"stepId\":\"workflow.review\"},\"storagePath\":\"cas://sha256/2c861a22dc1481d6f30a50037de1d884ec538fbea5dbce60a543fe34d7e87756\"},\"kind\":\"agenc.workflow.review-terminal.v1\",\"review\":{\"findings\":[{\"body\":\"The middle replacement uses `[^a-z0-9]+`, which treats any character outside ASCII a\u2013z/0\u20139 as a separator. Since the task specifies replacing runs of characters that are \\\"not letters or digits\\\", accented or non-Latin letters (e.g. `\u00e9`, `\u00fc`, `\u4e2d`) are letters and arguably should be kept rather than converted to dashes. For example `slugify(\\\"Caf\u00e9\\\")` returns `\\\"caf\\\"` instead of `\\\"caf\u00e9\\\"`/`\\\"cafe\\\"`, and `slugify(\\\"\u00dcn\u00efcode\\\")` returns `\\\"n-code\\\"`. If ASCII-only behavior is intended this is fine, but the literal spec wording (\\\"letters\\\") suggests Unicode letters should be preserved. Worth confirming intent; tests currently only exercise ASCII input.\",\"codeLocation\":{\"absolutePath\":\"src/slug.js\",\"lineRange\":{\"end\":5,\"start\":5}},\"confidenceScore\":0.3,\"priority\":3,\"title\":\"Non-ASCII letters and digits are stripped instead of preserved\"}],\"overallConfidenceScore\":0.75,\"overallCorrectness\":\"correct\",\"overallExplanation\":\"The implementation satisfies the stated behavior for ASCII input: it lowercases, trims, collapses runs of non-alphanumerics into a single dash, and strips leading/trailing dashes. The regex ordering is correct (lowercasing happens before matching, and the global flag is present so both leading and trailing dashes are removed), and the included tests cover lowercasing/trimming, run collapsing, dash stripping, the all-punctuation edge case, and idempotence, all passing (npm test exit 0). The only nuance is that the character class is ASCII-only, so non-ASCII letters are treated as separators; this is a minor interpretation gap rather than a clear defect.\"},\"reviewerModel\":\"deepseek-flash\"}";
const finalMessage = "verified change completed at ea3a2589d5c11c2e2fe5a4443562c3947299b890 (record sha256:b19108b6f540f176c20c2da9b2839ff97df75fec31a051c430e24f0f76df06ea, ledger seal sha256:7f5614fdec9005fc5a0fef2c75b0b1aac7c62f70f345b4b64ea71e17f893c5eb). Non-blocking risks recorded in the risk register: non-blocking review finding: Non-ASCII letters and digits are stripped instead of preserved";

describe("which child narrates a Goal stage", () => {
  it("names each stage's child the way Core does", () => {
    expect(goalStageChildRunId(run, "workflow.plan", 1)).toBe(`${run}:plan#1`);
    expect(goalStageChildRunId(run, "workflow.implement", 2)).toBe(`${run}:implement#2`);
    expect(goalStageChildRunId(run, "workflow.verify", 1)).toBe(`${run}:verify-agent#1`);
    expect(goalStageChildRunId(run, "workflow.review", 1)).toBe(`${run}:review#1`);
  });
  it("has no child for the stages Core runs itself", () => {
    for (const stage of ["workflow.intake", "workflow.worktree", "workflow.finalize"]) {
      expect(goalStageChildRunId(run, stage, 1)).toBeNull();
    }
  });
});

describe("what a settled stage says", () => {
  it("reads the reviewer's verdict, explanation and findings out of Core's review record", () => {
    const text = goalStageNarration("workflow.review", reviewRecord, "approved");
    expect(text).toMatch(/^Independent review: the reviewer approved the change\.\n\nThe implementation satisfies the stated behavior for ASCII input/);
    expect(text).toContain("\n\nFindings:\n- Non-ASCII letters and digits are stripped instead of preserved");
    expect(text).not.toContain("sha256:");
  });
  it("keeps the reviewer's dollar signs as text, not as a math formula", () => {
    const record = JSON.stringify({
      kind: "agenc.workflow.review-terminal.v1",
      review: { findings: [{ title: "Costs $5 per $1 of input" }], overallCorrectness: "correct",
        overallExplanation: "It lowercases, then replace(/[^a-z0-9]+/g, \"-\") -> replace(/^-+|-+$/g, \"\"); total $0.02.",
        overallConfidenceScore: 0.8 },
      reviewerModel: "deepseek-flash", artifact: { digest: "sha256:1" },
    });
    const text = goalStageNarration("workflow.review", record, "approved")!;
    expect(text).toContain("replace(/^-+|-+\\$/g, \"\"); total \\$0.02.");
    expect(text).toContain("- Costs \\$5 per \\$1 of input");
  });
  it("says a rejection plainly", () => {
    expect(goalStageNarration("workflow.review", reviewRecord, "rejected")).toMatch(/^Independent review: the reviewer rejected the change\./);
  });
  it("keeps the prose of the other stages and still drops a bare JSON payload", () => {
    expect(goalStageNarration("workflow.verify", "Verification complete.\n\nVERDICT: PASS")).toBe("Verification complete.\n\nVERDICT: PASS");
    expect(goalStageNarration("workflow.plan", "{\"artifact\":{}}")).toBeNull();
    expect(cleanGoalStageMessage("Plan: add slugify.\n{\"digest\":\"sha256:1\"}")).toBe("Plan: add slugify.");
  });
});

describe("how a Goal run ends in its chat", () => {
  it("names the commit Core delivered and how to take it, because the files are not changed", () => {
    expect(goalDeliveredCommit(finalMessage)).toBe("ea3a2589d5c11c2e2fe5a4443562c3947299b890");
    expect(goalClosingMessage({ runId: run, status: "completed", check: "npm test", finalMessage })).toBe(
      "Done. The change passed `npm test`, a verification agent and an independent review. " +
      "It is saved as commit `ea3a2589d5c1`. " +
      "Your files change only when you apply it: run `git merge ea3a2589d5c1` in the project folder.",
    );
  });
  it("points at the Apply button when the message has one, in words still true after applying", () => {
    // The message stays in the chat after Apply: "your files are not changed
    // yet" then sat above "Already in your files." (Goal E2E, trial a3).
    const text = goalClosingMessage({ runId: run, status: "completed", check: "npm test", finalMessage, applyButton: true });
    expect(text).toBe(
      "Done. The change passed `npm test`, a verification agent and an independent review. " +
      "It is saved as commit `ea3a2589d5c1`. " +
      "Your files change only when you apply it: with Apply to my files below, or with `git merge ea3a2589d5c1` in the project folder.",
    );
    expect(text).not.toMatch(/not changed yet/);
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain("applyButton: !failed && applyCwd !== null,");
  });
  it("does not claim a check proved the change when the project has none", () => {
    const text = goalClosingMessage({ runId: run, status: "completed", check: "true", finalMessage });
    expect(text).toContain("This project has no test command, so a verification agent and an independent review judged the change.");
    expect(text).not.toContain("passed `true`");
  });
  it("falls back to the run's ref when Core's message names no commit", () => {
    expect(goalClosingMessage({ runId: run, status: "completed", check: "npm test", finalMessage: null }))
      .toContain(`run \`git merge refs/agenc/runs/${run}\``);
  });
  it("says in words why a run stopped, never Core's code", () => {
    expect(goalClosingMessage({ runId: run, status: "failed", stopReason: "verification_failed" }))
      .toBe("The Goal stopped: verification did not establish that the goal was complete. Your files are unchanged.");
    expect(goalClosingMessage({ runId: run, status: "failed", stopReason: "review_rejected" }))
      .toBe("The Goal stopped: the review did not approve the change. Your files are unchanged.");
    expect(goalClosingMessage({ runId: run, status: "cancelled", cancelledByUser: true }))
      .toBe("You stopped the Goal. Your files are unchanged.");
    expect(goalClosingMessage({ runId: run, status: "cancelled" }))
      .toBe("The Goal stopped before it finished. Your files are unchanged.");
    for (const reason of [
      "verification_failed", "review_rejected", "base_moved_conflict", "budget_exhausted", "policy_denied",
      "approval_required", "unknown_outcome_effect", "evidence_invalid", "step_retries_exhausted", "new_reason",
    ]) {
      for (const text of [
        goalClosingMessage({ runId: run, status: "failed", stopReason: reason }),
        goalRunEndNotice({ status: "failed", stopReason: reason }).text,
      ]) {
        expect(text).toMatch(/^The Goal stopped: [a-z][^_]*\./);
        expect(text).not.toContain(reason);
        expect(text).not.toContain("failed");
        expect(text).not.toContain("—");
      }
    }
  });
  it("is what the app writes, after the last stages have spoken", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain("goalStepMessage(child)");
    expect(app).toContain("goalStageChildRunId(status.runId, step.stage, step.attempts)");
    expect(app).toMatch(/Promise\.all\(pendingMessages.values\(\)\)[\s\S]{0,1500}goalClosingMessage\(/);
    expect(app).not.toContain("proven by the verification command");
    // The ticker does not say "running true" for a project without a test command.
    expect(app).toContain('key === "verify" && goalRun.check === "true"');
  });
});

describe("the notice when a Goal run ends", () => {
  it("is not an error when the user stopped the run", () => {
    // Core ends a user's cancel as cancelled, with no stop reason.
    expect(goalRunEndNotice({ status: "cancelled", cancelledByUser: true })).toEqual({ tone: "info", text: "Goal run cancelled." });
  });

  it("stays an error when Core cancelled the run itself, as at its deadline", () => {
    // A passed deadline also ends as cancelled with no stop reason
    // ("workflow cancelled at <step>: deadline_expired"); only the app knows the user did not ask.
    expect(goalRunEndNotice({ status: "cancelled" })).toEqual({ tone: "error", text: "The Goal stopped before it finished." });
    expect(goalRunEndNotice({ status: "cancelled", cancelledByUser: false })).toEqual({ tone: "error", text: "The Goal stopped before it finished." });
  });

  it("stays an error when the spend cap or a failure ended the run, with its reason in words", () => {
    expect(goalRunEndNotice({ status: "failed", stopReason: "verification_failed" })).toEqual({
      tone: "error", text: "The Goal stopped: verification did not establish that the goal was complete.",
    });
    expect(goalRunEndNotice({ status: "failed", stopReason: "budget_exhausted" })).toEqual({
      tone: "error", text: "The Goal stopped: it reached a run limit.",
    });
    expect(goalRunEndNotice({ status: "failed", stopReason: "step_retries_exhausted", cancelledByUser: true })).toEqual({
      tone: "error", text: "The Goal stopped: one of its steps kept failing.",
    });
    expect(goalRunEndNotice({ status: "failed" })).toEqual({ tone: "error", text: "The Goal stopped: it could not finish." });
  });

  it("says where a finished run's change is", () => {
    expect(goalRunEndNotice({ status: "completed" })).toEqual({
      tone: "info", text: "Goal run finished: the change is saved as a commit for you to apply.",
    });
  });
});

describe("a stopped Goal names Core's reason for its failed step", () => {
  const stopped = (detail: string) => goalStoppedSentence({ status: "failed", stopReason: "step_retries_exhausted", detail });

  it("says an unpriced model cannot keep to the spending limit", () => {
    expect(stopped("workflow plan child errored: execution admission deny: unpriced_under_hard_cap")).toBe(
      "The Goal stopped: Core could not price this model. Update Core and try again.",
    );
  });

  it("says the provider's account has no credits", () => {
    const text = stopped("workflow plan child errored: zai error: Z.AI code 1113 reports insufficient balance or plan entitlement. This is a billing/configuration error.");
    expect(text).toMatch(/^The Goal stopped: .+ says the account has no credits left\.$/);
  });

  it.each([
    "turn_failed: deepseek error: provider credits or billing quota exhausted",
    "workflow implement child errored: deepseek error: provider credits or billing quota exhausted",
    "deepseek error: provider credits or billing quota exhausted",
    "LLMFundsError: deepseek error: billing refused",
    "turn_failed: LLMFundsError: deepseek error: billing refused",
  ])("explains Core's exhausted credits in both stop messages: %s", (detail) => {
    const input = { runId: run, status: "failed", stopReason: "step_retries_exhausted", detail };
    expect(goalRunEndNotice(input)).toEqual({
      tone: "error", text: "The Goal stopped: DeepSeek says the account has no credits left.",
    });
    expect(goalClosingMessage(input)).toBe(
      "The Goal stopped: DeepSeek says the account has no credits left. Your files are unchanged.",
    );
  });

  it.each([
    ["grok", "xAI refused the request: the account has run out of credits, reached its spending limit, or needs a Grok subscription.", "xAI Grok"],
    ["zai", "Z.AI code 1113 reports insufficient balance or plan entitlement.", "Z.AI"],
    ["zai", "Z.AI code 1308 refuses the request for the account's plan or quota. This is not a transient rate limit, so it is not retried.", "Z.AI"],
    ["anthropic", "Your credit balance is too low to access the Anthropic API.", "Anthropic"],
    ["openai", "You exceeded your current quota, please check your plan and billing details.", "OpenAI"],
  ])("explains %s billing refusals", (provider, message, name) => {
    expect(stopped(`workflow implement child errored: ${provider} error: ${message}`)).toBe(
      `The Goal stopped: ${name} says the account has no credits left.`,
    );
  });

  it.each([
    "workflow implement child errored: deepseek error: rate limit exceeded (HTTP 429)",
    "workflow implement child errored: gemini error: RESOURCE_EXHAUSTED per-minute quota exceeded",
  ])("does not mistake throttling for exhausted credits: %s", (detail) => {
    expect(stopped(detail)).toBe("The Goal stopped: the provider is limiting requests. Try again later.");
  });

  it("says a run that could not make its worktree never got a copy to work in", () => {
    // Desktop review 2026-11-18, Core 0.19.37 on macOS: every Goal stopped at workflow.worktree.
    const finalMessage = "workflow.worktree failed terminally after 2 attempt(s). git worktree add failed: Preparing worktree (resetting branch 'worktree-m5-wfc520d19362'; was at c29c32c) fatal: could not open '/repo/.agenc-worktrees/m5-wfc520d19362/.git' for writing: Operation not permitted";
    expect(goalStoppedSentence({ status: "failed", stopReason: "step_retries_exhausted", detail: null, finalMessage })).toBe(
      "The Goal stopped: it could not set up its own copy of the project to work in.",
    );
    // Core's account words still win when the journal has them, and other steps keep the fallback.
    expect(goalStoppedSentence({ status: "failed", stopReason: "step_retries_exhausted", detail: "deepseek error: provider credits or billing quota exhausted", finalMessage }))
      .toBe("The Goal stopped: DeepSeek says the account has no credits left.");
    expect(goalStoppedSentence({ status: "failed", stopReason: "step_retries_exhausted", finalMessage: "workflow.plan failed terminally after 2 attempt(s)." }))
      .toBe("The Goal stopped: one of its steps kept failing.");
  });

  it("keeps the fallback for an unrecognized turn failure", () => {
    expect(stopped("turn_failed: deepseek error: unexpected failure")).toBe(
      "The Goal stopped: one of its steps kept failing.",
    );
  });

  it("says the provider refused access, with its HTTP status", () => {
    expect(stopped("workflow plan child errored: grok authentication failed (HTTP 403)")).toBe(
      "The Goal stopped: it could not connect to the selected provider. Check its sign-in or API key in Settings, then try again.",
    );
  });

  it.each([
    'gemini error: { "error": { "code": 400, "message": "Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly." } }',
    "zai error: FUNCTION_INVOCATION_FAILED.",
    "zai error: Method not allowed FUNCTION_INVOCATION_FAILED fra1:fra1::mm4fh-1790447318146-f73a04ebe8dc [openai_category=unknown]",
    "gemini error: Missing thought_signature.",
    "gemini error: Invalid functionCall field.",
    "gemini error: <html><body>Bad request</body></html>",
    "gemini error: Request id: 987654321abcdef",
    "gemini error: Unexpected rejection.",
    "unknown-provider error: FUNCTION_INVOCATION_FAILED!",
  ])("never quotes provider diagnostics: %s", (error) => {
    const text = stopped(`workflow plan child errored: ${error}`);
    expect(text).toBe("The Goal stopped: the provider rejected a request.");
    expect(text).not.toContain("—");
  });

  it.each([
    "verification_failed", "review_rejected", "budget_exhausted", "policy_denied", "new_reason",
  ])("preserves the terminal reason %s despite an earlier provider failure", (stopReason) => {
    const input = { status: "failed", stopReason };
    expect(goalStoppedSentence({ ...input, detail: "workflow plan child errored: zai error: insufficient balance" }))
      .toBe(goalStoppedSentence(input));
  });

  it("keeps the step reason when Core's words name nothing to act on", () => {
    expect(goalStopDetailReason("VERDICT: FAIL the test does not cover sub")).toBeNull();
    expect(goalStopDetailReason(null)).toBeNull();
    expect(stopped("workflow plan child errored: execution admission deny: deadline_expired")).toBe(
      "The Goal stopped: it reached its time limit.",
    );
    expect(goalStoppedSentence({ status: "failed", stopReason: "verification_failed", detail: "VERDICT: FAIL" }))
      .toBe("The Goal stopped: verification did not establish that the goal was complete.");
  });

  it("puts the same reason in the notice and the closing line", () => {
    const detail = "workflow plan child errored: execution admission deny: unpriced_under_hard_cap";
    expect(goalRunEndNotice({ status: "failed", stopReason: "step_retries_exhausted", detail }).text).toBe(stopped(detail));
    expect(goalClosingMessage({ runId: run, status: "failed", stopReason: "step_retries_exhausted", detail }))
      .toBe(`${stopped(detail)} Your files are unchanged.`);
  });

  it("is what the app shows: the reason is read before the notice and the closing line", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain("window.agenc.goalStopDetail(status.runId)");
    expect(app).toMatch(/stopDetail\.then\(\(detail\) => \{[\s\S]*?setSessionNotice\(goalRunEndNotice\(/);
  });
});

describe("the Goal ticker while a step waits on its provider", () => {
  it("shows Core's wait message in place of the stage phrase", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    expect(app).toContain("goalRun?.providerWait?.message ?? goalThought");
  });
});

describe("estimated Goal costs", () => {
  it("labels estimated cost in the retained terminal message", () => {
    expect(goalClosingMessage({runId: "goal", status: "failed", stopReason: "budget_exhausted", costUsd: 2.5, costEstimated: true}))
      .toContain("Estimated cost: $2.50.");
    expect(goalClosingMessage({runId: "goal", status: "failed", costUsd: 2.5})).not.toContain("Estimated cost");
  });
});

describe("conflicting Goal requirements", () => {
  it("keeps the planner's specific explanation in the notice and saved result", () => {
    const finalMessage = "The planner found conflicting requirements: answer() cannot return both 0 and 1 for the same call.";
    const input = { runId: run, status: "failed", stopReason: "requirement_conflict", finalMessage };
    expect(goalRunEndNotice(input).text).toBe(finalMessage);
    expect(goalClosingMessage(input)).toContain(finalMessage);
    expect(goalRunEndNotice({ ...input, finalMessage: undefined }).text).toBe("The Goal stopped: the planner found conflicting requirements.");
  });
});


describe("planned checks and detailed verification results", () => {
  it("shows the planned checks in the plan narration", () => {
    expect(goalStageNarration("workflow.plan", 'Build a CLI.\n```agenc-verification\n["npm test", "node dist/cli.js --help"]\n```'))
      .toBe("Build a CLI.\n### Planned verification\n\n- ` npm test `\n- ` node dist/cli.js --help `");
  });
  it.each([
    "A required verification command failed or timed out after 2 implement attempt(s) (agent verdict PASS).",
    "The verification commands passed, but the verifier judged the result partial or incomplete after 2 implement attempt(s) (agent verdict PARTIAL).",
    "The verification commands passed, but the verifier judged the result incorrect after 2 implement attempt(s) (agent verdict FAIL).",
    "The verification commands passed, but the verifier did not return a verdict after 2 implement attempt(s) (agent verdict missing).",
  ])("uses Core's reason in both final surfaces: %s", finalMessage => {
    const input = { runId: run, status: "failed", stopReason: "verification_failed", finalMessage };
    expect(goalClosingMessage(input)).toBe(`The Goal stopped. ${finalMessage} Your files are unchanged.`);
    expect(goalRunEndNotice(input).text).toBe(`The Goal stopped. ${finalMessage}`);
  });
});

it("offers preserved work and evidence after an honest failure without claiming it passed", () => {
  const text = goalClosingMessage({ runId: run, status: "failed", stopReason: "verification_failed",
    recovery: { worktreePath: "/repo/worktree", branch: "agenc/run", evidencePath: "/data/evidence/run" },
  });
  expect(text).toContain("Your files are unchanged.");
  expect(text).toContain("Work is preserved in ` /repo/worktree ` on branch ` agenc/run `.");
  expect(text).toContain("Review those files before applying any changes.");
  expect(text).toContain("Run evidence is saved in ` /data/evidence/run `.");
  expect(text).not.toContain("Done.");
});


it.each([
  "The Goal stopped because the next action could not fit within the remaining token budget.",
  "The Goal stopped because the next action could not fit within the remaining cost budget.",
  "The Goal stopped because its deadline was reached.",
])("preserves the precise budget stop dimension: %s", finalMessage => {
  expect(goalRunEndNotice({ status: "failed", stopReason: "budget_exhausted", finalMessage: `${finalMessage} Work is preserved in /saved/worktree (branch saved).` }).text).toBe(finalMessage);
  expect(goalClosingMessage({ runId: "goal", status: "failed", stopReason: "budget_exhausted", finalMessage })).toContain(finalMessage);
});
