import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CoreTurnHistory } from "../src/main/coreTurnHistory.js";
import { keptWorkFor } from "../src/shared/coreTurnWork.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../src/renderer/src/sessionProjection.js";
import { EMPTY_EXTRAS, reduceTranscriptSnapshot, reduceTurnExtras, turnExtraFor } from "../src/renderer/src/turnExtras.js";
import { buildChatTurns, withSnapshotSteps } from "../src/renderer/src/turnModel.js";
import type { PendingPermission, PermissionDecisionPayload, TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";
import { withRestoredAsks } from "../src/renderer/src/components/timeline/askHistory.js";
import { askTitle } from "../src/renderer/src/components/timeline/AskCard.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";

const snapshot = (sessionId = "chat", turnId = "t1"): TranscriptSnapshot => ({
  sessionId, schemaVersion: 2, runId: "run", historyEpoch: "epoch", asOfSequence: 30,
  entries: [{ id: "u", role: "user", text: "Fix it", sequence: 1, turnId },
    { id: "a", role: "assistant", text: "Fixed.", sequence: 29, turnId }],
});
const title = (tool: { toolName: string }) => tool.toolName;
const load = (snap: TranscriptSnapshot, state = createSessionProjection()) =>
  reduceSessionProjection(reduceSessionProjection(state, { type: "hydrate_started", requestId: "open" }),
    { type: "hydrate_succeeded", requestId: "open", snapshot: snap });
function view(snap: TranscriptSnapshot, state = createSessionProjection()) {
  const projection = load(snap, state);
  const extras = reduceTranscriptSnapshot({}, snap)[snap.sessionId] ?? EMPTY_EXTRAS;
  const items = withSnapshotSteps(materializeTranscript(projection), extras);
  return { projection, items, turns: buildChatTurns(items, !!snap.activeTurn, extras, { title }) };
}

describe("finished Core turn history", () => {
  let root: string;
  let directory: string;
  let history: CoreTurnHistory;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "core-work-"));
    directory = join(root, "history");
    history = new CoreTurnHistory(directory);
  });
  afterEach(async () => {
    await history.drain();
    await rm(root, { recursive: true, force: true });
  });
  function event(event: UiTurnEvent, turnId = "t1", operationId = "op") {
    history.observe({ kind: "turn-event", sessionId: "chat", turnId, operationId, event });
  }
  function finish(turnId = "t1", sessionId = "chat", operationId = "op") {
    history.observe({ kind: "turn-result", turnId, sessionId, operationId,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "private assistant text" } });
    return history.drain();
  }
  const edit = { type: "tool_call", toolName: "FileEdit", requestId: "edit", sequence: 3, eventId: "e3",
    input: { file_path: "a.js", old_string: "a - b", new_string: "a + b" } } as const;
  const result = { type: "tool_result", requestId: "edit", sequence: 4, eventId: "e4", durationMs: 128 } as const;

  it("keeps only finished work in a private file, then rebuilds the live rows and cards from schema 2", async () => {
    event({ type: "text_delta", delta: "private assistant text" });
    event({ type: "user_message_committed", text: "private prompt" });
    event({ type: "reasoning", text: "Check the sign." });
    event(edit);
    event(result);
    event({ type: "plan_update", planItemId: "p", finalText: "- [x] Fix the sum", done: true });
    event({ type: "tool_call", toolName: "spawn_agent", requestId: "child", sequence: 7, input: { task_name: "review" } });
    event({ type: "agent_status", requestId: "child", status: "idle", result: "Looks right.", threadId: "child-chat" });
    event({ type: "tool_result", requestId: "child", sequence: 9 });
    event({ type: "media", paths: ["/project/chart.png"], sequence: 10 });
    expect(await readdir(root)).toEqual([]);
    await finish();
    const [file] = await readdir(directory);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(join(directory, file!))).mode & 0o777).toBe(0o600);
    expect(await readFile(join(directory, file!), "utf8")).not.toMatch(/private (?:prompt|assistant text)/);
    history = new CoreTurnHistory(directory);
    const snap = await history.restore(snapshot());
    const { turns, items } = view(snap);
    expect(items.map(row => row.kind)).toEqual(["user", "tool", "tool", "media", "assistant", "turn-result"]);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.end).toEqual({ state: "done" });
    expect(turns[0]!.parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "reasoning", text: "Check the sign." }),
      expect.objectContaining({ type: "step", tool: "FileEdit", durationMs: 128, state: "done" }),
      expect.objectContaining({ type: "plan", steps: [{ text: "Fix the sum", state: "done" }] }),
      expect.objectContaining({ type: "child", state: "done", sessionId: "child-chat", result: "Looks right." }),
      // A restored change keeps the call that made it, so the git panel can still list it under that call.
      expect.objectContaining({ type: "changes", files: [{ path: "a.js", added: 1, removed: 1, op: "update", stepIds: ["kept-t1-edit"] }], diff: expect.stringContaining("+a + b") }),
      expect.objectContaining({ type: "media", paths: ["/project/chart.png"] }),
    ]));
  });

  it("keeps a turn's answered asks with its record, without what the person typed, and puts them back in its fold after a restart", async () => {
    // The "File edit" lines a turn's answered asks leave in its fold lived in the renderer's memory only, so an
    // app restart lost them.
    const live = new Map<string, { request: PendingPermission; decision?: PermissionDecisionPayload }>();
    const asked = (pendingId: string, request: Partial<PendingPermission>): void => {
      const permission: PendingPermission = { pendingId, sessionId: "chat", requestId: `r-${pendingId}`, operationId: "op", turnId: "t1", permissions: [], ...request };
      live.set(pendingId, { request: permission });
      history.observe({ kind: "permission-request", permission });
    };
    const answered = (pendingId: string, decision: PermissionDecisionPayload): void => {
      live.set(pendingId, { ...live.get(pendingId)!, decision });
      history.observe({ kind: "permission-resolved", pendingId, decision });
    };
    event(edit);
    asked("p1", { callId: "edit", toolName: "Edit", permissions: ["file_write"], input: { file_path: "a.js", old_string: "private old", new_string: "private new" } });
    answered("p1", { behavior: "allow", scope: "session" });
    event(result);
    asked("p2", { callId: "patch", toolName: "apply_patch", input: { input: "*** Begin Patch\n*** Update File: b.js\n-private line\n+x\n*** End Patch" } });
    answered("p2", { behavior: "allow", scope: "once" });
    asked("p3", { toolName: "ExitPlanMode", planContent: "private plan", input: { plan: "private plan" } });
    answered("p3", { behavior: "allow", exitPlan: { action: "revise", feedback: "private feedback" } });
    asked("p4", { toolName: "exec_command", input: { command: "rm -rf build" } });
    answered("p4", { behavior: "deny", reason: "private typed reason" });
    // A question's answers are the person's words: never kept.
    asked("p5", { toolName: "AskUserQuestion", input: { questions: [] } });
    answered("p5", { behavior: "allow", askUserQuestionInput: { answers: { "Which one?": "private answer" } } });
    // Ended without an answer: not an answered ask.
    asked("p6", { toolName: "exec_command", input: { command: "ls" } });
    answered("p6", { behavior: "deny", reason: "turn ended" });
    // Known only by the turn's operation when it asked.
    asked("p7", { toolName: "exec_command", turnId: undefined, input: { command: "pwd" } });
    answered("p7", { behavior: "allow", scope: "once" });
    asked("p8", { toolName: "exec_command", input: { command: "never answered" } });
    // A Market job handed to another agent: its line names the agent, not the job's words.
    asked("p9", { toolName: "market_delegate", kind: "market_delegate", input: { agent: "claude-code", task: "private job" },
      delegation: { jobId: "job-1", payerName: "Main agent", agent: "claude-code", text: "private job", capCents: 50, reason: "Above the daily budget." } });
    answered("p9", { behavior: "deny" });
    // A call-only request: Core's grant mark counts wherever it is in the list.
    asked("p10", { toolName: "mcp__docs__search", permissions: [...Array.from({ length: 20 }, (_, i) => `scope_${i}`), "single_call"], input: {} });
    answered("p10", { behavior: "allow", scope: "session" });
    await finish();
    const [file] = await readdir(directory);
    expect(await readFile(join(directory, file!), "utf8")).not.toMatch(/private|never answered/);
    history = new CoreTurnHistory(directory);
    const snap = await history.restore(snapshot());
    const asks = snap.keptTurnWork?.[0]?.asks ?? [];
    expect(asks.map((ask) => ask.request.pendingId)).toEqual(["p1", "p2", "p3", "p4", "p7", "p9", "p10"]);
    const of = (id: string) => asks.find((ask) => ask.request.pendingId === id)!;
    expect(of("p1").request).toEqual({ pendingId: "p1", sessionId: "chat", requestId: "r-p1", callId: "edit", operationId: "op", turnId: "t1",
      toolName: "Edit", permissions: ["file_write"], input: { file_path: "a.js" } });
    expect(of("p2").request.input).toEqual({});
    expect(of("p3").decision).toEqual({ behavior: "allow", exitPlan: { action: "revise" } });
    expect(of("p4").decision).toEqual({ behavior: "deny" });
    expect(of("p7").request.turnId).toBe("t1");
    // Back in the reopened turn's fold, each in the words it had live: one after its own step, the others at the end.
    const restored = withRestoredAsks([], asks);
    const asLive = withRestoredAsks([], asks.map((ask) => ({ request: live.get(ask.request.pendingId)!.request, decision: live.get(ask.request.pendingId)!.decision! })));
    expect(restored.map((ask) => ask.answer)).toEqual(asLive.map((ask) => ask.answer));
    expect(restored.map((ask) => [ask.id, ask.state, ask.answer])).toEqual([
      ["p1", "answered", "Allowed this file for this chat"], ["p2", "answered", "Allowed once"], ["p3", "answered", "Keep planning"],
      ["p4", "answered", "Denied"], ["p7", "answered", "Allowed once"], ["p9", "answered", "Denied"], ["p10", "answered", "Allowed once"]]);
    // The lines' titles read as they did live too.
    expect(restored.map((ask) => askTitle(ask))).toEqual(asLive.map((ask) => askTitle(ask)));
    expect(askTitle(restored.find((ask) => ask.id === "p9")!)).toBe("Market job for Claude Code");
    const { items } = view(snap);
    const extras = reduceTranscriptSnapshot({}, snap).chat ?? EMPTY_EXTRAS;
    const plan = timelinePlan(items, false, { keep: () => false, absorbed: new Set(), extras, title, asks: restored });
    const fold = [...plan.blockAt.values()].find((block) => block.kind === "fold");
    expect(fold?.steps.map((step) => step.kind === "ask" ? `ask ${step.ask.id}` : step.kind === "tool" ? `tool ${step.item.requestId}` : step.kind))
      .toEqual(["tool edit", "ask p1", "ask p2", "ask p3", "ask p4", "ask p7", "ask p9", "ask p10"]);
    // Asks already in memory (the same app session) stay as they are.
    expect(withRestoredAsks(restored, asks)).toBe(restored);
  });

  it("drops a damaged kept ask and keeps the rest of the record, within its limits", async () => {
    event(edit);
    for (let index = 0; index < 70; index += 1) {
      history.observe({ kind: "permission-request", permission: { pendingId: `p${index}`, sessionId: "chat", requestId: `r${index}`,
        operationId: "op", turnId: "t1", toolName: "exec_command", permissions: [], input: { command: `echo ${index}` } } });
      history.observe({ kind: "permission-resolved", pendingId: `p${index}`, decision: { behavior: "allow", scope: "once" } });
    }
    await finish();
    const [file] = await readdir(directory);
    const record = JSON.parse(await readFile(join(directory, file!), "utf8")) as { asks: { request: { pendingId: string } }[] };
    // The newest 64 asks of the turn.
    expect(record.asks.map((ask) => ask.request.pendingId)).toEqual(Array.from({ length: 64 }, (_, index) => `p${index + 6}`));
    record.asks[0] = { request: { pendingId: 7 }, decision: { behavior: "allow", askUserQuestionInput: {} } } as never;
    await writeFile(join(directory, file!), JSON.stringify(record));
    const work = (await new CoreTurnHistory(directory).restore(snapshot())).keptTurnWork?.[0];
    expect(work?.events.length).toBeGreaterThan(0);
    expect(work?.asks?.map((ask) => ask.request.pendingId)).toEqual(Array.from({ length: 63 }, (_, index) => `p${index + 7}`));
  });

  it("places an interim note where its first words appeared even if Core committed it after tool calls", async () => {
    event({ type: "text_delta", messageId: "note", sequence: 2, delta: "Let me read it." });
    event(edit); event(result);
    event({ type: "text_delta", messageId: "note", sequence: 8, delta: " " });
    await finish();
    const core = snapshot();
    const restored = await history.restore({ ...core, entries: [core.entries[0]!,
      { id: "note", turnId: "t1", sequence: 9, role: "assistant", text: "Let me read it." }, core.entries[1]!] });
    const items = view(restored).items;
    expect(items.map(row => row.kind)).toEqual(["user", "assistant", "tool", "assistant", "turn-result"]);
    expect(JSON.stringify(restored.keptTurnWork)).not.toContain("Let me read");
    expect(restored.keptTurnWork![0]!.events.filter(r => r.event.type === "message_start")).toHaveLength(1);
  });

  it("opens one checkpoint file's diff after restart without putting the full patch in the transcript", async () => {
    const files = ["sum.js", "other.js"].map(path => ({ path, op: "modified" as const, added: 1, removed: 1 }));
    const packet = { kind: "turn-event", sessionId: "chat", turnId: "t1",
      event: { type: "turn_changes", changes: { from: "checkpoint", files, hasDiff: true } } } as const;
    const diff = files.map(f => `--- a/${f.path}\n+++ b/${f.path}\n@@ -1 +1 @@\n-before\n+private content of ${f.path}\n`).join("");
    history.observe(packet, diff);
    await finish();
    history = new CoreTurnHistory(directory);
    const restored = await history.restore(snapshot());
    expect(JSON.stringify(restored)).not.toContain("private content");
    expect(view(restored).turns[0]!.parts).toContainEqual(expect.objectContaining({ type: "changes", from: "checkpoint", diffAvailable: true }));
    const first = await history.fileDiff("chat", "t1", "sum.js");
    expect(first).toContain("private content of sum.js");
    expect(first).not.toContain("other.js");
    expect(await history.fileDiff("other", "t1", "sum.js")).toBeNull();
    history.observe(packet, diff.repeat(3000));
    await finish();
    const bounded = view(await history.restore(snapshot())).turns[0]!.parts.find(p => p.type === "changes");
    expect(bounded).toMatchObject({ from: "checkpoint", diffTruncated: true });
    expect(bounded).not.toHaveProperty("diffAvailable");
    expect(await history.fileDiff("chat", "t1", "sum.js")).toBeNull();
  });

  it("lets each schema 3 turn win, including an explicitly empty turn, and never restores a rewound turn", async () => {
    event(edit); event(result);
    event({ type: "plan_update", planItemId: "old", finalText: "- Wrong plan", done: true });
    await finish();
    const stored = (await history.restore(snapshot())).keptTurnWork!;
    const authoritative = { ...snapshot(), timelineTurns: [{ turnId: "t1", toolCalls: [
      { callId: "edit", toolName: "Read", inputDigest: { path: "core.js" } },
    ], plan: { planItemId: "core", title: "From Core", text: "- Read again", state: "done" as const } }],
    turnResults: [{ turnId: "t1", committedSequence: 30, outcome: "completed" as const }] };
    // The record still comes back: Core supplies the calls, it what schema 3 does not carry.
    expect((await history.restore(authoritative)).keptTurnWork).toEqual(stored);
    const { turns } = view({ ...authoritative, keptTurnWork: stored });
    expect(turns[0]!.parts.filter(p => p.type === "step").map(p => p.tool)).toEqual(["Read"]);
    expect(turns[0]!.parts.filter(p => p.type === "plan").map(p => p.title)).toEqual(["From Core"]);
    expect(turns[0]!.parts.some(p => p.type === "changes")).toBe(false);
    expect(view({ ...authoritative, timelineTurns: [{ turnId: "t1", toolCalls: [] }], keptTurnWork: stored })
      .items.filter(row => row.kind === "tool")).toHaveLength(0);
    expect(view({ ...snapshot("chat", "different"), keptTurnWork: stored }).items.map(row => row.kind)).toEqual(["user", "assistant"]);
    expect(await history.restore(snapshot("other"))).not.toHaveProperty("keptTurnWork");
  });

  it("restores an interrupted turn across processes, keeps both sets of calls and ends it only once", async () => {
    event(edit); event(result);
    history.observe({ kind: "turn-error", sessionId: "chat", turnId: "t1", operationId: "op",
      code: "DAEMON_DISCONNECTED", message: "Daemon connection closed" });
    await history.drain();
    history = new CoreTurnHistory(directory);
    const aborted = { turnId: "t1", committedSequence: 6, outcome: "aborted" as const };
    const continued = { turnId: "t1", committedSequence: 30, outcome: "completed" as const };
    const active = await history.restore({ ...snapshot(), activeTurn: { turnId: "t1" }, turnResults: [aborted] });
    expect(view(active).turns.map(t => [t.running, t.end])).toEqual([[true, undefined]]);
    event(edit, "t1", "daemon-turn:t1");
    event({ type: "tool_call", toolName: "Bash", requestId: "test", sequence: 12, input: { command: "npm test" } }, "t1", "daemon-turn:t1");
    event({ type: "tool_result", requestId: "test", sequence: 13, output: "passed" }, "t1", "daemon-turn:t1");
    await finish("t1", "chat", "daemon-turn:t1");
    history = new CoreTurnHistory(directory);
    const done = await history.restore({ ...snapshot(), turnResults: [aborted, continued],
      turnFailures: [{ turnId: "t1", eventId: "abort", committedSequence: 6, reason: "Restart", abortReason: "daemon_shutdown", continued: true }] });
    const { items, turns } = view(done);
    expect(items.filter(row => row.kind === "tool").map(row => row.requestId)).toEqual(["edit", "test"]);
    expect(items.filter(row => row.kind === "turn-result")).toHaveLength(1);
    expect(items.filter(row => row.kind === "error")).toHaveLength(1);
    expect(turns.map(t => t.end)).toEqual([{ state: "done" }]);
  });

  it("matches resumed calls by turn across new journals that reuse event ids and sequences", async () => {
    event({ ...edit, runId: "old" }); event({ ...result, runId: "old" });
    history.observe({ kind: "turn-error", sessionId: "chat", turnId: "t1", code: "DAEMON_DISCONNECTED", message: "Interrupted" });
    await history.drain();
    history = new CoreTurnHistory(directory);
    event({ type: "tool_call", toolName: "Bash", requestId: "run-test", runId: "new", eventId: "e3", sequence: 3 });
    event({ type: "tool_result", requestId: "run-test", runId: "new", eventId: "e4", sequence: 4, output: "ok" });
    await finish();
    const core = { ...snapshot(), runId: "new" };
    const { turns } = view(await history.restore(core));
    expect(turns[0]!.parts.filter(p => p.type === "step").map(p => [p.tool, p.state])).toEqual([["FileEdit", "done"], ["Bash", "done"]]);
    expect(turns[0]!.end?.state).toBe("done");
  });

  it("settles a call begun before the restart with its original input, including when the result races hydration", async () => {
    event(edit);
    history.observe({ kind: "turn-error", sessionId: "chat", turnId: "t1", message: "Disconnected" });
    await history.drain();
    const active = await history.restore({ ...snapshot(), activeTurn: { turnId: "t1" } });
    const resume = (projection: ReturnType<typeof load>, value: UiTurnEvent) =>
      reduceSessionProjection(projection, { type: "live_event", envelope: { event: value, turnId: "t1" }, receivedAt: 100 });
    const answer = { ...result, sequence: 32, output: "fixed" };
    const afterHydrate = resume(resume(load(active), { ...edit, sequence: 31 }), answer);
    const beforeHydrate = load(active, resume(createSessionProjection(), answer));
    for (const state of [afterHydrate, beforeHydrate]) {
      expect(materializeTranscript(state).filter(row => row.kind === "tool")).toMatchObject([
        { requestId: "edit", toolName: "FileEdit", input: edit.input, output: "fixed", settled: true },
      ]);
    }
    const native = { ...snapshot(), timelineTurns: [{ turnId: "t1", toolCalls: [{ callId: "core", toolName: "Read" }] }] };
    expect(view(native, afterHydrate).items.filter(row => row.kind === "tool").map(row => row.requestId)).toEqual(["core"]);
    expect(view(snapshot("chat", "replacement"), afterHydrate).items.filter(row => row.kind === "tool")).toEqual([]);
    expect((await history.restore({ ...snapshot(), entries: [], activeTurn: { turnId: "t1" } })).keptTurnWork).toHaveLength(1);
  });

  it("keeps the old plan and reasoning while a resumed turn runs and after its completed record is refreshed", async () => {
    const oldPlan = { type: "plan_update", planItemId: "old", finalText: "Read first", done: true } as const;
    event(oldPlan); event({ type: "reasoning", text: "Before the restart" }); event(edit);
    history.observe({ kind: "turn-error", sessionId: "chat", turnId: "t1", message: "Disconnected" });
    await history.drain();
    history = new CoreTurnHistory(directory);
    const active = await history.restore({ ...snapshot(), activeTurn: { turnId: "t1" } });
    let extras = reduceTranscriptSnapshot({}, active);
    const at = active.keptTurnWork![0]!.endedAt;
    const newPlan = { type: "plan_update", planItemId: "new", finalText: "Check the edit", done: true } as const;
    for (const value of [newPlan, { type: "reasoning", text: "After the restart" } as const]) {
      event(value);
      extras = reduceTurnExtras(extras, { kind: "turn-event", sessionId: "chat", turnId: "t1", operationId: "resume", event: value }, at);
    }
    const verify = () => {
      const turn = turnExtraFor(extras.chat!, ["t1"]);
      expect(turn?.plans.map(p => p.id)).toEqual(["old", "new"]);
      expect(turn?.reasoning.map(r => [r.text, r.afterTools])).toEqual([["Before the restart", 0], ["After the restart", 1]]);
      expect(turn?.toolCalls).toBe(1);
    };
    verify();
    await finish("t1", "chat", "resume");
    const done = await history.restore(snapshot());
    extras = reduceTurnExtras(extras, { kind: "turn-result", sessionId: "chat", turnId: "t1", operationId: "resume",
      result: { exitCode: 0, stopReason: "completed" } }, done.keptTurnWork![0]!.endedAt);
    extras = reduceTranscriptSnapshot(extras, done);
    verify();
  });

  it("fills only the omitted turn of a truncated schema 3 timeline", async () => {
    event(edit); event(result); await finish();
    event({ type: "tool_call", toolName: "Bash", requestId: "other" }, "t2"); await finish("t2");
    const core = snapshot();
    const enriched = await history.restore({ ...core, timelineTurnsTruncated: true,
      entries: [...core.entries, { id: "u2", role: "user", text: "Next", turnId: "t2", sequence: 31 },
        { id: "a2", role: "assistant", text: "Done", turnId: "t2", sequence: 33 }],
      asOfSequence: 34, turnResults: [{ turnId: "t2", outcome: "completed", committedSequence: 34 }],
      timelineTurns: [{ turnId: "t2", toolCalls: [{ callId: "native", toolName: "Read", inputDigest: { path: "new.txt" } }] }] });
    expect(keptWorkFor(enriched).map(t => t.turnId)).toEqual(["t1"]);
    expect(view(enriched).turns.map(t => t.parts.filter(p => p.type === "step").map(p => p.tool))).toEqual([["FileEdit"], ["Read"]]);
  });

  describe("a watched turn whose calls Core's schema 3 row supplies", () => {
    const run = { type: "tool_call", toolName: "Bash", requestId: "run", sequence: 3, eventId: "e3", input: { command: "npm test" } } as const;
    const ran = { type: "tool_result", requestId: "run", sequence: 4, eventId: "e4", output: "PASS 3 tests", exitCode: 0, durationMs: 900 } as const;
    const fix = { ...edit, sequence: 6, eventId: "e6" } as const;
    const fixed = { ...result, sequence: 7, eventId: "e7" } as const;
    const changed = { type: "turn_changes", changes: { from: "checkpoint" as const, hasDiff: true,
      files: [{ path: "a.js", op: "modified" as const, added: 1, removed: 1 }] } } as const;
    const patch = "--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-a - b\n+a + b\n";
    async function watch() {
      event({ type: "reasoning", text: "Run the tests first." });
      event(run);
      event({ type: "tool_output", requestId: "run", chunk: "PASS 3 tests\n" });
      event(ran);
      event({ type: "reasoning", text: "Now fix the sign." });
      event(fix); event(fixed);
      event({ type: "plan_update", planItemId: "seen", finalText: "- Fix the sum", done: true });
      history.observe({ kind: "turn-event", sessionId: "chat", turnId: "t1", operationId: "op", event: changed }, patch);
      event({ type: "turn_usage", usage: { input: 1200, output: 80, costUsd: 0.01 } });
      await finish();
    }
    const core = (row: Partial<import("../src/shared/types.js").TranscriptTimelineTurn> = {}): TranscriptSnapshot => ({
      ...snapshot(), turnResults: [{ turnId: "t1", committedSequence: 30, outcome: "completed" }],
      timelineTurns: [{ turnId: "t1", toolCalls: [
        { callId: "run", toolName: "Bash", inputDigest: { command: "npm test" }, durationMs: 950 },
        { callId: "edit", toolName: "FileEdit", inputDigest: { file_path: "a.js" } },
      ], plan: { planItemId: "core", title: "From Core", text: "- Fix the sum", state: "done" }, ...row }],
    });

    it("keeps its thinking where it was, what each call printed and returned, its changes and Core's count, each step once", async () => {
      await watch();
      history = new CoreTurnHistory(directory);
      const { items, turns } = view(await history.restore(core()));
      // Core's two calls, once each: the kept record adds no row of its own.
      expect(items.filter(row => row.kind === "tool").map(row => row.requestId)).toEqual(["run", "edit"]);
      const parts = turns[0]!.parts;
      expect(parts.filter(p => p.type === "reasoning" || p.type === "step").map(p => p.type === "step" ? p.tool : p.text))
        .toEqual(["Run the tests first.", "Bash", "Now fix the sign.", "FileEdit"]);
      const [command, fix] = parts.filter(p => p.type === "step");
      expect(command).toMatchObject({ output: "PASS 3 tests", exitCode: 0, state: "done" });
      // The edit's whole input, as this app saw it: the step opens to its diff again.
      expect(fix!.type === "step" && fix.item.input).toEqual(edit.input);
      expect(parts.filter(p => p.type === "changes")).toEqual([expect.objectContaining({ from: "checkpoint", diffAvailable: true, turnId: "t1",
        files: [{ path: "a.js", op: "update", added: 1, removed: 1 }] })]);
      expect(await history.fileDiff("chat", "t1", "a.js")).toContain("+a + b");
      expect(turns[0]!.usage).toEqual({ input: 1200, output: 80, costUsd: 0.01, costMark: "reported", mark: "reported" });
      // Core's row still owns the plan.
      expect(parts.filter(p => p.type === "plan").map(p => p.title)).toEqual(["From Core"]);
    });

    it("prefers the changes this app saw (it holds their diff) and Core's recorded count", async () => {
      await watch();
      const reopened = view(await history.restore(core({
        usage: { input: 1300, output: 90, cached: 512, costUsd: 0.02 },
        changes: { from: "checkpoint", files: [{ path: "a.js", op: "modified", added: 1, removed: 1 }] },
      })));
      expect(reopened.turns[0]!.parts.find(p => p.type === "changes")).toMatchObject({ diffAvailable: true });
      expect(reopened.turns[0]!.usage).toEqual({ input: 1300, output: 90, cached: 512, costUsd: 0.02, costMark: "reported", mark: "reported" });
    });

    it("places the thinking by call id when Core lists a call the record missed", async () => {
      event(run); event(ran);
      event({ type: "reasoning", text: "After the tests." });
      await finish();
      const restored = await history.restore({ ...core(), timelineTurns: [{ turnId: "t1", toolCalls: [
        { callId: "search", toolName: "system.searchTools", inputDigest: { query: "test" } },
        { callId: "run", toolName: "Bash", inputDigest: { command: "npm test" } },
      ] }] });
      const parts = view(restored).turns[0]!.parts;
      expect(parts.filter(p => p.type === "reasoning" || p.type === "step").map(p => p.type === "step" ? p.tool : p.text))
        .toEqual(["system.searchTools", "Bash", "After the tests."]);
      // A call of another tool under the same id stays Core's.
      const other = view({ ...restored, timelineTurns: [{ turnId: "t1", toolCalls: [{ callId: "run", toolName: "Read", inputDigest: { path: "x" } }] }] });
      expect(other.items.find(row => row.kind === "tool")).toMatchObject({ toolName: "Read", input: { path: "x" } });
      expect(other.items.find(row => row.kind === "tool")).not.toHaveProperty("output");
    });

    // Core commits a note when its model call ends, after the calls that call requested, and schema 3's calls carry
    // no position: only the kept record knows the note's first words came before them.
    const note = (id: string, sequence: number, text: string) => ({ id, role: "assistant" as const, text, sequence, turnId: "t1" });
    const rowsOf = (items: ReturnType<typeof view>["items"]) => items.map(row =>
      row.kind === "tool" ? `tool ${row.requestId}` : row.kind === "assistant" ? `note ${row.messageId}` : row.kind);
    const stepsAndNotes = (turn: ReturnType<typeof view>["turns"][number]) => turn.parts.flatMap(part =>
      part.type === "step" ? [part.tool] : part.type === "message" && part.role === "agent" ? [part.text] : []);

    it("draws a note before the calls that followed it, as it was seen live; a chat never seen keeps Core's order", async () => {
      event({ type: "text_delta", messageId: "plan", sequence: 2, delta: "I'll run the tests, then fix the sign." });
      event(run); event(ran); event(fix); event(fixed);
      event({ type: "text_delta", messageId: "a", sequence: 20, delta: "Fixed." });
      await finish();
      const reopened = { ...core(), entries: [snapshot().entries[0]!, note("plan", 8, "I'll run the tests, then fix the sign."), snapshot().entries[1]!] };
      const watched = view(await history.restore(reopened));
      expect(rowsOf(watched.items)).toEqual(["user", "note plan", "tool run", "tool edit", "note a", "turn-result"]);
      expect(stepsAndNotes(watched.turns[0]!)).toEqual(["I'll run the tests, then fix the sign.", "Bash", "FileEdit", "Fixed."]);
      // Never seen here: nothing says where the note was, so it stays where Core's data puts it.
      const unseen = view(reopened);
      expect(rowsOf(unseen.items)).toEqual(["user", "tool run", "tool edit", "note plan", "note a", "turn-result"]);
    });

    it("puts each note of a turn of several steps before its own calls", async () => {
      event({ type: "text_delta", messageId: "first", sequence: 2, delta: "First the tests." });
      event(run); event(ran);
      event({ type: "text_delta", messageId: "second", sequence: 5, delta: "Now the sign." });
      event(fix); event(fixed);
      event({ type: "text_delta", messageId: "a", sequence: 20, delta: "Fixed." });
      await finish();
      const reopened = { ...core(), entries: [snapshot().entries[0]!, note("first", 5, "First the tests."),
        note("second", 9, "Now the sign."), snapshot().entries[1]!] };
      const { items, turns } = view(await history.restore(reopened));
      expect(rowsOf(items)).toEqual(["user", "note first", "tool run", "note second", "tool edit", "note a", "turn-result"]);
      expect(stepsAndNotes(turns[0]!)).toEqual(["First the tests.", "Bash", "Now the sign.", "FileEdit", "Fixed."]);
    });

    it("keeps every step above the answer when the record missed the turn's last calls", async () => {
      // Core's row lists the edit, which this app's record never saw (it came while the app was not listening).
      event({ type: "text_delta", messageId: "plan", sequence: 2, delta: "I'll run the tests, then fix the sign." });
      event(run); event(ran);
      event({ type: "text_delta", messageId: "a", sequence: 20, delta: "Fixed." });
      await finish();
      const reopened = { ...core(), entries: [snapshot().entries[0]!, note("plan", 8, "I'll run the tests, then fix the sign."), snapshot().entries[1]!] };
      const { items } = view(await history.restore(reopened));
      expect(rowsOf(items)).toEqual(["user", "note plan", "tool run", "tool edit", "note a", "turn-result"]);
    });

    it("keeps a note after the calls the record missed before it", async () => {
      // The record starts in the middle of the turn: the test run before the note is not in it.
      event({ type: "text_delta", messageId: "second", sequence: 5, delta: "Now the sign." });
      event(fix); event(fixed);
      event({ type: "text_delta", messageId: "a", sequence: 20, delta: "Fixed." });
      await finish();
      const reopened = { ...core(), entries: [snapshot().entries[0]!, note("second", 9, "Now the sign."), snapshot().entries[1]!] };
      const { items } = view(await history.restore(reopened));
      expect(rowsOf(items)).toEqual(["user", "tool run", "note second", "tool edit", "note a", "turn-result"]);
    });

    it("keeps Core's advice on a failed turn", async () => {
      event({ type: "turn_advice", retryable: false, sessionUsable: false, code: "session_closed" });
      event({ type: "stream_failed", reason: "The session is closed.", code: "session_closed" });
      history.observe({ kind: "turn-result", turnId: "t1", sessionId: "chat", operationId: "op",
        result: { stopReason: "errored", exitCode: 1, finalMessage: "The session is closed." } });
      await history.drain();
      const failed = await history.restore({ ...snapshot(), entries: [snapshot().entries[0]!],
        turnResults: [{ turnId: "t1", committedSequence: 30, outcome: "errored" }],
        turnFailures: [{ turnId: "t1", eventId: "f", committedSequence: 29, reason: "The session is closed.", code: "session_closed" }],
        timelineTurns: [{ turnId: "t1", toolCalls: [] }] });
      expect(view(failed).turns[0]!.end).toMatchObject({ state: "failed", message: "The session is closed.", code: "session_closed",
        retry: "never", chatUsable: false });
    });
  });

  it("does not duplicate still-live calls, durable denials, pictures or display attachments on repeated hydration", async () => {
    event(edit); event(result);
    event({ type: "tool_call", toolName: "Bash", requestId: "denied", sequence: 5 });
    event({ type: "tool_result", requestId: "denied", isError: true, approvalDenied: true, sequence: 6 });
    event({ type: "media", paths: ["/p.png"], sequence: 7 });
    await finish();
    const snap = await history.restore({ ...snapshot(), generatedMedia: [{ turnId: "t1", paths: ["/p.png"] }],
      approvalDenials: [{ turnId: "t1", eventId: "deny", committedSequence: 8, toolName: "Bash", stage: "before_execution" }],
      displayCalls: [{ eventId: "e4", committedSequence: 4, callId: "edit", toolName: "FileEdit", displayAttachments: [
        { id: "d", kind: "file", title: "file", mimeType: "text/plain", size: 1, digest: "1" },
      ] }] });
    const twice = view(snap, load(snap));
    expect(twice.items.filter(row => row.kind === "tool")).toHaveLength(2);
    expect(twice.items.filter(row => row.kind === "media")).toHaveLength(1);
    expect(twice.items.find(row => row.kind === "tool" && row.requestId === "edit")).toMatchObject({ input: edit.input, displayAttachments: [{ id: "d" }] });
    let live = createSessionProjection();
    for (const e of [edit, result]) live = reduceSessionProjection(live, { type: "live_event", envelope: { event: e, turnId: "t1" }, receivedAt: 1 });
    const onlyWork = await history.restore(snapshot());
    expect(view(onlyWork, live).items.filter(row => row.kind === "tool" && row.requestId === "edit")).toHaveLength(1);
    const onlyStart = reduceSessionProjection(createSessionProjection(), { type: "live_event", envelope: { event: edit, turnId: "t1" }, receivedAt: 1 });
    expect(view(onlyWork, onlyStart).items.filter(row => row.kind === "tool" && row.requestId === "edit")).toMatchObject([
      { input: edit.input, state: "done", settled: true },
    ]);
  });

  it("removes the session, including queued writes and late terminal notifications", async () => {
    event(edit);
    const saving = finish();
    const deleting = history.remove("chat");
    event(result);
    await Promise.all([saving, deleting, finish()]);
    expect(await history.restore(snapshot())).not.toHaveProperty("keptTurnWork");
    expect(await readdir(directory)).toEqual([]);
  });

  it("evicts old turns by age, session and total bounds while preserving newer work", async () => {
    history = new CoreTurnHistory(directory, { turnsPerSession: 2, sessionBytes: 8000, totalTurns: 3, totalBytes: 16000, ageMs: 60_000 });
    for (const id of ["one", "two", "three"]) await finish(id);
    expect(await history.restore(snapshot("chat", "one"))).not.toHaveProperty("keptTurnWork");
    await finish("four", "other");
    await finish("five", "other");
    expect(await readdir(directory)).toHaveLength(3);
    expect(await history.restore(snapshot("chat", "two"))).not.toHaveProperty("keptTurnWork");
    const stale = new Date(Date.now() - 120_000);
    for (const file of await readdir(directory)) await utimes(join(directory, file), stale, stale);
    expect(await history.restore(snapshot("other", "five"))).not.toHaveProperty("keptTurnWork");
    history = new CoreTurnHistory(directory, { turnsPerSession: 2, sessionBytes: 8000, totalTurns: 3, totalBytes: 16000, ageMs: 60_000 });
    await history.drain();
    expect(await readdir(directory)).toEqual([]);
    await finish("six");
    expect(await readdir(directory)).toHaveLength(1);
  });

  it("bounds each session and all sessions by bytes and ignores a damaged file", async () => {
    history = new CoreTurnHistory(directory, { turnsPerSession: 100, totalTurns: 100, sessionBytes: 2200, totalBytes: 3700, ageMs: 60_000 });
    for (const [sessionId, turnId] of [["chat", "a"], ["chat", "b"], ["other", "c"], ["last", "d"]]) {
      history.observe({ kind: "turn-event", sessionId, turnId,
        event: { type: "tool_result", requestId: "read", output: "o".repeat(1300) } });
      await finish(turnId, sessionId);
    }
    const files = await readdir(directory);
    expect(files).toHaveLength(2);
    expect(await history.restore(snapshot("chat", "b"))).not.toHaveProperty("keptTurnWork");
    for (const file of files) await writeFile(join(directory, file), '{"partial"');
    expect(await history.restore(snapshot("last", "d"))).not.toHaveProperty("keptTurnWork");
  });
});
