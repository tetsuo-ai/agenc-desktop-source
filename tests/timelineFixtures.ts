import type { TranscriptItem } from "../src/renderer/src/store.js";

/** Representative Core turns for the timeline tests and the switch-off baseline. */

const user = (id: string, text: string): TranscriptItem => ({ kind: "user", id, text, delivery: "committed" });
const say = (id: string, text: string, turnId = "turn-1"): TranscriptItem => ({ kind: "assistant", id, text, turnId });
const tool = (
  id: string,
  toolName: string,
  input: unknown,
  extra: Partial<Extract<TranscriptItem, { kind: "tool" }>> = {},
): TranscriptItem => ({
  kind: "tool", id, requestId: `call-${id}`, toolName, input, state: "done", settled: true,
  acceptedAnswer: true, turnId: "turn-1", output: "ok", ...extra,
});
const done = (id: string, durationMs: number, turnId = "turn-1"): TranscriptItem => ({
  kind: "turn-result", id, ok: true, text: "", turnId, stopReason: "completed", durationMs,
  usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500, costUsd: 0 },
});

/** A finished turn: interim note, commands, reads, an edit, then the answer. */
export const FINISHED_TURN: readonly TranscriptItem[] = [
  user("u1", "Fix the failing test in src/math.ts"),
  say("a1", "Let me look at the test first."),
  tool("t1", "system.bash", { command: "npm test -- math" }, { output: "1 failed" }),
  tool("t2", "FileRead", { file_path: "/w/src/math.ts" }),
  tool("t3", "FileRead", { file_path: "/w/tests/math.test.ts" }),
  say("a2", "The sign is flipped in add."),
  tool("t4", "FileEdit", { file_path: "/w/src/math.ts", old_string: "a - b", new_string: "a + b" }),
  tool("t5", "system.bash", { command: "npm test -- math" }, { output: "1 passed" }),
  say("a3", "Fixed: `add` subtracted instead of adding. The math test passes now."),
  done("r1", 72_400),
];

/** The same turn while it still runs: the last command is in flight. */
export const RUNNING_TURN: readonly TranscriptItem[] = [
  user("u1", "Fix the failing test in src/math.ts"),
  say("a1", "Let me look at the test first."),
  tool("t1", "system.bash", { command: "npm test -- math" }, { output: "1 failed" }),
  tool("t2", "FileRead", { file_path: "/w/src/math.ts" }),
  tool("t3", "FileRead", { file_path: "/w/tests/math.test.ts" }),
  tool("t4", "system.bash", { command: "npm run lint" }, { state: "running", settled: false, acceptedAnswer: false, output: undefined }),
];

/** A turn that failed: nothing folds, the error stays. */
export const FAILED_TURN: readonly TranscriptItem[] = [
  user("u1", "Deploy it"),
  tool("t1", "system.bash", { command: "make deploy" }, { isError: true, output: "boom" }),
  { kind: "error", id: "e1", text: "The provider stopped answering.", turnId: "turn-1" },
  { kind: "turn-result", id: "r1", ok: false, text: "Turn failed", turnId: "turn-1", stopReason: "errored", durationMs: 4000 },
];

/** A turn with a denied call and a plain answer, then a second short turn. */
export const DENIED_AND_PLAIN: readonly TranscriptItem[] = [
  user("u1", "Delete the build folder"),
  tool("t1", "system.bash", { command: "rm -rf build" }, { approvalDenied: true, approvalDeniedStage: "before_execution", output: undefined }),
  say("a1", "Understood, I left the build folder alone."),
  done("r1", 9_000),
  user("u2", "Thanks"),
  say("a2", "You are welcome.", "turn-2"),
  done("r2", 1_200, "turn-2"),
];

export const BASELINE_CASES: Readonly<Record<string, { items: readonly TranscriptItem[]; streaming: boolean }>> = {
  finished: { items: FINISHED_TURN, streaming: false },
  running: { items: RUNNING_TURN, streaming: true },
  failed: { items: FAILED_TURN, streaming: false },
  denied: { items: DENIED_AND_PLAIN, streaming: false },
};
