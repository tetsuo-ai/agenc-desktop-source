/**
 * Outside agents in the shared turn model: the adapters and the chat host on
 * streams recorded on this PC (codex-cli 0.162.1 app-server on gpt-6-luna
 * low, Claude Code 2.1.321 stream-json on haiku 5.5 medium; both confined,
 * stub wallet, account lines removed, paths replaced), and the builder on
 * every mix of deltas and whole messages.
 */
import { WALL_STOPPED_APP, WALL_STOPPED_SERVICE, WALL_STOPPED_WINDOW } from "../../../shared/wallNotice.js";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IpcEvent } from "../../../shared/types.js";
import type { WireChatTurn, WirePart } from "../../../shared/chatTurn.js";
import { CodexEngine, codexFileChanges, markdownSteps } from "./codexEngine.js";
import { ClaudeEngine, claudeEditChanges, claudePictureRead, claudeTodos } from "./claudeEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { readFixture } from "./fakeProcess.js";
import { claudeReplay, codexReplay, hostRun } from "./replay.js";
import { OutsideTurnBuilder, STEP_OUTPUT_CAP, boundedInput, turnUsage, type TurnSnapshot } from "./turnBuilder.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

const ofType = <T extends WirePart["type"]>(turn: WireChatTurn, type: T) =>
  turn.parts.filter((part): part is Extract<WirePart, { type: T }> => part.type === type);

describe("Codex, recorded, through the host with the timeline on", () => {
  const lines = fixture("codex-timeline.jsonl");

  it("builds one turn: messages, steps by kind, the changes with their diff, the picture, the goal, usage and the end", async () => {
    const { events, turns } = await hostRun("codex", codexReplay(lines), "steps");
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.source).toBe("outside");
    expect(turn.agent.kind).toBe("codex");
    expect(turn.end).toEqual({ state: "done" });
    expect(turn.usage.mark).toBe("reported");
    expect(turn.usage.costUsd).toBeUndefined();

    const steps = ofType(turn, "step");
    expect(steps.map(step => step.kind)).toEqual(["edit", "edit", "command", "command", "read"]);
    expect(steps.every(step => step.state === "done")).toBe(true);
    const cat = steps.find(step => step.target === "cat notes.txt")!;
    expect(cat.output).toContain("beta");
    expect(cat.exitCode).toBe(0);
    expect(cat.durationMs).toBeGreaterThanOrEqual(0);

    const [changes] = ofType(turn, "changes");
    expect(changes!.files).toEqual([{ path: "notes.txt", added: 2, removed: 1, op: "add",
      stepIds: steps.filter(step => step.kind === "edit").map(step => step.id) }]);
    expect(changes!.diff).toContain("*** Add File: notes.txt");
    expect(changes!.diff).toContain("-alpha");
    expect(changes!.diff).toContain("+beta");

    const media = ofType(turn, "media");
    expect(media).toEqual([expect.objectContaining({ origin: "opened", paths: ["/work/project/logo.png"] })]);
    const [goal] = ofType(turn, "plan");
    expect(goal).toMatchObject({ origin: "plan", title: "Goal", steps: [expect.objectContaining({ state: "done" })] });

    // No duplicate text: one part per message, each text once, all final.
    const messages = ofType(turn, "message").filter(part => part.role === "agent");
    expect(messages.length).toBeGreaterThan(0);
    expect(new Set(messages.map(part => part.id)).size).toBe(messages.length);
    expect(messages.every(part => part.final)).toBe(true);
    const finalText = messages.at(-1)!.text;
    expect(turn.parts.filter(part => part.type === "message" && part.text === finalText)).toHaveLength(1);

    // Content never went out as Core-like turn events.
    expect(events.some(event => event.kind === "turn-event" && event.event.type !== "context_usage")).toBe(false);
    expect(events.filter(event => event.kind === "turn-result")).toHaveLength(1);
  });

  it("sends growing text as snapshots of one part, never a second message", async () => {
    const { events } = await hostRun("codex", codexReplay(lines), "steps");
    const texts = new Map<string, string[]>();
    for (const event of events) {
      if (event.kind !== "outside-turn") continue;
      for (const part of event.parts) {
        if (part.type === "message" && part.role === "agent") texts.set(part.id, [...(texts.get(part.id) ?? []), part.text]);
      }
    }
    for (const versions of texts.values()) {
      // Each snapshot of a message extends the one before it.
      versions.reduce((previous, next) => { expect(next.startsWith(previous)).toBe(true); return next; }, "");
    }
    // Fewer snapshots than deltas: the text was buffered.
    const deltas = lines.filter(line => line.method === "item/agentMessage/delta").length;
    expect(events.filter(event => event.kind === "outside-turn").length).toBeLessThan(deltas);
  });
});

describe("Claude Code, recorded, through the host with the timeline on", () => {
  const lines = fixture("claude-timeline.jsonl");

  it("builds one turn: write and edit as changes, the command, the picture read, hidden thinking, its own cost estimate", async () => {
    const { events, turns } = await hostRun("claude-code", claudeReplay(lines), "steps");
    expect(turns).toHaveLength(1);
    const turn = turns[0]!;
    expect(turn.end).toEqual({ state: "done" });
    const steps = ofType(turn, "step");
    expect(steps.map(step => `${step.tool}:${step.kind}`)).toEqual(["ToolSearch:search", "Write:write", "Edit:edit", "Bash:command", "Read:read"]);
    expect(steps.find(step => step.tool === "Bash")!.output).toContain("beta");
    const [changes] = ofType(turn, "changes");
    // Claude Code's result says the Write made notes.txt (type create): a new file, its lines added.
    expect(changes!.files).toEqual([{ path: "notes.txt", added: 2, removed: 1, op: "add",
      stepIds: steps.filter(step => step.tool === "Write" || step.tool === "Edit").map(step => step.id) }]);
    expect(changes!.diff).toContain("*** Add File: notes.txt");
    expect(changes!.diff).toContain("*** Update File: notes.txt");
    expect(ofType(turn, "media")).toEqual([expect.objectContaining({ origin: "opened", paths: ["/work/project/logo.png"] })]);
    const reasoning = ofType(turn, "reasoning");
    expect(reasoning.length).toBeGreaterThan(0);
    expect(reasoning.every(part => part.redacted === true && part.text === undefined)).toBe(true);
    // Claude Code's tokens are reported; its dollar figure is its own list-price estimate.
    expect(turn.usage).toMatchObject({ mark: "reported", costMark: "estimated" });
    expect(turn.usage.costUsd).toBeGreaterThan(0);
    const messages = ofType(turn, "message").filter(part => part.role === "agent");
    expect(new Set(messages.map(part => part.text)).size).toBe(messages.length);
  });
});

describe("the turn builder", () => {
  function build(flushMs = 1_000_000) {
    const snapshots: TurnSnapshot[] = [];
    const timers: Array<() => void> = [];
    let clock = 1000;
    const builder = new OutsideTurnBuilder({
      id: "t1", agent: { kind: "test" }, user: { id: "u1", text: "hello, see /tmp/a.png" }, now: () => clock, flushMs,
      onSnapshot: snapshot => snapshots.push(snapshot),
      schedule: run => { timers.push(run); return { cancel: () => { const at = timers.indexOf(run); if (at >= 0) timers.splice(at, 1); } }; },
    });
    return { builder, snapshots, tick: () => { for (const run of timers.splice(0)) run(); }, advance: (ms: number) => { clock += ms; } };
  }
  const agentTexts = (turn: WireChatTurn) => turn.parts.flatMap(part => part.type === "message" && part.role === "agent" ? [part.text] : []);

  it("62 saves active work time across overlapping questions for reopened turns", () => {
    const { builder, advance } = build();
    advance(1000);
    builder.ask("q1", "AskUserQuestion");
    advance(12000);
    builder.ask("q2", "ExitPlanMode");
    advance(8000);
    builder.askClosed("q1", "allow");
    advance(10000);
    builder.askClosed("q2", "allow");
    advance(5000);
    const { turn } = builder.finish({ state: "done" });
    expect(turn.durationMs).toBe(6000);
    expect(turn.endedAt! - turn.startedAt).toBe(36000);
  });

  it("deltas then the whole message: one part, the whole text", () => {
    const { builder } = build();
    builder.apply({ type: "text_delta", messageId: "m", delta: "Hel" });
    builder.apply({ type: "text_delta", messageId: "m", delta: "lo" });
    builder.apply({ type: "message", messageId: "m", text: "Hello." });
    expect(agentTexts(builder.finish({ state: "done" }).turn)).toEqual(["Hello."]);
  });

  it("a whole message only, then late deltas for it: one part, unchanged", () => {
    const { builder } = build();
    builder.apply({ type: "message", messageId: "m", text: "Done." });
    builder.apply({ type: "text_delta", messageId: "m", delta: "Done." });
    builder.apply({ type: "message", messageId: "m", text: "Done." });
    expect(agentTexts(builder.finish({ state: "done" }).turn)).toEqual(["Done."]);
  });

  it("the whole message under another id than its deltas takes over the draft", () => {
    const { builder } = build();
    builder.apply({ type: "text_delta", messageId: "a#0", delta: "The answer" });
    builder.apply({ type: "message", messageId: "a#text", text: "The answer is 4." });
    expect(agentTexts(builder.finish({ state: "done" }).turn)).toEqual(["The answer is 4."]);
  });

  it("a different message after a step is its own part; an interrupted draft is kept as it stood", () => {
    const { builder } = build();
    builder.apply({ type: "message", messageId: "m1", text: "First I look." });
    builder.apply({ type: "tool_started", callId: "c1", toolName: "exec_command", input: { command: "ls" } });
    builder.apply({ type: "text_delta", messageId: "m2", delta: "Now I wri" });
    const turn = builder.finish({ state: "stopped", by: "user" }).turn;
    expect(agentTexts(turn)).toEqual(["First I look.", "Now I wri"]);
    expect(turn.parts.every(part => part.type !== "message" || part.final)).toBe(true);
    // A step still running when the turn stopped is not left running.
    expect(turn.parts.find(part => part.type === "step")).toMatchObject({ state: "failed" });
  });

  it("buffers: many deltas, one snapshot per flush, every part sent on the first and the last", () => {
    const { builder, snapshots, tick } = build(60);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.changed).toEqual(["u1", "media-attached-t1"]);
    for (let i = 0; i < 40; i += 1) builder.apply({ type: "text_delta", messageId: "m", delta: "x" });
    expect(snapshots).toHaveLength(1);
    tick();
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]!.changed).toEqual(["t1:m"]);
    expect(snapshots[1]!.turn.parts.find(part => part.id === "t1:m")).toMatchObject({ text: "x".repeat(40), final: false });
    const last = builder.finish({ state: "done" });
    expect(last.final).toBe(true);
    expect(last.changed).toEqual(last.turn.parts.map(part => part.id));
    // Nothing after the end.
    builder.apply({ type: "text_delta", messageId: "m", delta: "late" });
    tick();
    expect(snapshots).toHaveLength(3);
  });

  it("steps: kind from the role, the agent's own title, live output capped at its end, times, exit codes, denials", () => {
    const { builder, advance } = build();
    builder.apply({ type: "tool_started", callId: "c1", toolName: "exec_command", input: { command: "yes" } });
    builder.apply({ type: "tool_output", callId: "c1", delta: "a".repeat(STEP_OUTPUT_CAP) });
    builder.apply({ type: "tool_output", callId: "c1", delta: "TAIL" });
    advance(1500);
    builder.apply({ type: "tool_finished", callId: "c1", isError: true, exitCode: 143 });
    builder.apply({ type: "tool_started", callId: "c2", toolName: "fetch", kind: "read", title: "Read src/a.ts", input: { path: "src/a.ts" } });
    builder.apply({ type: "tool_finished", callId: "c2", durationMs: 12 });
    builder.apply({ type: "tool_started", callId: "c3", toolName: "Write", input: { file_path: "x", content: "y".repeat(10_000) } });
    builder.apply({ type: "tool_finished", callId: "c3", isError: true, denied: true });
    const steps = builder.finish({ state: "done" }).turn.parts.filter(part => part.type === "step");
    expect(steps[0]).toMatchObject({ kind: "command", target: "yes", state: "failed", exitCode: 143, outputDropped: true, durationMs: 1500 });
    expect((steps[0] as { output: string }).output.endsWith("TAIL")).toBe(true);
    expect((steps[0] as { output: string }).output.length).toBe(STEP_OUTPUT_CAP);
    expect(steps[1]).toMatchObject({ kind: "read", title: "Read src/a.ts", target: "src/a.ts", durationMs: 12, state: "done" });
    expect(steps[2]).toMatchObject({ kind: "write", state: "denied" });
    expect(((steps[2] as { input: { content: string } }).input.content).length).toBeLessThan(4_100);
  });

  it("says in plain words, once a turn, that Desktop's wall stopped a window or an app a command tried to open", () => {
    const { builder } = build();
    const run = (callId: string, command: string, output: string, isError = true) => {
      builder.apply({ type: "tool_started", callId, toolName: "Bash", input: { command } });
      builder.apply({ type: "tool_finished", callId, ...(isError ? { isError } : {}), output });
    };
    // The kit's passphrase prompt as the kit reports it inside the wall, then osascript's own dialog, then open.
    run("k1", "agenc-marketplace tasks accept --wallet vault.json --yes", "Error: Encrypted wallet vault unlock cancelled or macOS secure prompt failed");
    run("k2", "osascript -e 'display dialog \"x\" default answer \"\"'", "0:46: execution error: No user interaction allowed. (-1713)");
    run("k3", "open http://localhost:3000", "_LSOpenURLsWithCompletionHandler() failed with error -54 for the URL http://localhost:3000.");
    run("k4", "echo fine", "fine", false);
    const parts = builder.finish({ state: "done" }).turn.parts;
    expect(parts.filter(part => part.type === "notice")).toEqual([
      { type: "notice", id: "notice-t1-wall-window", tone: "error", text: WALL_STOPPED_WINDOW },
      { type: "notice", id: "notice-t1-wall-app", tone: "error", text: WALL_STOPPED_APP },
    ]);
    // Each sits after the first step it explains.
    const at = (id: string) => parts.findIndex(part => part.id === id);
    expect(at("notice-t1-wall-window")).toBe(at("t1:step:k1") + 1);
    expect(at("notice-t1-wall-app")).toBe(at("t1:step:k3") + 1);
  });

  it("says it in plain words on Linux too: a window, a password prompt, another app or a service outside the wall", () => {
    const { builder } = build();
    const run = (callId: string, command: string, output: string) => {
      builder.apply({ type: "tool_started", callId, toolName: "Bash", input: { command } });
      builder.apply({ type: "tool_finished", callId, isError: true, output });
    };
    // What each printed in the Linux wall (Ubuntu 26.04, 2026-11-20).
    run("l1", "zenity --password", "\n(zenity:5): Gtk-WARNING **: 10:27:10.335: Failed to open display\n");
    run("l2", "sudo apt install x", 'sudo: The "no new privileges" flag is set, which prevents sudo from running as root.');
    run("l3", "xdg-open http://localhost:3000", "[68:68:1120/102710.717043:FATAL:sandbox/linux/suid/client/setuid_sandbox_host.cc:166] " +
      "The SUID sandbox helper binary was found, but is not configured correctly. Rather than run without sandboxing I'm aborting now.");
    run("l4", "systemd-run --user sleep 60", "Failed to connect to user scope bus via local transport: No such file or directory");
    run("l5", "docker ps", "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?");
    run("l6", "busctl --system list", "Failed to connect to system scope bus via local transport: No such file or directory");
    run("l7", "python3 plot.py", "_tkinter.TclError: no display name and no $DISPLAY environment variable");
    run("l8", "npm test", "1 failing: expected 2 to equal 3");
    const parts = builder.finish({ state: "done" }).turn.parts;
    expect(parts.filter(part => part.type === "notice")).toEqual([
      { type: "notice", id: "notice-t1-wall-window", tone: "error", text: WALL_STOPPED_WINDOW },
      { type: "notice", id: "notice-t1-wall-app", tone: "error", text: WALL_STOPPED_APP },
      { type: "notice", id: "notice-t1-wall-service", tone: "error", text: WALL_STOPPED_SERVICE },
    ]);
    const at = (id: string) => parts.findIndex(part => part.id === id);
    expect(at("notice-t1-wall-window")).toBe(at("t1:step:l1") + 1);
    expect(at("notice-t1-wall-app")).toBe(at("t1:step:l3") + 1);
    expect(at("notice-t1-wall-service")).toBe(at("t1:step:l5") + 1);
  });

  it("changes: unified diffs, old and new text, an added file's content, a move; summed per file", () => {
    const { builder } = build();
    builder.apply({ type: "file_changes", callId: "c1", files: [
      { path: "a.txt", op: "update", diff: "--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO\n" },
      { path: "b.txt", op: "add", diff: "new line 1\nnew line 2\n" },
    ] });
    builder.apply({ type: "file_changes", callId: "c2", files: [
      { path: "a.txt", op: "update", oldText: "TWO", newText: "THREE\nFOUR" },
      { path: "c.txt", op: "update", diff: "@@ -1 +1 @@\n-x\n+y\n", movedTo: "d.txt" },
    ] });
    const [changes] = builder.finish({ state: "done" }).turn.parts.filter(part => part.type === "changes");
    expect(changes).toMatchObject({ from: "tools", files: [
      { path: "a.txt", added: 3, removed: 2, op: "update" },
      { path: "b.txt", added: 2, removed: 0, op: "add" },
      { path: "d.txt", added: 1, removed: 1, op: "update", stepIds: ["t1:step:c2"] },
    ] });
    const diff = (changes as { diff: string }).diff;
    expect(changes.sectionSteps).toEqual(["t1:step:c1", "t1:step:c1", "t1:step:c2", "t1:step:c2"]);
    expect(diff).toContain("*** Update File: a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+TWO");
    expect(diff).toContain("*** Add File: b.txt\n+new line 1\n+new line 2");
    expect(diff).toContain("*** Update File: c.txt\n*** Move to: d.txt");
    expect(diff).not.toContain("+++ ");
  });

  it("changes: a write over a file whose old text the agent never gave has no counts and no diff, whatever follows", () => {
    const { builder } = build();
    builder.apply({ type: "file_changes", callId: "c1", files: [
      { path: "made.txt", op: "add", oldText: null, newText: "one\ntwo\n" },
      { path: "over.txt", op: "write" },
    ] });
    builder.apply({ type: "file_changes", callId: "c2", files: [
      { path: "over.txt", op: "update", oldText: "a", newText: "b" },
      { path: "over.txt", op: "update", oldText: "b", newText: "c" },
      { path: "kept.txt", op: "update", oldText: "x\ny", newText: "x\nz" },
      { path: "made.txt", op: "update", oldText: "two", newText: "2" },
    ] });
    const [changes] = builder.finish({ state: "done" }).turn.parts.filter(part => part.type === "changes");
    expect(changes).toMatchObject({ from: "tools", files: [
      { path: "made.txt", added: 3, removed: 1, op: "add", stepIds: ["t1:step:c1", "t1:step:c2"] },
      { path: "over.txt", added: 0, removed: 0, op: "write", linesUnknown: true, stepIds: ["t1:step:c1", "t1:step:c2"] },
      { path: "kept.txt", added: 1, removed: 1, op: "update", stepIds: ["t1:step:c2"] },
    ] });
    const diff = (changes as { diff: string }).diff;
    expect(diff).not.toContain("over.txt");
    expect(diff).toContain("*** Add File: made.txt\n+one\n+two");
    // Each section still names the step that made it.
    expect(changes.sectionSteps).toEqual(["t1:step:c1", "t1:step:c2", "t1:step:c2"]);
    expect([...diff.matchAll(/^\*\*\* \w+ File: (.+)$/gm)].map(match => match[1])).toEqual(["made.txt", "kept.txt", "made.txt"]);
  });

  it("reasoning: deltas grow one part placed after the steps before it; hidden thinking is one row", () => {
    const { builder } = build();
    builder.apply({ type: "reasoning_delta", id: "r1", delta: "Look at the files\nthen" });
    builder.apply({ type: "reasoning_delta", id: "r1", delta: " edit" });
    builder.apply({ type: "tool_started", callId: "c1", toolName: "Read", input: { file_path: "a" } });
    builder.apply({ type: "reasoning", id: "r2", text: "", redacted: true });
    builder.apply({ type: "reasoning", id: "r3", text: "", redacted: true });
    const reasoning = builder.finish({ state: "done" }).turn.parts.filter(part => part.type === "reasoning");
    expect(reasoning).toEqual([
      { type: "reasoning", id: "t1:reasoning:r1", preview: "Look at the files", text: "Look at the files\nthen edit", afterTools: 0 },
      { type: "reasoning", id: "t1:reasoning:r2", preview: "Thinking is hidden by the provider", redacted: true, afterTools: 1 },
    ]);
  });

  it("plans replace by id; pictures made, opened and attached; asks answered or expired; notices", () => {
    const { builder } = build();
    builder.apply({ type: "plan", id: "todo", origin: "todo", steps: [{ text: "a", state: "running" }] });
    builder.apply({ type: "plan", id: "todo", origin: "todo", steps: [{ text: "a", state: "done" }, { text: "b", state: "pending" }] });
    builder.apply({ type: "media", id: "x", paths: ["/p/made.png"], origin: "made" });
    builder.apply({ type: "media", id: "y", paths: ["/p/seen.png", "/p/seen.png"], origin: "opened" });
    builder.ask("k1", "Write", "c1");
    builder.ask("k2", "Bash");
    builder.askClosed("k1", "allow");
    builder.apply({ type: "notice", text: "Retrying." });
    const turn = builder.finish({ state: "done" }).turn;
    expect(turn.parts.filter(part => part.type === "plan")).toEqual([
      { type: "plan", id: "todo-t1-todo", origin: "todo", steps: [{ text: "a", state: "done" }, { text: "b", state: "pending" }] },
    ]);
    expect(turn.parts.filter(part => part.type === "media").map(part => [part.origin, (part as { paths: readonly string[] }).paths])).toEqual([
      ["attached", ["/tmp/a.png"]], ["made", ["/p/made.png"]], ["opened", ["/p/seen.png"]],
    ]);
    expect(turn.parts.filter(part => part.type === "ask").map(part => [(part as { state: string }).state, (part as { answer?: string }).answer]))
      .toEqual([["answered", "allow"], ["expired", undefined]]);
    expect(turn.parts.some(part => part.type === "notice" && part.text === "Retrying.")).toBe(true);
  });

  it("usage: reported tokens, the CLI's cost as an estimate, missing never zero", () => {
    expect(turnUsage(null)).toEqual({ mark: "missing" });
    expect(turnUsage({ costUsd: 0.2 })).toEqual({ costUsd: 0.2, costMark: "estimated", mark: "missing" });
    expect(turnUsage({ inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 })).toEqual({ input: 10, output: 2, mark: "reported" });
    const { builder } = build();
    builder.apply({ type: "usage", usage: { inputTokens: 10, outputTokens: 1 } });
    builder.apply({ type: "usage", usage: { inputTokens: 5, outputTokens: 2, cachedInputTokens: 4 } });
    expect(builder.finish({ state: "done" }).turn.usage).toEqual({ input: 15, output: 3, cached: 4, mark: "reported" });
  });

  it("bounds what it keeps of a tool's input", () => {
    const deep = { a: { b: { c: { d: { e: "deep" } } } }, list: Array.from({ length: 80 }, (_, i) => i), long: "z".repeat(9000) };
    const bounded = boundedInput(deep) as { a: { b: { c: { d: unknown } } }; list: number[]; long: string };
    expect(bounded.a.b.c.d).toEqual({});
    expect(bounded.list).toHaveLength(50);
    expect(bounded.long.length).toBe(4001);
  });
});

describe("adapter helpers", () => {
  it("Claude Code: to-do list, edits from input, a picture read", () => {
    expect(claudeTodos("TodoWrite", { todos: [{ content: "One", status: "completed" }, { content: "Two", status: "in_progress" }, { content: " ", status: "pending" }] }))
      .toEqual([{ text: "One", state: "done" }, { text: "Two", state: "running" }]);
    expect(claudeTodos("Bash", {})).toBeNull();
    expect(claudeEditChanges("MultiEdit", { file_path: "/a", edits: [{ old_string: "x", new_string: "y" }, { bad: 1 }] }))
      .toEqual([{ path: "/a", op: "update", oldText: "x", newText: "y" }]);
    // A Write: what its result says the file was. Without a word, the old text is not known.
    expect(claudeEditChanges("Write", { file_path: "/a", content: "hi" })).toEqual([{ path: "/a", op: "write" }]);
    expect(claudeEditChanges("Write", { file_path: "/a", content: "hi" }, { data: { type: "create", filePath: "/a", originalFile: null } }))
      .toEqual([{ path: "/a", op: "add", oldText: null, newText: "hi" }]);
    expect(claudeEditChanges("Write", { file_path: "/a", content: "hi" }, { text: "File created successfully at: /a (file state is current in your context)" }))
      .toEqual([{ path: "/a", op: "add", oldText: null, newText: "hi" }]);
    expect(claudeEditChanges("Write", { file_path: "/a", content: "hi\nthere" }, { data: { type: "update", filePath: "/a", originalFile: "hello\nthere" } }))
      .toEqual([{ path: "/a", op: "update", oldText: "hello\nthere", newText: "hi\nthere" }]);
    // An update whose old text it does not give, another file's result, or plain words that it updated: not known.
    for (const result of [{ data: { type: "update", filePath: "/a" } }, { data: { type: "create", filePath: "/b", originalFile: null } },
      { text: "The file /a has been updated successfully." }]) {
      expect(claudeEditChanges("Write", { file_path: "/a", content: "hi" }, result), JSON.stringify(result)).toEqual([{ path: "/a", op: "write" }]);
    }
    expect(claudeEditChanges("Read", { file_path: "/a" })).toEqual([]);
    expect(claudePictureRead("Read", { file_path: "/p/a.png" }, [{ type: "image" }])).toBe("/p/a.png");
    expect(claudePictureRead("Read", { file_path: "/p/a.png" }, "File does not exist.")).toBeNull();
    expect(claudePictureRead("Read", { file_path: "/p/a.ts" }, [{ type: "image" }])).toBeNull();
  });

  it("Codex: file changes by kind, a markdown plan", () => {
    expect(codexFileChanges([{ path: "a", kind: { type: "add" }, diff: "x\n" }, { path: "b", kind: { type: "update", move_path: "c" }, diff: "@@" }, { nope: 1 }]))
      .toEqual([{ path: "a", op: "add", diff: "x\n" }, { path: "b", op: "update", diff: "@@", movedTo: "c" }]);
    expect(markdownSteps("Plan:\n- [x] one\n- [ ] two\n1. three")).toEqual([
      { text: "one", state: "done" }, { text: "two", state: "pending" }, { text: "three", state: "pending" },
    ]);
    expect(markdownSteps("Just do it")).toEqual([{ text: "Just do it", state: "pending" }]);
  });

  it("updates the same plan card when Codex calls the Desktop plan tool", async () => {
    const cli = codexReplay([{ id: 1, result: {} }, { id: 2, result: { thread: { id: "th" } } },
      { id: 3, result: { turn: { id: "tu" } } }]);
    const engine = new CodexEngine({ spawn: async () => cli, cwd: "/project", externallySandboxed: true, clientVersion: "test" });
    engine.setPermissionMode("default");
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("Make a plan");
    for (const status of ["pending", "completed"]) cli.emit({ method: "item/completed", params: { threadId: "th", item: {
      type: "mcpToolCall", server: "agenc_plan", tool: "update_plan", status: "completed", id: status,
      arguments: { plan: [{ step: "Create the cart", status }] }, result: { content: [] },
    } } });
    expect(events.filter(event => event.type === "plan")).toEqual(["pending", "done"].map(state => ({
      type: "plan", id: "todo", origin: "todo", steps: [{ text: "Create the cart", state }],
    })));
  });

  it("Codex: plan updates, reasoning summaries, command output, image generation and image view, from the schema's shapes", async () => {
    const lines: Record<string, unknown>[] = [
      { id: 1, result: {} },
      { id: 2, result: { thread: { id: "th" }, model: "gpt-6-luna" } },
      { id: 3, result: { turn: { id: "tu", status: "inProgress" } } },
      { method: "turn/started", params: { threadId: "th", turn: { id: "tu" } } },
      { method: "turn/plan/updated", params: { threadId: "th", turnId: "tu", explanation: null, plan: [{ step: "Look", status: "completed" }, { step: "Fix", status: "inProgress" }] } },
      { method: "item/reasoning/summaryTextDelta", params: { threadId: "th", turnId: "tu", itemId: "r", delta: "**Plan** look", summaryIndex: 0 } },
      { method: "item/completed", params: { item: { type: "reasoning", id: "r", summary: ["**Plan** look first"], content: [] } } },
      { method: "item/started", params: { item: { type: "commandExecution", id: "c", command: "/bin/bash -lc 'ls'", status: "inProgress" } } },
      { method: "item/commandExecution/outputDelta", params: { threadId: "th", turnId: "tu", itemId: "c", delta: "a.txt\n" } },
      { method: "item/completed", params: { item: { type: "commandExecution", id: "c", command: "/bin/bash -lc 'ls'", status: "completed", aggregatedOutput: "a.txt\n", exitCode: 0, durationMs: 31 } } },
      { method: "item/started", params: { item: { type: "imageGeneration", id: "g", status: "inProgress", revisedPrompt: null, result: "" } } },
      { method: "item/completed", params: { item: { type: "imageGeneration", id: "g", status: "completed", revisedPrompt: "a cat", result: "", failure: null, savedPath: "/work/project/cat.png" } } },
      { method: "item/completed", params: { item: { type: "imageView", id: "v", path: "/work/project/cat.png" } } },
      { method: "item/completed", params: { item: { type: "someNewKind", id: "z" } } },
      { method: "brand/new/notification", params: {} },
      { method: "turn/completed", params: { threadId: "th", turn: { id: "tu", status: "completed" } } },
    ];
    const events: OutsideAgentEvent[] = [];
    const engine = new CodexEngine({ spawn: async () => codexReplay(lines), cwd: "/work/project", externallySandboxed: true, clientVersion: "0" });
    engine.onEvent(event => events.push(event));
    await engine.send("go");
    await flush();
    expect(events.find(event => event.type === "plan")).toEqual({ type: "plan", id: "todo", origin: "todo",
      steps: [{ text: "Look", state: "done" }, { text: "Fix", state: "running" }] });
    expect(events.filter(event => event.type === "reasoning_delta" || event.type === "reasoning").map(event => event.type)).toEqual(["reasoning_delta", "reasoning"]);
    expect(events.find(event => event.type === "tool_output")).toEqual({ type: "tool_output", callId: "c", delta: "a.txt\n" });
    expect(events.find(event => event.type === "tool_finished" && event.callId === "c")).toMatchObject({ exitCode: 0, durationMs: 31, isError: false });
    expect(events.filter(event => event.type === "media")).toEqual([
      { type: "media", id: "made-g", paths: ["/work/project/cat.png"], origin: "made" },
      { type: "media", id: "opened-v", paths: ["/work/project/cat.png"], origin: "opened" },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "turn_completed", status: "completed" });
  });
});
