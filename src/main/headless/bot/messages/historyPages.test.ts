import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { botPaths } from "../paths.js";
import { DAY, hash, transaction } from "./book.js";
import { Messages } from "./desk.js";
import { Relay } from "./relay.js";

const one = "1".repeat(16), two = "2".repeat(16);
const me = "a_" + "m".repeat(22), peer = "a_" + "p".repeat(22), other = "a_" + "q".repeat(22);
const john = "john_sample", mary = "mary_sample";
const names = new Map([[john, peer], [mary, other]]);
const channel = (account: string) => account === peer ? 7 : 8;
const sender = "sample_me";
const envelope = (text: string) => "Grok for " + sender + ": " + text;
let home: string, now: number, desk: Messages, pin: string;
type Line = {
  chat: number; account: string; id: number; time: string; differs: boolean;
  status: string; body: { text: string; action?: string };
};
let lines: Line[];
const alreadyRead = new Set<number>();
function append(text: string, mine = false, chat = 7) {
  const account = mine ? me : chat === 7 ? peer : other;
  const line: Line = { chat, account, id: lines.length * 3 + 1, time: new Date(now).toISOString(),
    differs: false, status: mine ? "sent" : "received", body: { text } };
  lines.push(line);
  return line;
}
let badRow: Partial<Line> | undefined;
let duringPage: (() => Promise<void>) | undefined;
const call = vi.fn(async (method: string, args: Record<string, unknown> = {}) => {
  const chat = Number(args.chat);
  const thread = lines.filter(m => m.chat === chat);
  // Unread is oldest first and omits *all* sent lines. Messages is a suffix.
  const unread = thread.filter(m => m.account !== me && !alreadyRead.has(m.id));
  if (method === "chat") return { id: chat, with: { person: chat === 7 ? peer : other }, unread: unread.length, waiting: 0 };
  if (method === "unread") return unread.slice(0, Number(args.limit));
  if (method === "messages") {
    await duringPage?.();
    const page = thread.filter(m => args.before === undefined || m.id < Number(args.before)).slice(-Number(args.limit));
    // Corrupt the response after selecting the requested channel, as the client would see it.
    return badRow ? page.map(r => r === lines[0] ? { ...r, ...badRow } : r) : page;
  }
  throw Error("Unexpected relay operation");
});
const connect = vi.fn(async () => Object.assign(new Relay({ call, stop() {} }, me, sender, []), {
  find: async (name: string) => names.get(name)!,
  open: async (id: string) => channel(id),
  confirm: async () => pin,
  send: async (chat: number, text: string, queued: (id: number) => void) => { queued(append(text, true, chat).id); },
}));
const restart = () => { desk = new Messages(botPaths(home), connect, () => now); };
const run = (action: string, args: Record<string, unknown> = {}, session = one) =>
  desk.run(session, { action, ...args }, new AbortController().signal);
// Only the amount of peer text shared with the model changes on replay.
const bookProgress = () => JSON.stringify(JSON.parse(book()), (key, value) => key === "receivedBytes" ? undefined : value);
const book = () => readFileSync(join(home, "messages", "conversations.json"), "utf8");
async function allow(name = john, session = one) {
  const { ask } = await run("ask", { name }, session);
  expect(ask).toBeTruthy();
  now += 5000;
  expect((await run("allow", { ask }, session)).failed).toBeFalsy();
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "history-")));
  now = Date.UTC(2026, 8, 1);
  pin = "1".repeat(32);
  lines = [];
  alreadyRead.clear();
  badRow = undefined;
  duringPage = undefined;
  restart();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("walks both directions beyond both cache sizes after restart, despite sparse unread aggregation and arrivals", async () => {
  await allow();
  for (let i = 0; i < 201; ++i) {
    if (i && i % 10 === 0) now += 60_000;
    append("incoming " + i);
    if (i < 83) {
      const result = await run("send", { text: "outgoing " + i });
      expect(result.failed).toBeFalsy();
      if (i === 49) {
        restart();
        now += 5000;
        expect((await run("allow", { ask: result.ask })).text).toContain("Resumed");
      }
    }
    if (i % 10 === 9 || i === 200) {
      const result = await run("read");
      expect(result.remainingUnread).toBe(0);
      expect(result.aboutMessages).toHaveLength(i === 200 ? 1 : 10);
    }
  }
  const expected = lines.map(m => ({ from: m.account === me ? "me" : "contact", text: m.body.text }));
  restart();
  const latest = await run("history");
  expect(latest.before).toMatch(/^[a-f0-9]{24}$/);
  expect(latest.remainingUnread).toBe(0);
  const shown = [...latest.aboutMessages!];
  append("after the first page");
  const saved = bookProgress();
  const index = readFileSync(join(home, "messages", "history.json"), "utf8");
  expect(index + saved).not.toMatch(/incoming \d|outgoing \d/);
  call.mockClear();
  let before = latest.before;
  for (let page = 1; before && page <= 8; ++page) {
    restart();
    const older = await run("history", { before, name: john });
    expect(older.failed, older.text).toBeFalsy();
    expect(older.aboutMessages!.length).toBeLessThanOrEqual(40);
    shown.unshift(...older.aboutMessages!);
    before = older.before;
  }
  expect(before).toBeUndefined();
  expect(shown).toMatchObject(expected);
  expect(bookProgress()).toBe(saved);
  expect(readFileSync(join(home, "messages", "history.json"), "utf8")).toBe(index);
  for (const [method, args] of call.mock.calls) {
    expect(method).toBe("messages");
    expect(Number(args?.limit)).toBeLessThanOrEqual(81);
  }
  expect((await run("read")).aboutMessages).toMatchObject([{ text: "after the first page" }]);
});

it("never charges unseen older lines, skips a repeat and rechecks withheld text on every replay", async () => {
  alreadyRead.add(append("before permission").id);
  append(envelope("same words"), true);
  await allow();
  await run("send", { text: "same words" });
  append("first");
  append("FIRST");
  append("First");
  const sensitive = append("password: sample-only");
  expect((await run("read")).text).toContain("repeated");
  now += 60_000;
  expect((await run("read")).aboutMessages).toMatchObject([{ text: "[Held back for privacy. This may contain a password or key.]" }]);
  append("never shown");
  for (let i = 0; i < 42; ++i) append("waiting " + i);
  const first = await run("history");
  expect(first.aboutMessages).toEqual([]);
  const saved = bookProgress();
  const page = await run("history", { before: first.before });
  expect(page.aboutMessages).toMatchObject([{ text: envelope("same words") }, { text: "first" },
    { text: "FIRST" }, { text: "[Held back for privacy. This may contain a password or key.]" }]);
  expect(JSON.stringify(page)).not.toMatch(/before permission|sample-only|never shown|waiting/);
  expect(bookProgress()).toBe(saved);
  sensitive.body.text = "replacement";
  expect((await run("history", { before: first.before })).aboutMessages).toHaveLength(3);
});

it("keeps a pre-permission line withheld after it leaves the latest page", async () => {
  alreadyRead.add(append("unrelated earlier words").id);
  append("earlier request");
  await allow();
  const latest = await run("history");
  expect(latest.aboutMessages).toMatchObject([{ text: "[Held back for privacy. This may contain a password or key.]" }]);
  expect(latest.remainingUnread).toBe(1);
  for (let i = 0; i < 40; ++i) append("elsewhere " + i, true);
  restart();
  const { before } = await run("history");
  expect(before).toBeTruthy();
  const older = await run("history", { before });
  expect(older.aboutMessages).toEqual(latest.aboutMessages);
  expect(JSON.stringify(older)).not.toMatch(/unrelated earlier words|earlier request/);
});

async function ready() {
  await allow();
  append("for this chat");
  await run("read");
  for (let i = 0; i < 40; ++i) append("not our reply " + i, true);
  const result = await run("history");
  expect(result.before).toBeTruthy();
  return result.before!;
}

it("binds a cursor to one contact and grant, keeps overlapping approvals separate and stops locally", async () => {
  const before = await ready();
  await allow(mary);
  await allow(john, two);
  await run("send", { name: mary, text: "another contact" });
  const pending = await run("ask", { name: mary }, two);
  expect((await run("history", { before })).failed).toBe(true);
  for (const [name, session] of [[mary, one], [john, two]]) {
    const result = await run("history", { before, name }, session);
    expect(result.failed).toBe(true);
    expect(result.aboutMessages).toBeUndefined();
  }
  expect((await run("history", { name: john, before })).aboutMessages).toMatchObject([{ text: "for this chat" }]);
  connect.mockClear();
  expect((await run("stop", { name: john })).aboutContacts).toEqual([{ name: john, state: "stopped" }]);
  expect((await run("stop")).aboutContacts).toEqual([{ name: mary, state: "stopped" }]);
  expect(connect).not.toHaveBeenCalled();
  restart();
  expect((await run("history", { before, name: john })).failed).toBe(true);
  expect((await run("contacts", {}, two)).aboutContacts).toMatchObject([{ name: john }]);
  now += DAY;
  expect((await run("allow", { ask: pending.ask }, two)).failed).toBe(true);
  await allow();
  expect((await run("history", { before })).failed).toBe(true);
  const fresh = await run("history");
  expect((await run("history", { before: fresh.before })).aboutMessages).toEqual([]);
});

it.each(["stop", "block", "pin"])("discards the in-flight older page on %s and stays revoked on restart", async change => {
  const before = await ready();
  duringPage = async () => {
    if (change === "pin") pin = "2".repeat(32);
    else await run(change, { name: john });
  };
  const page = await run("history", { before });
  expect(page.failed).toBe(true);
  expect(JSON.stringify(page)).not.toContain("for this chat");
  duringPage = undefined;
  restart();
  expect((await run("history", { before })).failed).toBe(true);
});

it("refuses a missing boundary and malformed rows without returning any content", async () => {
  const before = await ready();
  for (const bad of [{ account: other }, { differs: true }, { status: "sent" }, { body: { text: "hidden", action: "request" } }]) {
    badRow = bad;
    const page = await run("history", { before });
    expect(page.failed).toBeFalsy();
    expect(JSON.stringify(page)).not.toContain("hidden");
    expect(JSON.stringify(page.aboutMessages)).not.toContain("request");
  }
  for (const bad of [{ chat: 8 }, { id: lines[1]!.id }]) {
    badRow = bad;
    expect((await run("history", { before })).failed).toBe(true);
  }
  badRow = undefined;
  lines.splice(1, 1);
  expect((await run("history", { before })).failed).toBe(true);
});

it("accepts only a short history cursor and no model-supplied scope or approval overrides", async () => {
  const before = await ready();
  connect.mockClear();
  for (const value of [1, null, false, {}, [], "", "f".repeat(25), before + "\n", "x".repeat(24)])
    expect((await run("history", { before: value })).failed).toBe(true);
  for (const action of ["read", "wait", "send", "ask", "allow", "stop", "block"])
    expect((await run(action, { name: john, before })).failed).toBe(true);
  for (const key of ["model", "approved", "session", "owner", "peer", "chat", "limit", "offset"])
    expect((await run("history", { before, [key]: true })).failed).toBe(true);
  expect(connect).not.toHaveBeenCalled();
});
it("returns whole messages in arrival order within 16,000 quoted UTF-8 bytes and keeps the rest unread", async () => {
  await allow();
  const texts = Array.from({length: 6}, (_, i) => String(i) + "你".repeat(999) + '"'.repeat(1002));
  for (const text of texts) append(text);
  const first = await run("read");
  expect(first.aboutMessages).toHaveLength(3);
  expect(first.remainingUnread).toBe(3);
  restart();
  const second = await run("wait", { seconds: 1 });
  expect(second.remainingUnread).toBe(0);
  expect([...first.aboutMessages!, ...second.aboutMessages!]).toMatchObject(texts.map(text => ({text})));
  const recent = await run("history");
  expect(recent.aboutMessages).toHaveLength(3);
  expect(recent.before).toBeTruthy();
  const oldest = await run("history", { before: recent.before, name: john });
  expect([...oldest.aboutMessages!, ...recent.aboutMessages!]).toMatchObject(texts.map(text => ({text})));
  expect(oldest.before).toBeUndefined();
});

it("checks credits for long incoming text across restarts without consuming the next line", async () => {
  await allow();
  const texts = Array.from({length: 26}, (_, i) => String(i).padStart(2, "0") + "这".repeat(1332) + "OK");
  for (let i = 0; i < 6; i++) {
    for (const text of texts.slice(i * 4, i * 4 + 4)) append(text);
    expect((await run("read")).aboutMessages).toHaveLength(4);
    now += 60_000;
  }
  append(texts[24]!);
  append(texts[25]!);
  const result = await run("read");
  expect(result.aboutMessages).toMatchObject([{ text: texts[24] }]);
  expect(result.remainingUnread).toBe(1);
  expect(result.text).toContain("credits");
  restart();
  expect((await run("history")).aboutMessages).toBeUndefined();
  expect((await run("send", { text: "more" })).failed).toBe(true);
  const q = await run("ask", {name: john});
  expect(q.text).toMatch(/text.*credits/);
  now += 5000;
  expect((await run("allow", {ask:q.ask})).text).toContain("Resumed");
  expect((await run("read")).aboutMessages).toMatchObject([{text: texts[25]}]);
});

it("counts quoted history copies, isolates the paused contact and preserves the 50-send check", async () => {
  await allow();
  await allow(mary);
  for (let i=0; i<49; ++i) {
    now += 6500;
    expect((await run("send", {name:john, text:"Update " + i})).failed).toBeFalsy();
  }
  append("字".repeat(1332) + "done");
  expect((await run("read", {name:john})).aboutMessages).toHaveLength(1);
  for (let n = 0; n < 24; n++)
    expect((await run("history", {name:john})).aboutMessages?.filter((item) => (item as { from: string }).from === "contact")).toHaveLength(1);
  restart();
  expect((await run("history", {name:john})).text).toContain("credits");
  expect((await run("send", {name:mary, text:"Good morning"})).failed).toBeFalsy();
  const question = await run("ask", {name:john});
  now += 6500;
  expect((await run("allow", {ask:question.ask})).text).toContain("Resumed");
  const next = await run("send", {name:john, text:"Update 50"});
  expect(next.text).toContain("50 sends");
  expect(next.ask).toBeTruthy();
});

it("keeps a whole message that would cross the credit threshold unread and lets Stop cancel the question", async () => {
  await allow();
  for(let i=0;i<25;i++) {
    now += 6500;
    append(String(i).padStart(2, "0") + "这".repeat(1332));
    expect((await run("read")).aboutMessages).toHaveLength(1);
  }
  now += 6500;
  append("A whole message that will not fit in the remaining fifty bytes.");
  const stop = await run("wait", {seconds: 1});
  expect(stop.remainingUnread).toBe(1);
  expect(stop.aboutMessages).toEqual([]);
  expect(stop.text).toContain("credits");
  const ask = await run("ask", {name:john});
  await run("stop", {name:john});
  now += 5000;
  expect((await run("allow", {ask:ask.ask})).failed).toBe(true);
  expect((await run("read", {name:john})).failed).toBe(true);
});

it("counts a withheld line from the older index at 99,990 bytes without locking out other contacts", async () => {
  await allow();
  await allow(mary);
  const old = append("tiny");
  alreadyRead.add(old.id);
  const root = join(home, "messages");
  transaction(root, data => {
    const c = data.contacts.find(x => x.name === john)!;
    const g = c.grants[0]!;
    g.receivedBytes = 99_990;
    const scope = hash(JSON.stringify([c.owner, c.peer, c.name, c.chat, c.pin, g.session, g.ask]));
    const withheld = hash("withheld:" + hash(JSON.stringify([old.id, old.time, old.body.text])));
    writeFileSync(join(root, "history.json"), JSON.stringify({
      [scope]: { seen: [withheld], sent: [] },
    }), { mode: 0o600 });
  });
  const result = await run("history", {name:john});
  expect(result.aboutMessages).toEqual([]);
  expect(result.text).toContain("credits");
  restart();
  expect((await run("send", {name:mary, text:"Good morning"})).failed).toBeFalsy();
  const q = await run("ask", {name:john});
  now += 5000;
  expect((await run("allow", {ask:q.ask})).text).toContain("Resumed");
  expect((await run("history", {name:john})).aboutMessages).toMatchObject([{text:expect.stringMatching(/Held back/)}]);
});
