/**
 * A Claude Code turn that ran on another model than the one picked says so
 * where it shows its usage: Claude Code's stream-json names the model of each
 * assistant message, and in plan mode it sends Haiku's requests on Sonnet
 *. Only what the stream reported:
 * a message Claude Code wrote itself and a sub-agent's own messages do not
 * count, and nothing is said without a model the CLI reported for the turn.
 * Replays recorded Claude Code 2.1.321 lines (haiku 5.5) through the engine
 * and the chat host with the timeline on.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { FakeProcess, readFixture } from "../src/main/outsideAgents/chat/fakeProcess.js";
import { hostRun } from "../src/main/outsideAgents/chat/replay.js";
import { OutsideTurnBuilder } from "../src/main/outsideAgents/chat/turnBuilder.js";
import { TurnUsageRow } from "../src/renderer/src/components/timeline/TurnUsageRow.js";
import { outsideTurnView } from "../src/renderer/src/outsideTurns.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";

const fixture = (name: string) => readFixture(readFileSync(join(import.meta.dirname, "..", "src", "main", "outsideAgents", "chat", "fixtures", name), "utf8"));

/** Claude Code's lines for the one message, as it wrote them. */
function replay(lines: Record<string, unknown>[]): FakeProcess {
  return new FakeProcess((message, fake) => {
    if (message.type === "user") for (const line of lines) fake.emit(line);
  });
}

/** The same lines with the turn's own assistant messages on another model, as plan mode sends them. */
function onModel(lines: Record<string, unknown>[], model: string, which: (line: Record<string, unknown>) => boolean): Record<string, unknown>[] {
  return lines.map(line => line.type === "assistant" && which(line)
    ? { ...line, message: { ...(line.message as Record<string, unknown>), model } } : line);
}

const own = (line: Record<string, unknown>) => typeof line.parent_tool_use_id !== "string";

async function turnOf(lines: Record<string, unknown>[]): Promise<WireChatTurn> {
  const { turns } = await hostRun("claude-code", replay(lines), "Plan the change.");
  expect(turns).toHaveLength(1);
  return turns[0]!;
}

describe("the model each of the turn's messages ran on", () => {
  const timeline = fixture("claude-timeline.jsonl");

  it("a turn whose messages ran on the reported model says nothing more", async () => {
    const turn = await turnOf(timeline);
    expect(turn.agent).toMatchObject({ kind: "claude-code", model: "claude-haiku-5-5" });
    expect(turn.ranOn).toBeUndefined();
  });

  it("a turn whose messages ran on Sonnet while Claude Code reported Haiku names Sonnet", async () => {
    const turn = await turnOf(onModel(timeline, "claude-sonnet-5-5", own));
    expect(turn.agent).toMatchObject({ model: "claude-haiku-5-5" });
    expect(turn.ranOn).toEqual(["claude-sonnet-5-5"]);
    expect(turn.end).toEqual({ state: "done" });
  });

  it("names each other model once, beside the reported one", async () => {
    let seen = 0;
    const mixed = onModel(timeline, "claude-sonnet-5-5", line => own(line) && (seen += 1) % 2 === 0);
    expect((await turnOf(mixed)).ranOn).toEqual(["claude-sonnet-5-5"]);
  });

  it("a message Claude Code wrote itself, and a sub-agent's own messages, ran on no model of the turn", async () => {
    const commands = fixture("claude-commands.jsonl");
    // Its first turn is a command Claude Code answered itself ("<synthetic>").
    const first = commands.slice(0, commands.findIndex(line => line.type === "result") + 1);
    expect(first.some(line => line.type === "assistant" && (line.message as { model?: string }).model === "<synthetic>")).toBe(true);
    expect((await turnOf(first)).ranOn).toBeUndefined();
    const child = onModel(fixture("subagent-claude-code.jsonl"), "claude-opus-5-5", line => !own(line));
    expect((await turnOf(child)).ranOn).toBeUndefined();
  });

  it("one model however Claude Code spells it: a context mark or a release date is not another model", () => {
    const ran = (reported: string, named: string) => {
      const builder = new OutsideTurnBuilder({ id: "t", agent: { kind: "claude-code", model: reported }, onSnapshot: () => {}, flushMs: 0 });
      builder.apply({ type: "message_model", model: named });
      return builder.finish({ state: "done" }).turn.ranOn;
    };
    expect(ran("claude-opus-5-5[1m]", "claude-opus-5-5")).toBeUndefined();
    expect(ran("claude-sonnet-5-5", "claude-sonnet-5-5-20261001")).toBeUndefined();
    expect(ran("claude-haiku-5-5", "claude-sonnet-5-5")).toEqual(["claude-sonnet-5-5"]);
    // A name with no version (an alias) says which model only by guessing: nothing is said.
    expect(ran("haiku", "claude-sonnet-5-5")).toBeUndefined();
  });

  it("says nothing without a model the CLI reported for the turn", () => {
    const shown: WireChatTurn[] = [];
    const builder = new OutsideTurnBuilder({ id: "t", agent: { kind: "claude-code" }, onSnapshot: ({ turn }) => { shown.push(turn); }, flushMs: 0 });
    builder.apply({ type: "message_model", model: "claude-sonnet-5-5" });
    expect(builder.finish({ state: "done" }).turn.ranOn).toBeUndefined();
  });
});

describe("where the turn shows its usage", () => {
  it("adds \"ran on sonnet 5.5\" to the usage line, model names without dashes", () => {
    const html = renderToStaticMarkup(createElement(TurnUsageRow, {
      usage: { input: 1200, output: 300, costUsd: 0.0123, costMark: "estimated", mark: "reported" }, ranOn: ["claude-sonnet-5-5"],
    }));
    expect(html).toContain("<summary title=\"Tokens · 1,200 input · 300 output\">≈ $0.0123 · ran on sonnet 5.5</summary>");
    expect(renderToStaticMarkup(createElement(TurnUsageRow, { usage: { mark: "missing" }, ranOn: ["claude-sonnet-5-5"] })))
      .toBe("<span class=\"tl-usage\" aria-label=\"Turn usage\">ran on sonnet 5.5</span>");
    expect(renderToStaticMarkup(createElement(TurnUsageRow, { usage: { costUsd: 0.0123, costMark: "estimated", mark: "missing" } })))
      .not.toContain("ran on");
  });

  it("the chat look says it under the answer, where it shows no usage: only \"ran on\"", async () => {
    const turn = await turnOf(onModel(fixture("claude-timeline.jsonl"), "claude-sonnet-5-5", own));
    const view = outsideTurnView([turn], false, item => item.toolName);
    const html = renderToStaticMarkup(createElement(Transcript, { items: view.items, timelineTurns: view.turns, timeline: true, streaming: false }));
    expect(html).toContain('<span class="tl-usage" aria-label="Turn usage">ran on sonnet 5.5</span>');
    // The usage itself stays out from under the answer.
    expect(html).not.toMatch(/\$0\.|Tokens ·/);
    const same = outsideTurnView([await turnOf(fixture("claude-timeline.jsonl"))], false, item => item.toolName);
    expect(renderToStaticMarkup(createElement(Transcript, { items: same.items, timelineTurns: same.turns, timeline: true, streaming: false })))
      .not.toContain("ran on");
  });

  it("the outside turn carries it to the chat's turn; a damaged kept value is left out", async () => {
    const turn = await turnOf(onModel(fixture("claude-timeline.jsonl"), "claude-sonnet-5-5", own));
    expect(outsideTurnView([turn], false, item => item.toolName).turns[0]?.ranOn).toEqual(["claude-sonnet-5-5"]);
    for (const ranOn of ["claude-sonnet-5-5", [42], [""], null]) {
      const kept = JSON.parse(JSON.stringify({ ...turn, ranOn })) as WireChatTurn;
      expect(outsideTurnView([kept], false, item => item.toolName).turns[0]?.ranOn).toBeUndefined();
    }
  });
});
