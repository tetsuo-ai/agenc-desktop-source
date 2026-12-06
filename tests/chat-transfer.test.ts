import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ChatTransfers, HANDOVER_FALLBACK_TOKENS, coreContextWindow, estimateTokens, handoverBudget, handoverContext, transferContext,
} from "../src/main/chatTransfer.js";
import type { ChatSegment } from "../src/shared/chatTransfer.js";
import type { UsageInfo } from "../src/shared/types.js";

it("continues across engines and restarts with the original messages and timeline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chat-transfer-"));
  const store = new ChatTransfers(dir);
  const snapshot = { sessionId: "core", schemaVersion: 2 as const,
    entries: [{ id: "first", role: "user", text: "Remember the rosemary." }, { id: "reply", role: "assistant", text: "Saved." }],
    generatedMedia: [{ turnId: "turn", paths: ["/project/garden.png"] }] };
  try {
    await store.copy("claude", { snapshot });
    const reopened = new ChatTransfers(dir);
    expect(await reopened.read("claude")).toEqual([{ snapshot }]);
    await reopened.copy("codex", { snapshot: { sessionId: "claude", schemaVersion: 2, entries: [{ id: "another", role: "user", text: "Continue." }] } });
    const context = transferContext(await reopened.read("codex"));
    expect(context).toContain("Remember the rosemary.");
    expect(context).toContain("Continue.");
    await expect(store.copy("claude", { snapshot })).rejects.toMatchObject({ code: "EEXIST" });
    await expect(store.copy("partial", { snapshot: { ...snapshot, truncated: true } })).rejects.toThrow("full, idle conversation");
    expect(await store.read("partial")).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

interface Message { readonly role: string; readonly text: string }

const HEADER = "Earlier messages in this conversation:";
/** What every switch sent before the budget: all earlier messages as one JSON list. */
const unbudgeted = (messages: readonly Message[]) => `${HEADER}\n${JSON.stringify(messages)}`;
const segment = (sessionId: string, messages: readonly Message[]): ChatSegment => ({
  snapshot: { schemaVersion: 2, sessionId, entries: messages.map((message, index) => ({ id: `${sessionId}-${index}`, ...message })) },
});

/** The handed-over context, read back: the note line when there is one, and the list. */
function read(context: string | undefined): { note: string | null; list: Message[] } {
  const lines = context!.split("\n");
  expect(lines[0]).toBe(HEADER);
  expect(lines.length === 2 || lines.length === 3).toBe(true);
  return { note: lines.length === 3 ? lines[1]! : null, list: JSON.parse(lines.at(-1)!) as Message[] };
}

/** A small deterministic random source. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Words of a coding chat, with the characters JSON escapes and text that is more than one byte a character. */
const WORDS = ["the", "cart", "total", "rounds", "down", "tests", "pass", "file", "café", "naïve", "“quoted”", "漢字", "🙂", "C:\\path",
  "\"x\"", "\n", "\t", "```ts\nconst total = 1;\n```"];
function prose(next: () => number, length: number): string {
  let out = "";
  while (out.length < length) out += WORDS[Math.floor(next() * WORDS.length)] + " ";
  return out;
}

/** The person's goal first, then turns of a long chat: answers of a few thousand characters, shorter messages. */
function longChat(turns: number, seed = 7): Message[] {
  const next = random(seed);
  const messages: Message[] = [{ role: "user", text: `GOAL: build the shop's cart service with tests. ${prose(next, 600)}` }];
  for (let turn = 1; turn <= turns; turn += 1) {
    messages.push({ role: "assistant", text: `answer ${turn}: ${prose(next, 2_000 + next() * 10_000)}` });
    messages.push({ role: "user", text: `message ${turn + 1}: ${prose(next, 50 + next() * 800)}` });
  }
  messages.push({ role: "assistant", text: `LATEST answer: ${prose(next, 3_000)}` });
  return messages;
}

describe("the handover budget", () => {
  it("is a quarter of the new model's window up to 64k tokens, and a fixed 32k tokens when the window is unknown", () => {
    expect(handoverBudget(200_000)).toBe(50_000);
    // Capped at 64k tokens whatever the window.
    expect(handoverBudget(1_000_000)).toBe(64_000);
    expect(handoverBudget(258_400)).toBe(64_000);
    for (const unknown of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(handoverBudget(unknown)).toBe(HANDOVER_FALLBACK_TOKENS);
    }
    expect(HANDOVER_FALLBACK_TOKENS).toBe(32_000);
    // A tiny window still leaves room for the first message and the note.
    expect(handoverBudget(2_000)).toBe(1_000);
  });

  it("counts tokens as UTF-8 bytes / 4: ASCII is characters / 4, other scripts count more", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("漢字漢字")).toBe(3);
    expect(estimateTokens("🙂🙂")).toBe(2);
  });

  it("sends a history that fits exactly as before, byte for byte, whatever the window", () => {
    const messages = [
      { role: "user", text: "Remember the rosemary.\nAnd the \"thyme\" \\ sage." },
      { role: "assistant", text: "Saved. 漢字 🙂" },
      { role: "user", text: "Continue." },
    ];
    const history = [segment("core", [...messages.slice(0, 2), { role: "tool", text: "ls" }, { role: "assistant", text: "  " }]),
      segment("claude", messages.slice(2))];
    for (const window of [undefined, null, 200_000, 1_000_000]) expect(transferContext(history, window)).toBe(unbudgeted(messages));
    expect(transferContext([segment("core", [{ role: "tool", text: "ls" }])], 200_000)).toBeUndefined();
    expect(transferContext([], 200_000)).toBeUndefined();
  });

  it("hands over an outside agent's proposed plan as its words after the person's message, and leaves checklists out", () => {
    const turn = (id: string, parts: NonNullable<ChatSegment["outsideTurns"]>[number]["parts"]) =>
      ({ id, source: "outside" as const, agent: { kind: "codex" }, startedAt: 1, usage: { mark: "missing" as const }, end: { state: "done" as const }, parts });
    const codex: ChatSegment = {
      snapshot: { schemaVersion: 2, sessionId: "oa-codex", entries: [
        { id: "u1", role: "user", text: "Plan it, ask me sun or moon first.", turnId: "t1" },
        { id: "u2", role: "user", text: "Now list the files.", turnId: "t2" },
        { id: "a2", role: "assistant", text: "Four files.", turnId: "t2" },
      ] },
      outsideTurns: [
        // Codex's Plan preset: a question, then the plan alone, no message (measured 2026-11-18).
        turn("t1", [{ type: "plan", id: "plan-1", origin: "plan", steps: [{ text: "Write moon to plan.txt.", state: "pending" }] }]),
        turn("t2", [{ type: "plan", id: "todo", origin: "todo", steps: [{ text: "List", state: "done" }] }]),
      ],
    };
    expect(read(transferContext([codex])).list).toEqual([
      { role: "user", text: "Plan it, ask me sun or moon first." },
      { role: "assistant", text: "Plan:\n- Write moon to plan.txt." },
      { role: "user", text: "Now list the files." },
      { role: "assistant", text: "Four files." },
    ]);
  });

  it("keeps the first message and the newest that fit, whole and in order, and says how many were left out", () => {
    const messages = longChat(200);
    expect(estimateTokens(unbudgeted(messages))).toBeGreaterThan(400_000);
    const cases = [[200_000, 50_000], [1_000_000, 64_000], [null, 32_000]] as const;
    const kept: number[] = [];
    for (const [window, budget] of cases) {
      // Three segments: one engine after another.
      const context = transferContext([segment("core", messages.slice(0, 100)), segment("claude", messages.slice(100, 301)),
        segment("codex", messages.slice(301))], window)!;
      const tokens = estimateTokens(context);
      expect(tokens).toBeLessThanOrEqual(budget);
      // Whole messages up to the last that fit: no more than about one answer of the budget is unused.
      expect(tokens).toBeGreaterThan(budget * 0.85);
      const { note, list } = read(context);
      const newest = list.slice(1);
      expect(list[0]).toEqual(messages[0]);
      expect(newest).toEqual(messages.slice(messages.length - newest.length));
      expect(newest.at(-1)!.text).toMatch(/^LATEST answer/);
      expect(note).toBe(`${messages.length - list.length} earlier messages left out after the first message.`);
      kept.push(list.length);
    }
    // More of the conversation goes to a bigger window.
    // A 1M window keeps more than 200k, up to the 64k-token cap.
    expect(kept[1]).toBeGreaterThan(kept[0]!);
    expect(kept[0]).toBeGreaterThan(kept[2]!);
  });

  it("shortens the newest message when not even it fits whole, keeping its start and end around a marker", () => {
    const next = random(11);
    const newest = { role: "assistant", text: `START ${prose(next, 400_000)} END` };
    const messages = [{ role: "user", text: "GOAL: read the log." }, { role: "assistant", text: "Send it." },
      { role: "user", text: "Here." }, newest];
    const context = transferContext([segment("core", messages)], 200_000)!;
    expect(estimateTokens(context)).toBeLessThanOrEqual(50_000);
    expect(estimateTokens(context)).toBeGreaterThan(49_000);
    const { note, list } = read(context);
    expect(note).toBe("2 earlier messages left out after the first message.");
    expect(list[0]).toEqual(messages[0]);
    expect(list).toHaveLength(2);
    const marker = /\n\n\[\.\.\. (\d+) characters left out \.\.\.\]\n\n/.exec(list[1]!.text)!;
    const [start, end] = [list[1]!.text.slice(0, marker.index), list[1]!.text.slice(marker.index + marker[0].length)];
    expect(start.startsWith("START ")).toBe(true);
    expect(end.endsWith(" END")).toBe(true);
    expect(newest.text.startsWith(start) && newest.text.endsWith(end)).toBe(true);
    expect(start.length + Number(marker[1]) + end.length).toBe(newest.text.length);
  });

  it("never splits a character when it shortens a message", () => {
    const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
    const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;
    for (const [n, text] of ["🙂".repeat(90_000), `x${"🙂\ud800漢\udc00\"".repeat(30_000)}`, `${"é🙂".repeat(50_000)}\ud83d`].entries()) {
      const messages = [{ role: "user", text: "GOAL" }, { role: "assistant", text }];
      for (const window of [8_000 + n, 100_000 + n]) {
        const context = transferContext([segment("core", messages)], window)!;
        expect(estimateTokens(context)).toBeLessThanOrEqual(handoverBudget(window));
        const shortened = read(context).list[1]!.text;
        const marker = /\n\n\[\.\.\. (\d+) characters left out \.\.\.\]\n\n/.exec(shortened)!;
        const head = shortened.slice(0, marker.index);
        const tail = shortened.slice(marker.index + marker[0].length);
        expect(head).toBe(text.slice(0, head.length));
        expect(tail).toBe(text.slice(text.length - tail.length));
        expect(head.length + Number(marker[1]) + tail.length).toBe(text.length);
        // A pair is never cut: not after the start, not before the end.
        expect(isHigh(text.charCodeAt(head.length - 1)) && isLow(text.charCodeAt(head.length))).toBe(false);
        const cut = text.length - tail.length;
        expect(isHigh(text.charCodeAt(cut - 1)) && isLow(text.charCodeAt(cut))).toBe(false);
      }
    }
  });

  it("shortens the first message when it alone is over half the room, and keeps the newest whole", () => {
    const next = random(12);
    const first = { role: "user", text: `GOAL: ${prose(next, 300_000)} DO THIS LAST` };
    const rest = longChat(30, 13).slice(1);
    const messages = [first, ...rest];
    const context = transferContext([segment("core", messages)], 200_000)!;
    expect(estimateTokens(context)).toBeLessThanOrEqual(50_000);
    const { note, list } = read(context);
    const newest = list.slice(1);
    expect(newest.length).toBeGreaterThan(0);
    expect(newest).toEqual(messages.slice(messages.length - newest.length));
    expect(note).toBe(`${messages.length - list.length} earlier messages left out after the first message.`);
    // Only the first message is shortened, and it takes what the newest leave: at least half.
    expect(list[0]!.text).toMatch(/^GOAL: /);
    expect(list[0]!.text).toMatch(/DO THIS LAST$/);
    expect(list[0]!.text).toMatch(/\[\.\.\. \d+ characters left out \.\.\.\]/);
    expect(estimateTokens(JSON.stringify(list[0]))).toBeGreaterThan(24_000);
  });

  it("with no message from the person, keeps the newest that fit", () => {
    const messages = longChat(40, 21).map(message => ({ role: "assistant", text: message.text }));
    const { note, list } = read(transferContext([segment("codex", messages)], 100_000));
    expect(list.length).toBeGreaterThan(1);
    expect(list).toEqual(messages.slice(messages.length - list.length));
    expect(note).toBe(`${messages.length - list.length} earlier messages left out.`);
  });

  it("says nothing was left out when only the first message had to be shortened", () => {
    const next = random(22);
    const messages = [{ role: "user", text: `GOAL: ${prose(next, 200_000)}` }, { role: "assistant", text: "Read it." }];
    const context = transferContext([segment("core", messages)], 100_000)!;
    expect(estimateTokens(context)).toBeLessThanOrEqual(25_000);
    const { note, list } = read(context);
    expect(note).toBeNull();
    expect(list[1]).toEqual(messages[1]);
    expect(list[0]!.text).toMatch(/^GOAL: [^]*\[\.\.\. \d+ characters left out \.\.\.\]/);
  });

  it("stays within the budget for any mix of sizes and characters, and shortens at most one message", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const next = random(seed);
      const count = 1 + Math.floor(next() * 80);
      // Some chats hold only the agent's words (turns it started on its own).
      const agentOnly = next() < 0.1;
      const messages: Message[] = Array.from({ length: count }, (_, index) => {
        const big = next() < 0.08;
        const length = big ? 20_000 + next() * 300_000 : next() * 6_000;
        // Lone surrogates and control characters, which JSON writes as escapes.
        const odd = next() < 0.2 ? "\u0001\ud800\u2028\udc00" : "";
        const role = agentOnly || (index === 0 && next() < 0.2) || index % 2 ? "assistant" : "user";
        return { role, text: `#${index}# ${odd}${prose(next, length)}` };
      });
      const window = next() < 0.2 ? null : Math.floor(8_000 + next() * 1_200_000);
      const budget = handoverBudget(window);
      const context = transferContext([segment("core", messages)], window)!;
      expect(estimateTokens(context), `seed ${seed}`).toBeLessThanOrEqual(budget);
      if (estimateTokens(unbudgeted(messages)) <= budget) { expect(context).toBe(unbudgeted(messages)); continue; }
      const { note, list } = read(context);
      const at = list.map(message => Number(/^#(\d+)#/.exec(message.text)?.[1] ?? Number.NaN));
      // In order, the first message first, the rest the newest in a row.
      for (let index = 1; index < at.length; index += 1) expect(at[index]!).toBeGreaterThan(at[index - 1]!);
      const firstAt = messages.findIndex(message => message.role === "user");
      const newest = firstAt >= 0 && at[0] === firstAt ? at.slice(1) : at;
      expect(newest).toEqual(Array.from({ length: newest.length }, (_, index) => count - newest.length + index));
      expect(list.filter((message, index) => message.text !== messages[at[index]!]!.text).length, `seed ${seed}`).toBeLessThanOrEqual(1);
      const missing = count - list.length;
      if (missing === 0) expect(note).toBeNull();
      else expect(note).toMatch(new RegExp(`^${missing} earlier messages? left out( after the first message)?\\.$`));
    }
  });
});

describe("the window of the new engine's model", () => {
  const breakdown = { windowTokens: 0, messageTokens: 0, systemPromptTokens: 0, systemToolTokens: 0, systemToolCount: 0,
    mcpToolTokens: 0, mcpToolCount: 0, deferredToolTokens: 0, deferredToolCount: 0, memoryFileTokens: 0, memoryFileCount: 0 };
  const usage = (contextBreakdown?: Partial<NonNullable<UsageInfo["contextBreakdown"]>>): UsageInfo => ({ inputTokens: 0, outputTokens: 0,
    totalTokens: 0, costUsd: 0, ...(contextBreakdown ? { contextBreakdown: { ...breakdown, ...contextBreakdown } } : {}) });

  it("Core: the effective window Core reports for the session, else the model's window, else unknown", async () => {
    expect(await coreContextWindow(async () => usage({ windowTokens: 200_000, effectiveWindowTokens: 190_000 }))).toBe(190_000);
    expect(await coreContextWindow(async () => usage({ windowTokens: 1_000_000 }))).toBe(1_000_000);
    expect(await coreContextWindow(async () => usage({ windowTokens: 0 }))).toBeNull();
    expect(await coreContextWindow(async () => usage())).toBeNull();
    expect(await coreContextWindow(async () => null)).toBeNull();
    expect(await coreContextWindow(async () => { throw new Error("daemon offline"); })).toBeNull();
    // A slow answer does not hold the message.
    expect(await coreContextWindow(() => new Promise(() => {}), 10)).toBeNull();
  });

  it("is asked only when there is a history, and an unknown or failed answer falls back", async () => {
    const dir = await mkdtemp(join(tmpdir(), "chat-transfer-"));
    try {
      const store = new ChatTransfers(dir);
      let asked = 0;
      const window = async () => { asked += 1; return 200_000; };
      expect(await handoverContext(store, "new-chat", window)).toBeUndefined();
      expect(asked).toBe(0);
      const messages = longChat(60);
      await store.copy("next", segment("core", messages));
      expect(estimateTokens((await handoverContext(store, "next", window))!)).toBeLessThanOrEqual(50_000);
      expect(asked).toBe(1);
      const failed = await handoverContext(store, "next", async () => { throw new Error("no answer"); });
      expect(estimateTokens(failed!)).toBeLessThanOrEqual(HANDOVER_FALLBACK_TOKENS);
      expect(estimateTokens(failed!)).toBeGreaterThan(HANDOVER_FALLBACK_TOKENS * 0.85);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
