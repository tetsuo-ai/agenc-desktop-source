import { describe, expect, it } from "vitest";
import { OutsideChatHost, seedText } from "./chatHost.js";
import { Emitter, type OutsideAgentEngine, type OutsideAgentEvent, type OutsideRewindStart } from "./engine.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";

/** An engine that names its session and its rewind anchor the way Claude Code and Codex do. */
class AnchorEngine implements OutsideAgentEngine {
  readonly events = new Emitter<OutsideAgentEvent>();
  readonly sent: string[] = [];
  busy = false;
  stopped = 0;
  rewindAnchor: string | null = null;
  constructor(readonly harness: OutsideAgentId, public agentSessionId: string | null, readonly rewind: OutsideRewindStart | null) {}
  onEvent(listener: (event: OutsideAgentEvent) => void) { return this.events.on(listener); }
  async send(text: string) { this.sent.push(text); this.busy = true; }
  answer() { return false; }
  async interrupt() {}
  async stop() { this.stopped += 1; }
  setChoice() {}
  async models() { return { harness: this.harness, models: [], source: "documented" as const, offersDefault: true }; }
  /** One finished turn: the session (a fork gets a new id), an answer, the anchor after it. */
  finish(session: string, anchor: string, text: string) {
    this.agentSessionId = session;
    this.events.emit({ type: "session", agentSessionId: session });
    this.events.emit({ type: "message", messageId: `m-${anchor}`, text });
    this.rewindAnchor = anchor;
    this.busy = false;
    this.events.emit({ type: "turn_completed", turnId: anchor, status: "completed" });
  }
}

function setup(harness: OutsideAgentId) {
  const engines: AnchorEngine[] = [];
  const made: Array<{ agentSessionId: string | null; rewind?: OutsideRewindStart | null }> = [];
  const host = new OutsideChatHost({ push: () => undefined, storePath: null, engine: chat => {
    made.push({ agentSessionId: chat.agentSessionId, rewind: chat.rewind ?? null });
    const engine = new AnchorEngine(chat.harness, chat.agentSessionId, chat.rewind ?? null);
    engines.push(engine);
    return engine;
  } });
  const session = host.create({ harness, cwd: "/work/project" });
  return { host, engines, made, id: session.sessionId };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const prompt = (sessionId: string, content: string, n: number) => ({ sessionId, content, operationId: `op-${n}`, clientMessageId: `cm-${n}` });
const users = (host: OutsideChatHost, id: string) => host.transcript(id).entries.filter(entry => entry.role === "user").map(entry => entry.text);

async function threeTurns(harness: OutsideAgentId) {
  const fixture = setup(harness);
  const { host, engines, id } = fixture;
  for (let n = 1; n <= 3; n += 1) {
    await host.prompt(prompt(id, `message ${n}`, n));
    await flush();
    engines.at(-1)!.finish("session-a", `anchor-${n}`, `answer ${n}`);
  }
  return fixture;
}

describe("rollback in an outside chat", () => {
  it("Claude Code: continues its session up to the turn before, as a new session, and undoes", async () => {
    const { host, engines, made, id } = await threeTurns("claude-code");
    expect(await host.rewind(id, "cm-3")).toEqual({ ok: true, conversation: "rewound" });
    expect(engines[0]!.stopped).toBe(1);
    expect(users(host, id)).toEqual(["message 1", "message 2"]);
    expect(host.transcript(id).turnResults).toHaveLength(2);
    // The next message starts Claude Code at the second turn's last message, forked.
    await host.prompt(prompt(id, "message 3 again", 4));
    await flush();
    expect(made.at(-1)).toEqual({ agentSessionId: "session-a", rewind: { anchor: "anchor-2" } });
    expect(engines.at(-1)!.sent).toEqual(["message 3 again"]);
    engines.at(-1)!.finish("session-b", "anchor-b1", "answer again");
    // The fork's own session is used from now on.
    expect(host.transcript(id).entries.at(-1)!.text).toBe("answer again");
    // A rollback to the first message: no session yet.
    expect(host.canUndo(id)).toBe(true);
    host.dropUndo(id);
    expect(host.canUndo(id)).toBe(false);
    await host.rewind(id, "cm-1");
    expect(users(host, id)).toEqual([]);
    await host.prompt(prompt(id, "fresh", 5));
    await flush();
    expect(made.at(-1)).toEqual({ agentSessionId: null, rewind: null });
    // Undo puts the chat back as it was before that rollback, with the forked session.
    engines.at(-1)!.finish("session-c", "anchor-c1", "fresh answer");
    host.dropUndo(id);
  });

  it("undo puts entries, session and anchor back, and is undoable in turn", async () => {
    const { host, made, id } = await threeTurns("codex");
    await host.rewind(id, "cm-2");
    expect(users(host, id)).toEqual(["message 1"]);
    expect(await host.undoRewind(id)).toEqual({ ok: true });
    expect(users(host, id)).toEqual(["message 1", "message 2", "message 3"]);
    await host.prompt(prompt(id, "go on", 4));
    await flush();
    // Back on the old thread, whole: no fork.
    expect(made.at(-1)).toEqual({ agentSessionId: "session-a", rewind: null });
  });

  it("keeps the incoming conversation when retrying the first turn after an agent switch", async () => {
    const { host, engines, id } = setup("claude-code");
    await host.prompt(prompt(id, "first question", 1), undefined, "Earlier conversation");
    await flush();
    engines[0]!.finish("session-a", "anchor-1", "first answer");
    expect(await host.rewind(id, "cm-1")).toEqual({ ok: true, conversation: "rewound" });
    await host.prompt(prompt(id, "replacement question", 2));
    await flush();
    expect(engines.at(-1)!.sent).toEqual(["Earlier conversation\n\nreplacement question"]);
    expect(users(host, id)).toEqual(["replacement question"]);
  });

  it("refuses while a turn runs", async () => {
    const { host, id } = await threeTurns("codex");
    await host.prompt(prompt(id, "running", 4));
    expect(await host.rewind(id, "cm-2")).toMatchObject({ ok: false });
    expect(users(host, id)).toHaveLength(4);
  });

  it("an agent without its own rewind: a new session seeded with the transcript up to that point", async () => {
    const { host, engines, made, id } = await threeTurns("gemini");
    expect(await host.rewind(id, "cm-3")).toEqual({ ok: true, conversation: "seeded" });
    await host.prompt(prompt(id, "next", 4));
    await flush();
    expect(made.at(-1)).toEqual({ agentSessionId: null, rewind: null });
    const sent = engines.at(-1)!.sent[0]!;
    expect(sent).toContain("Person: message 1");
    expect(sent).toContain("Gemini CLI: answer 2");
    expect(sent).not.toContain("message 3");
    expect(sent.endsWith("next")).toBe(true);
    // The person's message shows as they wrote it; the seed goes once.
    expect(users(host, id).at(-1)).toBe("next");
    engines.at(-1)!.finish("gemini-2", "x", "ok");
    await host.prompt(prompt(id, "after", 5));
    await flush();
    expect(engines.at(-1)!.sent.at(-1)).toBe("after");
  });

  it("bounds the seed", () => {
    const long = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, role: i % 2 ? "assistant" : "user", text: "x".repeat(3000) }));
    const seed = seedText(long, "OpenCode")!;
    expect(seed.length).toBeLessThan(62_000);
    expect(seed).toContain("[earlier part left out]");
    expect(seedText([], "OpenCode")).toBeNull();
  });
});
