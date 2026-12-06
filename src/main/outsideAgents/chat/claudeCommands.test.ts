/**
 * Claude Code's own commands for the composer's "/" (the chat look), replayed from what Claude Code 2.1.328 said on
 * this PC: fixtures/claude-commands.jsonl (its initialize answer cut to its commands, the two commands_changed it sent
 * before any message, a /context turn and a project command's turn), fixtures/claude-compact.jsonl (a /compact) and
 * fixtures/claude-reinit.jsonl (an init naming an account's synced plugin, and the same process's answer to a second
 * initialize request). Paths, names and the account are replaced.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeEngine, claudeCommandNames, claudeCommandRows, claudeLocalOutput, claudeUndescribed } from "./claudeEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";

type Json = Record<string, unknown>;
const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const settle = async (until: () => boolean) => { for (let i = 0; i < 200 && !until(); i += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
const lists = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "commands" ? [event.commands] : []);
const messages = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "message" ? [event.text] : []);

/**
 * Claude Code as recorded: the initialize request gets its recorded answer and the two commands_changed that came
 * before any message; each user message gets one recorded turn, up to its result.
 */
function claudeProcess(lines: Json[]) {
  const first = lines.findIndex(line => line.type === "system" && line.subtype === "init");
  const head = first < 0 ? [] : lines.slice(0, first);
  const turns: Json[][] = [];
  let current: Json[] = [];
  for (const line of first < 0 ? lines : lines.slice(first)) {
    current.push(line);
    if (line.type === "result") { turns.push(current); current = []; }
  }
  let turn = 0;
  return new FakeProcess((message, process) => {
    const request = message.request as Json | undefined;
    if (message.type === "control_request" && request?.subtype === "initialize") {
      for (const line of head) {
        if (line.type === "control_response") {
          process.emit({ ...line, response: { ...(line.response as Json), request_id: message.request_id } });
        } else process.emit(line);
      }
      return;
    }
    if (message.type !== "user") return;
    for (const line of turns[turn] ?? []) process.emit(line);
    turn += 1;
  });
}

describe("Claude Code's commands, as 2.1.328 listed them", () => {
  const lines = fixture("claude-commands.jsonl");
  const init = lines.find(line => line.type === "system" && line.subtype === "init")!;
  const sessionNames = init.slash_commands as string[];
  const terminal = init.terminal_slash_commands as string[];

  it("lists the init's commands without its terminal ones, in Claude Code's words, once the session started", async () => {
    const process = claudeProcess(lines);
    const engine = new ClaudeEngine({ spawn: async () => process, commands: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    // The picker starts the process before the first message: initialize and commands_changed come, no init.
    await engine.models();
    expect(process.written.some(message => (message as Json).type === "control_request")).toBe(true);
    expect(lists(events)).toEqual([]);
    await engine.send("/context");
    await settle(() => events.some(event => event.type === "turn_completed"));
    const listed = lists(events);
    expect(listed).toHaveLength(1);
    const names = listed[0]!.map(command => command.name);
    expect(terminal).toEqual(["doctor", "color", "focus", "reload-plugins"]);
    expect(names).toEqual(sessionNames.filter(name => !terminal.includes(name)));
    for (const name of terminal) expect(names).not.toContain(name);
    const byName = new Map(listed[0]!.map(command => [command.name, command]));
    // A project command, with the hint its file gives; a built-in with no hint has none.
    expect(byName.get("greet")).toEqual({ name: "greet", description: "Say hello to someone by name (project)", hint: "<name>" });
    expect(byName.get("context")).toEqual({ name: "context", description: "Show current context usage" });
    expect(byName.get("compact")?.hint).toBe("<optional custom summarization instructions>");
    // A plugin's skill keeps the init's spelling and is described by the row that has it as an alias.
    expect(byName.get("anthropic-skills:docx")?.description).toMatch(/^Use this skill whenever the user wants to create, read, edit/);
    // Every command the init named is described.
    expect(listed[0]!.filter(command => command.description === undefined).map(command => command.name)).toEqual([]);
    // One line, no long dashes, bounded.
    for (const command of listed[0]!) {
      expect(command.description).not.toMatch(/[\u2013\u2014\n]/);
      expect(command.description!.length).toBeLessThanOrEqual(200);
    }
    // /context answers with Claude Code's own report, no model called.
    expect(messages(events).at(-1)).toMatch(/^## Context Usage/);
    expect(events.find(event => event.type === "turn_completed")).toMatchObject({ status: "completed" });
  });

  it("says an unchanged list once, runs a project command as text, and follows a commands_changed after the init", async () => {
    const process = claudeProcess(lines);
    const engine = new ClaudeEngine({ spawn: async () => process, commands: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/context");
    await settle(() => events.filter(event => event.type === "turn_completed").length === 1);
    await engine.send("/greet Ada");
    await settle(() => events.filter(event => event.type === "turn_completed").length === 2);
    // The command went as the message's text, as the headless docs say, and the second init said the same.
    expect(process.written.filter(message => (message as Json).type === "user").map(message => ((message as Json).message as Json).content))
      .toEqual(["/context", "/greet Ada"]);
    expect(messages(events)).toContain("Hello, Ada!");
    expect(lists(events)).toHaveLength(1);
    // Mid-session (an MCP server's prompt joins): the whole new list, terminal ones still left out.
    const changed = lines.find(line => line.subtype === "commands_changed")!;
    const rows = [...(changed.commands as Json[]), { name: "mcp__notes__summarize", description: "Summarize the notes (MCP)", argumentHint: "[topic]" }];
    process.emit({ ...changed, commands: rows });
    const latest = lists(events).at(-1)!;
    expect(latest.at(-1)).toEqual({ name: "mcp__notes__summarize", description: "Summarize the notes (MCP)", hint: "[topic]" });
    expect(latest.map(command => command.name)).toContain("anthropic-skills:docx");
    expect(latest.map(command => command.name)).not.toContain("doctor");
  });

  it("reads nothing of the commands, and shows no command output, with the switch off", async () => {
    const process = claudeProcess(lines);
    const engine = new ClaudeEngine({ spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/context");
    await settle(() => events.some(event => event.type === "turn_completed"));
    expect(lists(events)).toEqual([]);
  });

  it("answers a /compact with what Claude Code printed, never the summary it replays", async () => {
    const compact = fixture("claude-compact.jsonl");
    const process = claudeProcess(compact);
    const engine = new ClaudeEngine({ spawn: async () => process, commands: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/compact");
    await settle(() => events.some(event => event.type === "turn_completed"));
    expect(messages(events)).toEqual(["Compacted"]);
    expect(events.find(event => event.type === "turn_completed")).toMatchObject({ status: "completed" });
    expect(claudeLocalOutput(compact.find(line => line.isSynthetic === true)!)).toBeNull();
    // Off: as before, nothing of it is shown.
    const off = new ClaudeEngine({ spawn: async () => claudeProcess(compact) });
    const quiet: OutsideAgentEvent[] = [];
    off.onEvent(event => quiet.push(event));
    await off.send("/compact");
    await settle(() => quiet.some(event => event.type === "turn_completed"));
    expect(messages(quiet)).toEqual([]);
  });

  it("asks a process once more for its rows when its init names commands they do not describe", async () => {
    // As in the app on 2.1.328: the account's plugin synced after Claude Code answered initialize, so its first rows
    // (claude-commands.jsonl) do not name runpod:migrate, which a later init lists (claude-reinit.jsonl, with the
    // answer the same process gave a second initialize request).
    const reinit = fixture("claude-reinit.jsonl");
    const init = reinit.find(line => line.type === "system" && line.subtype === "init")!;
    const again = reinit.find(line => line.type === "control_response")!;
    const first = lines.find(line => line.type === "control_response")!;
    const contextTurn = lines.slice(lines.indexOf(lines.find(line => line.subtype === "init")!) + 1, lines.findIndex(line => line.type === "result") + 1);
    const asked: string[] = [];
    const process = new FakeProcess((message, proc) => {
      const request = message.request as Json | undefined;
      if (message.type === "control_request" && request?.subtype === "initialize") {
        asked.push(String(message.request_id));
        const answer = asked.length === 1 ? first : again;
        proc.emit({ ...answer, response: { ...(answer.response as Json), request_id: message.request_id } });
      } else if (message.type === "user") {
        for (const line of [init, ...contextTurn]) proc.emit(line);
      }
    });
    const engine = new ClaudeEngine({ spawn: async () => process, commands: true });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("/context");
    await settle(() => events.some(event => event.type === "turn_completed") && lists(events).length === 2);
    expect(asked).toHaveLength(2);
    const [before, after] = lists(events);
    expect(before!.find(command => command.name === "runpod:migrate")).toEqual({ name: "runpod:migrate" });
    expect(after!.find(command => command.name === "runpod:migrate")?.description).toMatch(/REST v2/);
    expect(after!.filter(command => command.description === undefined)).toEqual([]);
    // Once per process: the next init with the same names asks nothing more.
    await engine.send("/context");
    await settle(() => events.filter(event => event.type === "turn_completed").length === 2);
    expect(asked).toHaveLength(2);
    expect(claudeUndescribed(["a", "b", "c"], new Set(["c"]), [{ name: "x", description: null, argumentHint: null, aliases: ["a"] }])).toEqual(["b"]);
  });

  it("spells a commands_changed name as the init does and reads only rows with a name", () => {
    const rows = claudeCommandRows([{ name: "docx", description: "Word", argumentHint: "", aliases: ["anthropic-skills:docx"] },
      { name: "", description: "nameless" }, "junk", { name: "init", description: "Initialize a new CLAUDE.md file" }])!;
    expect(rows.map(row => row.name)).toEqual(["docx", "init"]);
    expect(claudeCommandNames(rows, ["anthropic-skills:docx", "init"])).toEqual(["anthropic-skills:docx", "init"]);
    expect(claudeCommandNames(rows, [])).toEqual(["docx", "init"]);
    expect(claudeCommandRows({})).toBeNull();
  });
});
