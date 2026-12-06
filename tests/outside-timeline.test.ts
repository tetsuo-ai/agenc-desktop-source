/**
 * Outside agents drawn like Core (timeline1/DESIGN.md phase 4): turns
 * recorded from the real Codex and Claude Code CLIs on this PC
 * (src/main/outsideAgents/chat/fixtures/*-timeline.jsonl) replayed through
 * the engines and the chat host with the timeline on, received by the
 * renderer's outside-turn store, and drawn by the same Transcript, fold,
 * groups and cards as a Core chat.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { IpcEvent } from "../src/shared/types.js";
import type { WireChatTurn } from "../src/shared/chatTurn.js";
import { readFixture } from "../src/main/outsideAgents/chat/fakeProcess.js";
import { claudeReplay, codexReplay, hostRun } from "../src/main/outsideAgents/chat/replay.js";
import {
  mergeLoadedTurns,
  outsideTurnView,
  outsideUnansweredUser,
  reduceOutsideTurns,
  wireTurnsOf,
  type OutsideTurnsState,
} from "../src/renderer/src/outsideTurns.js";
import { timelinePlan } from "../src/renderer/src/timeline.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";

const FIXTURES = join(import.meta.dirname, "..", "src", "main", "outsideAgents", "chat", "fixtures");
const lines = (name: string) => readFixture(readFileSync(join(FIXTURES, name), "utf8"));

function received(events: readonly IpcEvent[], sessionId: string): readonly WireChatTurn[] {
  let state: OutsideTurnsState = {};
  for (const event of events) state = reduceOutsideTurns(state, event);
  return wireTurnsOf(state[sessionId]);
}

function draw(turns: readonly WireChatTurn[], streaming = false): string {
  const view = outsideTurnView(turns, streaming, timelineStepTitle);
  return renderToStaticMarkup(createElement(Transcript, {
    items: view.items, streaming, sessionKey: "oa-test", cwd: "/work/project", turnStartedAt: 0, timeline: true,
    timelineTurns: view.turns,
  }));
}

const count = (html: string, text: string) => html.split(text).length - 1;

it("offers terminal sign-in only on the latest idle signed-out turn, alongside its own Retry", () => {
  const makeTurn = (id: string): WireChatTurn => ({ id, source: "outside", agent: { kind: "gemini" }, startedAt: 1, endedAt: 2,
    parts: [{ id: "user-" + id, type: "message", role: "user", text: "hello", final: true }],
    end: { state: "failed", code: "OUTSIDE_AUTH_REQUIRED", canSignIn: true, message: "Not signed in", chatUsable: true, retry: "now" },
    usage: { mark: "missing" } });
  const turns = [makeTurn("first"), makeTurn("second")];
  const render = (streaming: boolean) => {
    const view = outsideTurnView(turns, streaming, timelineStepTitle);
    return renderToStaticMarkup(createElement(Transcript, { items: view.items, streaming, sessionKey: "oa-test", cwd: "/work",
      timeline: true, timelineTurns: view.turns, login: { label: "Sign in", run: async () => ({ ok: true }) }, onRetry: () => true }));
  };
  const html = render(false);
  expect(count(html, 'aria-label="Not signed in"')).toBe(2);
  expect(count(html, ">Sign in</button>")).toBe(1);
  expect(count(html, ">Retry</button>")).toBe(2);
  expect(html).not.toContain("No answer");
  expect(html).not.toContain("Change model");
  expect(render(true)).not.toContain(">Sign in</button>");
});

for (const harness of ["codex", "claude-code"] as const) {
  describe(`${harness} in the main chat, drawn like Core`, async () => {
    const run = harness === "codex"
      ? await hostRun("codex", codexReplay(lines("codex-timeline.jsonl")), "steps")
      : await hostRun("claude-code", claudeReplay(lines("claude-timeline.jsonl")), "steps");
    const live = received(run.events, run.sessionId);
    const html = draw(live);

    it("the renderer holds exactly the turn the host kept, from the live events alone", () => {
      expect(live).toEqual(run.turns);
    });

    it("folds the finished work under one line with the time and a summary", () => {
      expect(count(html, 'data-timeline="fold"')).toBe(1);
      expect(html).toMatch(/Worked for (?:&lt;)?[0-9]/);
      expect(html).toMatch(/ran [0-9] command/i);
    });

    it("draws the changes card with the edited file, the picture strip and only copy below the answer", () => {
      expect(html).toContain("from tool calls");
      expect(html).toContain("notes.txt");
      expect(html).toContain("opened this turn");
      expect(html).toContain(encodeURIComponent("/work/project/logo.png"));
      // Owner 2026-11-18: under an answer only copy; the turn's usage lives in Session context.
      expect(html).not.toContain('aria-label="Turn usage"');
      expect(html).toContain("tl-answer-actions");
      const answer = run.turns[0]!.parts.filter(part => part.type === "message" && part.role === "agent").at(-1)!;
      const at = html.indexOf((answer as { text: string }).text.slice(0, 20));
      expect(at).toBeGreaterThan(0);
      expect(html.indexOf('data-timeline="turn-cards"')).toBeGreaterThan(at);
    });

    it("shows no text twice", () => {
      for (const part of run.turns[0]!.parts) {
        if (part.type !== "message" || part.role !== "agent" || part.text.length < 12) continue;
        // Folded notes are not drawn until the fold opens; the answer is drawn once.
        expect(count(html, part.text.slice(0, 40).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;"))).toBeLessThanOrEqual(1);
      }
    });

    if (harness === "codex") {
      it("draws Codex's goal as a plan card", () => {
        expect(html).toContain('aria-label="Plan"');
      });
    }
  });
}

describe("an outside turn while it runs", () => {
  const turn: WireChatTurn = {
    id: "t1", source: "outside", agent: { kind: "codex" }, startedAt: 1, usage: { mark: "missing" },
    parts: [
      { type: "message", id: "u", role: "user", text: "go", final: true },
      { type: "reasoning", id: "r", preview: "Look first", text: "Look first", afterTools: 0 },
      { type: "step", id: "s1", kind: "command", tool: "exec_command", target: "ls", state: "done", input: { command: "ls" }, output: "a\n" },
      { type: "step", id: "s2", kind: "command", tool: "exec_command", target: "npm test", state: "running", input: { command: "npm test" }, output: "running" },
      { type: "plan", id: "p", origin: "todo", steps: [{ text: "Look", state: "done" }, { text: "Test", state: "running" }] },
    ],
  };

  it("groups the steps with the live step line, and nothing folds", () => {
    const html = draw([turn], true);
    expect(count(html, 'data-timeline="group"')).toBe(1);
    expect(html).toContain("tl-live");
    expect(html).toContain("npm test");
    expect(html).not.toContain('data-timeline="fold"');
  });

  it("without streaming, a turn with no end is not running", () => {
    const view = outsideTurnView([turn], false, timelineStepTitle);
    expect(view.turns[0]!.running).toBe(false);
  });

  it("a stopped and a failed turn show their end notice", () => {
    const stopped = draw([{ ...turn, end: { state: "stopped", by: "user" }, endedAt: 5000 }]);
    expect(stopped).toContain("Turn stopped");
    const failed = draw([{ ...turn, end: { state: "failed", message: "Rate limit reached.", retry: "later", chatUsable: true }, endedAt: 5000 }]);
    expect(failed).toContain("Rate limit reached.");
    expect(failed).toContain("You can keep using this chat");
  });

  it("the plan is the same timeline plan a Core turn gets", () => {
    const view = outsideTurnView([{ ...turn, end: { state: "done" }, endedAt: 4000 }], false, timelineStepTitle);
    const plan = timelinePlan(view.items, false, { absorbed: new Set(), keep: () => false, turns: view.turns });
    const fold = [...plan.blockAt.values()][0]!;
    expect(fold.kind).toBe("fold");
    expect(fold.steps.map(step => step.kind)).toEqual(["reasoning", "tool", "tool"]);
    expect(plan.cardsBefore.size).toBe(1);
  });
});

describe("the outside-turn store", () => {
  const head = { id: "t1", source: "outside" as const, agent: { kind: "codex" }, startedAt: 1, usage: { mark: "missing" as const } };
  const event = (order: string[], parts: WireChatTurn["parts"]): IpcEvent => ({ kind: "outside-turn", sessionId: "oa-1", turn: head, order, parts });

  it("replaces parts by id and keeps the ones not sent again", () => {
    let state: OutsideTurnsState = {};
    state = reduceOutsideTurns(state, event(["u", "m"], [
      { type: "message", id: "u", role: "user", text: "hi", final: true },
      { type: "message", id: "m", role: "agent", text: "Hel", final: false },
    ]));
    state = reduceOutsideTurns(state, event(["u", "m"], [{ type: "message", id: "m", role: "agent", text: "Hello", final: true }]));
    const [turn] = wireTurnsOf(state["oa-1"]);
    expect(turn!.parts).toEqual([
      { type: "message", id: "u", role: "user", text: "hi", final: true },
      { type: "message", id: "m", role: "agent", text: "Hello", final: true },
    ]);
  });

  it("a loaded record never overwrites a turn that arrived live", () => {
    let state: OutsideTurnsState = reduceOutsideTurns({}, event(["u"], [{ type: "message", id: "u", role: "user", text: "live", final: true }]));
    state = mergeLoadedTurns(state, "oa-1", [
      { ...head, id: "t0", parts: [{ type: "message", id: "x", role: "user", text: "older", final: true }] },
      { ...head, parts: [{ type: "message", id: "u", role: "user", text: "stale", final: true }] },
    ]);
    const turns = wireTurnsOf(state["oa-1"]);
    expect(turns.map(turn => turn.id)).toEqual(["t0", "t1"]);
    expect(turns[1]!.parts[0]).toMatchObject({ text: "live" });
  });

  it("a turn answered with a plan, changes or a made picture is answered; one with nothing is not", () => {
    const user = { type: "message" as const, id: "user-cm1", role: "user" as const, text: "Plan it", final: true };
    const ended = (parts: WireChatTurn["parts"]) => outsideTurnView([{ ...head, end: { state: "done" }, parts: [user, ...parts] }], false, timelineStepTitle);
    // Codex's Plan preset answers with its plan and no message (measured 2026-11-18): no "ended with no answer" and Retry.
    expect(outsideUnansweredUser(ended([{ type: "plan", id: "plan-1", origin: "plan", steps: [{ text: "Write moon to plan.txt", state: "pending" }] }]))).toBeUndefined();
    expect(outsideUnansweredUser(ended([{ type: "changes", id: "c", files: [{ path: "/work/a.txt", op: "write", added: 1, removed: 0 }] } as unknown as WireChatTurn["parts"][number]]))).toBeUndefined();
    expect(outsideUnansweredUser(ended([{ type: "media", id: "m", origin: "made", paths: ["/work/a.png"] }]))).toBeUndefined();
    expect(outsideUnansweredUser(ended([{ type: "message", id: "a", role: "agent", text: "Done.", final: true }]))).toBeUndefined();
    // Reading a picture is not an answer, nor is nothing at all.
    expect(outsideUnansweredUser(ended([{ type: "media", id: "o", origin: "opened", paths: ["/work/a.png"] }]))?.id).toBe("user-cm1");
    expect(outsideUnansweredUser(ended([]))?.id).toBe("user-cm1");
  });

  it("a call the person said no to reads as theirs, naming the action in words, never the tool's id", () => {
    const user = { type: "message" as const, id: "user-cm1", role: "user" as const, text: "Hire a poet, then clean up", final: true };
    const html = draw([{ ...head, agent: { kind: "claude-code" }, end: { state: "done" }, parts: [user,
      { type: "step", id: "s1", kind: "other", tool: "mcp.agenc_market.market_hire", state: "denied", input: { service: "poems" } },
      { type: "step", id: "s2", kind: "command", tool: "Bash", target: "rm -rf build", state: "denied" },
      { type: "message", id: "a1", role: "agent", text: "I left both alone.", final: true }] }]);
    // The chat look words a denial the same way for Core and outside agents.
    expect(html).toContain("You denied using market hire<");
    expect(html).toContain("You denied running rm -rf build<");
    expect(html).not.toContain("mcp.agenc_market");
    expect(html).not.toContain("market_hire");
  });

  it("an unknown part kind is left out of the view, never a failure", () => {
    const odd = { type: "hologram", id: "h" } as unknown as WireChatTurn["parts"][number];
    const view = outsideTurnView([{ ...head, end: { state: "done" }, parts: [{ type: "message", id: "u", role: "user", text: "hi", final: true }, odd] }], false, timelineStepTitle);
    expect(view.items.map(item => item.kind)).toEqual(["user", "turn-result"]);
  });
});
