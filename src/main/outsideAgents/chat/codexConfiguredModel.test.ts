/**
 * rt14-b bug 4: a new Codex chat's picker said "gpt 6.2 sol", Codex's catalog default (`model/list` isDefault),
 * while its turns ran on "gpt 6 astra", the model in the person's Codex settings that `thread/start` reports. The
 * picker names the model Codex will really run before the first turn (Codex's effective settings, `config/read`),
 * and what Codex reports after it; never the catalog default when the person's settings name another model.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CodexEngine } from "./codexEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import { modelForNextMessage } from "../../../renderer/src/outsidePickerModels.js";
import type { OutsideChatState } from "../../../shared/outsideAgents.js";

const codexLines = readFixture(readFileSync(join(import.meta.dirname, "fixtures", "codex-model-pick.jsonl"), "utf8"));
const configRead = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "codex-config-read.json"), "utf8")).result;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

/** The recorded run (catalog default gpt-6.1-sol, thread on gpt-6-astra), with `config/read` answered as given. */
function codexReplay(config: ((id: unknown, process: FakeProcess) => void) | null) {
  const responses: number[] = codexLines.flatMap((line, index) => ("id" in line && !("method" in line)) ? [index] : []);
  let requestCount = 0;
  const seen: Record<string, unknown>[] = [];
  const process = new FakeProcess((message, proc) => {
    if (typeof message.method !== "string" || message.id === undefined) return;
    if (message.method === "config/read") { seen.push(message); config?.(message.id, proc); return; }
    const at = responses[requestCount];
    requestCount += 1;
    if (at === undefined) return;
    proc.emit({ ...codexLines[at], id: message.id });
    const end = responses[requestCount] ?? codexLines.length;
    for (const line of codexLines.slice(at + 1, end)) proc.emit(line);
  });
  return { process, seen };
}

const engineOn = (process: FakeProcess) => new CodexEngine({ spawn: async () => process, cwd: "/work/project", externallySandboxed: true, clientVersion: "0.0.0" });

describe("a new Codex chat's picker", () => {
  it("names the model in the person's Codex settings before the first turn, and what Codex reports after it", async () => {
    const { process, seen } = codexReplay((id, proc) => proc.emit({ id, result: configRead }));
    const engine = engineOn(process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    const catalog = await engine.models();
    expect(seen[0]).toMatchObject({ params: { cwd: "/work/project" } });
    expect(catalog.models.filter(model => model.isDefault === true).map(model => model.id)).toEqual(["gpt-6-astra"]);
    expect(catalog.models.find(model => model.id === "gpt-6-astra")?.defaultEffort).toBe("xhigh");
    // Before the first turn: no pick, nothing reported.
    expect(modelForNextMessage(undefined, catalog)).toBe("gpt 6 astra");

    await engine.send("Reply with the single word ORCHID and nothing else.");
    await flush();
    const turn = (process.written as Array<Record<string, unknown>>).find(message => message.method === "turn/start")!;
    expect(turn.params).not.toHaveProperty("model");
    const reported = events.find(event => event.type === "session") as { model?: string } | undefined;
    expect(reported?.model).toBe("gpt-6-astra");
    const after: OutsideChatState = { reportedModel: reported!.model } as unknown as OutsideChatState;
    expect(modelForNextMessage(after, catalog)).toBe("gpt 6 astra");
  });

  it("keeps the catalog's default when the app server has no config/read or the settings name no model", async () => {
    const old = codexReplay((id, proc) => proc.emit({ id, error: { code: -32601, message: "Method not found" } }));
    expect(modelForNextMessage(undefined, await engineOn(old.process).models())).toBe("gpt 6.1 sol");
    const none = codexReplay((id, proc) => proc.emit({ id, result: { config: { model: null }, origins: {}, layers: null } }));
    expect(modelForNextMessage(undefined, await engineOn(none.process).models())).toBe("gpt 6.1 sol");
  });

  it("names a configured model the catalog does not list", async () => {
    const { process } = codexReplay((id, proc) => proc.emit({ id, result: { config: { model: "gpt-6-nova", model_reasoning_effort: null }, origins: {}, layers: null } }));
    const catalog = await engineOn(process).models();
    expect(modelForNextMessage(undefined, catalog)).toBe("gpt 6 nova");
    expect(catalog.models.filter(model => model.isDefault === true).map(model => model.id)).toEqual(["gpt-6-nova"]);
  });
});
