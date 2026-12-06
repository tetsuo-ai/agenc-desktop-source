/**
 * Codex's own commands for the composer's "/" (the chat look), through its app server, replayed from what Codex
 * 0.169.0 said on this PC: fixtures/codex-commands.jsonl (a turn, thread/compact/start, review/start) and
 * fixtures/codex-review-interrupt.jsonl (a review stopped through its inner turn). Paths and names are replaced.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CODEX_COMMANDS, CodexEngine, codexCommand } from "./codexEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { codexReplay } from "./replay.js";

type Json = Record<string, unknown>;
const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async (until: () => boolean) => { for (let i = 0; i < 200 && !until(); i += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
const lists = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "commands" ? [event.commands] : []);
const messages = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "message" ? [event.text] : []);

describe("Codex's commands, through its app server (0.169.0)", () => {
  const make = (process: FakeProcess, timeline = true) => new CodexEngine({ timeline, spawn: async () => process, cwd: "/work/project",
    externallySandboxed: true, clientVersion: "0.0.0" });
  const methods = (process: FakeProcess) => process.written.flatMap(message => typeof (message as Json).method === "string" && (message as Json).id !== undefined
    ? [String((message as Json).method)] : []);

  it("offers its TUI's /compact and /review, in its TUI's words, once the app server answered", async () => {
    const process = codexReplay(fixture("codex-commands.jsonl"));
    const engine = make(process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.models().catch(() => undefined);
    expect(lists(events)[0]).toEqual([
      { name: "compact", description: "summarize conversation to prevent hitting the context limit" },
      { name: "review", description: "review my current changes and find issues" },
    ]);
    expect(CODEX_COMMANDS.map(command => command.name)).toEqual(["compact", "review"]);
  });

  it("compacts through thread/compact/start, says so in the TUI's words, then reviews through review/start as one turn", async () => {
    const process = codexReplay(fixture("codex-commands.jsonl"));
    const engine = make(process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    const ended = (count: number) => settle(() => events.filter(event => event.type === "turn_completed").length === count);
    await engine.send("Reply with the word ready.");
    await ended(1);
    expect(messages(events)).toEqual(["ready"]);
    events.length = 0;
    await engine.send("/compact");
    await ended(1);
    expect(methods(process).slice(-1)).toEqual(["thread/compact/start"]);
    expect(process.written.at(-1)).toMatchObject({ params: { threadId: expect.any(String) } });
    expect(messages(events)).toEqual(["Context compacted"]);
    expect(events.filter(event => event.type === "turn_started")).toHaveLength(1);
    expect(engine.busy).toBe(false);
    events.length = 0;
    await engine.send("/review");
    await ended(1);
    const review = process.written.at(-1) as Json;
    expect(review).toMatchObject({ method: "review/start", params: { target: { type: "uncommittedChanges" }, delivery: "inline" } });
    // The review runs in a turn inside the one review/start answered with: one turn for the chat, ended once.
    expect(events.filter(event => event.type === "turn_started")).toHaveLength(1);
    expect(messages(events)).toHaveLength(1);
    expect(messages(events)[0]).toMatch(/Preserve addition in `add`/);
    expect(events.filter(event => event.type === "turn_completed")).toEqual([expect.objectContaining({ status: "completed" })]);
    // Free for the next message (before, the inner turn kept it busy for good).
    expect(engine.busy).toBe(false);
    expect(methods(process)).not.toContain("turn/interrupt");
  });

  it("stops a review through the turn running inside it, the one Codex accepts", async () => {
    const lines = fixture("codex-review-interrupt.jsonl");
    const inner = lines.find(line => line.method === "turn/started")!;
    const innerId = ((inner.params as Json).turn as Json).id;
    const process = codexReplay(lines);
    const engine = make(process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/review");
    await flush();
    await engine.interrupt();
    await settle(() => events.some(event => event.type === "turn_completed"));
    expect(process.written.find(message => (message as Json).method === "turn/interrupt")).toMatchObject({ params: { turnId: innerId } });
    expect(events.filter(event => event.type === "turn_completed")).toEqual([expect.objectContaining({ status: "interrupted" })]);
    expect(engine.busy).toBe(false);
  });

  it("takes text after /review as its custom target and sends anything else, or everything with the switch off, as a turn", async () => {
    expect(codexCommand("/review the error paths in math.js")).toEqual({ method: "review/start", target: { type: "custom", instructions: "the error paths in math.js" } });
    expect(codexCommand("  /compact ")).toEqual({ method: "thread/compact/start" });
    expect(codexCommand("/compact now")).toBeNull();
    expect(codexCommand("/compactor")).toBeNull();
    expect(codexCommand("please /review")).toBeNull();
    const process = codexReplay(fixture("codex-commands.jsonl"));
    const engine = make(process, false);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/compact");
    expect(methods(process)).toEqual(["initialize", "thread/start", "turn/start"]);
    expect(lists(events)).toEqual([]);
  });
});
