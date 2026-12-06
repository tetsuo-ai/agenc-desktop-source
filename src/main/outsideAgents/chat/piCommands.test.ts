/**
 * Pi's own commands for the composer's "/" (the chat look): what Pi 1.5.2 answered get_commands on this PC with no key,
 * one prompt template and one skill (fixtures/pi-get-commands.jsonl), with its recorded handshake
 * (fixtures/pi-rpc-handshake.jsonl).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PiEngine, piCommands } from "./piEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";

type Json = Record<string, unknown>;
const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async (until: () => boolean) => { for (let i = 0; i < 200 && !until(); i += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
const lists = (events: readonly OutsideAgentEvent[]) =>
  events.flatMap(event => event.type === "commands" ? [event.commands] : []);

describe("Pi's commands (get_commands, Pi 1.5.2 with no key)", () => {
  const handshake = fixture("pi-rpc-handshake.jsonl").filter(entry => entry.dir === "in").map(entry => JSON.parse(String(entry.line)) as Json);
  const commandsAnswer = JSON.parse(String(fixture("pi-get-commands.jsonl").find(entry => entry.dir === "in")!.line)) as Json;
  const recorded = [...handshake, commandsAnswer];
  const pi = () => new FakeProcess((message, process) => {
    const answer = recorded.find(line => line.type === "response" && line.command === message.type);
    if (answer !== undefined) process.emit({ ...answer, id: message.id });
  });

  it("lists Pi's extension commands, prompt templates and skills as Pi named them", async () => {
    const process = pi();
    const engine = new PiEngine({ timeline: true, spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.models();
    await settle(() => lists(events).length > 0);
    expect(lists(events)[0]).toEqual([
      { name: "llama", description: "Manage llama.cpp router models" },
      { name: "mcp", description: "Manage MCP servers: sign in, reconnect, enable or disable, and change exposure" },
      { name: "fix-tests", description: "Fix the failing tests" },
      { name: "skill:release-notes", description: "Write release notes from the git log since the last tag. Use when asked for release notes." },
    ]);
    expect(piCommands({})).toBeNull();
  });

  it("asks nothing of it with the switch off", async () => {
    const process = pi();
    const engine = new PiEngine({ spawn: async () => process });
    await engine.models();
    await flush();
    expect(process.written.map(message => (message as Json).type)).not.toContain("get_commands");
  });
});
