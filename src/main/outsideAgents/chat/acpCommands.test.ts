/**
 * An ACP agent's own commands for the composer's "/" (the chat look): OpenCode's recorded available_commands_update
 * (fixtures/acp-opencode-handshake.jsonl), the same lines in another order, and the protocol's own shape for an input
 * hint.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AcpEngine, acpCommands } from "./acpEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { acpReplay } from "./replay.js";

type Json = Record<string, unknown>;
const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const lists = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "commands" ? [event.commands] : []);

/** ACP as recorded: each request gets its recorded answer, then what the agent wrote after it (OpenCode's list follows session/new's answer). */
function acpAnswerThenFollowing(recording: Json[]) {
  const incoming = recording.filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Json);
  const answers = incoming.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let count = 0;
  return new FakeProcess((message, process) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    const at = answers[count];
    count += 1;
    if (at === undefined) return;
    process.emit({ ...incoming[at], id: message.id });
    for (const line of incoming.slice(at + 1, answers[count] ?? incoming.length)) process.emit(line);
  });
}

describe("an ACP agent's commands (available_commands_update)", () => {
  const recording = fixture("acp-opencode-handshake.jsonl");
  const make = (process: FakeProcess, timeline = true) => new AcpEngine({ timeline, harness: "opencode", label: "OpenCode",
    cwd: "/work/project", clientVersion: "0.0.0", spawn: async () => ({ process, mcpServers: [] }) });

  it("keeps OpenCode's recorded list, which comes once its session is open", async () => {
    const engine = make(acpAnswerThenFollowing(recording));
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.models();
    await flush();
    const listed = lists(events);
    expect(listed).toHaveLength(1);
    expect(listed[0]!.map(command => command.name)).toEqual(["customize-opencode", "init", "review"]);
    expect(listed[0]![1]).toEqual({ name: "init", description: "guided AGENTS.md setup" });
    expect(listed[0]![2]).toEqual({ name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted" });
    // OpenCode's long description stays one bounded line.
    expect(listed[0]![0]!.description!.length).toBeLessThanOrEqual(200);
  });

  it("keeps a list sent before the session/new answer named its session, and not one for another session", async () => {
    const incoming = recording.filter(entry => entry.dir === "in");
    const update = incoming.find(entry => String(entry.line).includes("available_commands_update"))!;
    const answer = incoming.find(entry => String(entry.line).includes("\"sessionId\":\"ses_") && !String(entry.line).includes("session/update"))!;
    const stray = { ...update, line: String(update.line).replace(/ses_[A-Za-z0-9]+/, "ses_another") };
    // The agent's list (and one for a session this chat never opened) written before its answer.
    const reordered = [incoming[0]!, stray, update, answer].map(entry => ({ ...entry, dir: "in" }));
    const engine = make(acpReplay(reordered));
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.models();
    expect(lists(events).map(list => list.map(command => command.name))).toEqual([["customize-opencode", "init", "review"]]);
  });

  it("reads the input hint in the protocol's own shape and leaves the list alone with the switch off", async () => {
    // The shape on the protocol's slash command page (agentclientprotocol.com/protocol/slash-commands).
    expect(acpCommands([{ name: "web", description: "Search the web for information", input: { hint: "query to search for" } },
      { name: "test", description: "Run tests for the current project" }, { name: "has space", description: "dropped" }]))
      .toEqual([{ name: "web", description: "Search the web for information", hint: "query to search for" },
        { name: "test", description: "Run tests for the current project" }]);
    expect(acpCommands(null)).toBeNull();
    const engine = make(acpAnswerThenFollowing(recording), false);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.models();
    await flush();
    expect(lists(events)).toEqual([]);
  });
});
