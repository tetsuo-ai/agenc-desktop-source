import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { Answer, Thread } from "../../shared/messages.js";
import { InboxHost } from "./inbox.js";
import type { Session } from "./process.js";
import type { Peer } from "./vault.js";

const me = "a_" + "A".repeat(22), peer = "a_" + "B".repeat(22), other = "a_" + "C".repeat(22);
const code = "A".repeat(43), another = "s".repeat(43);
const older = { action: "older", chat: 1, account: peer };
const show = (chat: number | null = 1) => ({ action: "show", chat });
// Later lines do not have higher IDs.
const id = (n: number) => n * 7919 % 10007;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

// Odd lines come from the other person. The last ones can be unread.
async function setup(count: number, { saved = { accepted: true }, unread = 0 }: { saved?: Peer | null; unread?: number } = {}) {
  const line = (n: number) => ({ chat: 1, id: id(n), account: n % 2 ? peer : me, time: "2026-12-30T09:10:11Z",
    status: n % 2 ? "received" : "sent", differs: false as unknown, body: { text: String(n) } as unknown });
  const rows = Array.from({ length: count }, (_, i) => line(i + 1));
  let seen = count - unread;
  const waiting = () => {
    while (rows[seen]?.account === me) seen++;
    return rows.slice(seen);
  };
  const chat = { id: 1, with: { person: peer }, get unread() { return waiting().filter(r => r.account === peer).length; },
    waiting: 0, state: "active", hold: null };
  const second = { id: 2, with: { person: other }, unread: 0, waiting: 0, state: "active", hold: null };
  const person = { account: peer, nickname: "river", has_new_identity: false, code, is_verified: false,
    safety_number: "12345 67890 12345" };
  const peers = new Map<string, Peer>(saved ? [[peer, saved]] : []);
  const call = vi.fn<Session["call"]>(async (method, params) => {
    switch (method) {
      case "settings": return { route: "direct", relay: "fixture" };
      case "account": return { id: me, is_removed: false };
      case "status": return { status: "online", has_chats: true };
      case "retention": return { retention: "forever" };
      case "nicknames": return { [peer]: "river", [other]: "sky" };
      case "chats": return [chat, second];
      case "chat": return params?.chat === 2 ? second : chat;
      case "person": return params?.account === peer ? { ...person } : { ...person, account: other, nickname: "sky" };
      case "unread": return waiting().filter(r => r.status !== "queued").slice(0, Number(params?.limit));
      case "mark_read": seen = rows.findIndex(r => r.id === params?.message) + 1; return null;
      case "messages": {
        if (params?.chat !== 1) return [];
        const end = params.before === undefined ? rows.length : rows.findIndex(r => r.id === params.before);
        if (end < 0) throw Error("NOT_FOUND");
        return rows.slice(Math.max(0, end - Number(params.limit)), end);
      }
      default: return null;
    }
  });
  const descriptor = createHash("sha256").update("fixture").digest("hex");
  const host = new InboxHost({ route: () => "direct", home: "unused", path: "unused", pins: { arc: descriptor, descriptor } },
    vi.fn(), () => true, async () => ({ call, stop() {} }), peers);
  expect((await host.backgroundUnlock("temporary test phrase")).ok).toBe(true);
  const view = async (request: object = show()) => {
    const answer = await host.handle(request);
    if (!answer.ok || answer.inbox.state !== "open" || !answer.inbox.current) throw Error("No conversation");
    return answer.inbox.current;
  };
  const add = (n = 1) => { for (let i = 0; i < n; i++) rows.push(line(rows.length + 1)); seen = rows.length; };
  return { host, view, call, rows, chat, person, peers, add };
}
const texts = (thread: Thread) => [...thread.older ?? [], ...thread.lines].map(line => line.text);
const current = (answer: Answer) => answer.ok && answer.inbox.state === "open" ? answer.inbox.current : undefined;

it("loads the 40 lines before the first one, again and again, in order and without a double", async () => {
  const f = await setup(130);
  const first = await f.view();
  expect(first).toMatchObject({ earlier: true });
  expect(first).not.toHaveProperty("older");
  expect(texts(first)).toEqual(range(91, 130));
  expect(texts(await f.view(older))).toEqual(range(51, 130));
  const third = await f.view(older);
  expect(third.earlier).toBe(true);
  expect(texts(third)).toEqual(range(11, 130));
  const all = await f.view(older);
  expect(all).not.toHaveProperty("earlier");
  expect(texts(all)).toEqual(range(1, 130));
  expect(new Set([...all.older!, ...all.lines].map(line => line.id)).size).toBe(130);
  expect(all.lines).toEqual(first.lines);
  // Nothing is left to load.
  expect((await f.host.handle(older)).ok).toBe(false);
});

it.each([[1, false], [39, false], [40, false], [41, true]])("offers older lines only when there are some (%i lines)", async (count, more) => {
  const f = await setup(count);
  const thread = await f.view();
  expect(thread.earlier).toBe(more ? true : undefined);
  expect((await f.host.handle(older)).ok).toBe(more);
  expect(texts(await f.view())).toEqual(range(1, count));
});

it("changes nothing else: not the unread count, not what counts as read, not the contacts", async () => {
  const f = await setup(200, { unread: 10 });
  const before = await f.host.handle(show());
  const peers = structuredClone(f.peers);
  f.call.mockClear();
  const after = await f.host.handle(older);
  const { older: loaded, earlier: _, ...rest } = current(after)!;
  const { earlier: __, ...same } = current(before)!;
  expect(loaded).toHaveLength(40);
  expect(rest).toEqual(same);
  expect(rest).toMatchObject({ unread: 5, readThrough: id(199) });
  expect(after).toMatchObject({ inbox: { contacts: (before as { inbox: { contacts: unknown } }).inbox.contacts } });
  expect(await f.host.count()).toBe(5);
  expect(f.peers).toEqual(peers);
  expect(new Set(f.call.mock.calls.map(([method]) => method))).toEqual(new Set(["account", "chats", "nicknames", "status",
    "retention", "person", "chat", "unread", "messages"]));
  // Only the line at the end of the page can be marked as read.
  expect((await f.host.handle({ action: "read", chat: 1, through: loaded![38].id })).ok).toBe(false);
  expect(f.call.mock.calls.some(([method]) => method === "mark_read")).toBe(false);
  expect((await f.host.handle({ action: "show", chat: 1 })).ok).toBe(true);
  expect((await f.host.handle({ action: "read", chat: 1, through: id(199) })).ok).toBe(true);
  expect(f.call).toHaveBeenCalledWith("mark_read", { chat: 1, message: id(199) });
});

it("keeps the loaded lines when new ones arrive", async () => {
  const f = await setup(130);
  await f.view();
  await f.view(older);
  f.add(3);
  expect(texts(await f.view())).toEqual(range(51, 133));
  f.add(60);
  const later = await f.view();
  expect(later).toMatchObject({ earlier: true });
  expect(texts(later)).toEqual(range(51, 193));
  expect(texts(await f.view(older))).toEqual(range(11, 193));
});

it("stops at 400 lines and lets the oldest go when a new one arrives", async () => {
  const f = await setup(500);
  await f.view();
  for (let n = 0; n < 8; n++) expect(await f.view(older)).toMatchObject({ earlier: true });
  const full = await f.view(older);
  expect(full.earlier).toBe(false);
  expect(texts(full)).toEqual(range(101, 500));
  f.call.mockClear();
  expect((await f.host.handle(older)).ok).toBe(false);
  expect(f.call.mock.calls.some(([method]) => method === "messages")).toBe(false);
  f.add(2);
  const next = await f.view();
  expect(next.earlier).toBe(false);
  expect(texts(next)).toEqual(range(103, 502));
});

it("keeps older lines open while the pages of 40 unread lines move on", async () => {
  const f = await setup(200, { unread: 120 });
  const page = await f.view();
  expect(page).toMatchObject({ unread: 60, readThrough: id(119), earlier: true });
  expect(texts(page)).toEqual(range(81, 120));
  expect(texts(await f.view(older))).toEqual(range(41, 120));
  for (const [last, unread] of [[160, 40], [200, 20], [200, 0]]) {
    const { readThrough } = await f.view();
    const next = await f.view({ action: "read", chat: 1, through: readThrough });
    expect(next).toMatchObject({ unread, readThrough: unread ? id(last - 1) : null });
    expect(texts(next)).toEqual(range(41, last));
  }
});

it("offers and keeps older lines while our waiting lines fill the last page", async () => {
  const f = await setup(130);
  await f.view();
  await f.view(older);
  f.rows.push({ ...f.rows[0]!, id: id(131), body: { text: "131" } }, ...Array.from({ length: 45 }, (_, i) =>
    ({ ...f.rows[1]!, id: id(200 + i), status: "queued", body: { text: `waiting ${i}` } })));
  const short = await f.view();
  expect(short).toMatchObject({ unread: 1, readThrough: id(131), earlier: true });
  expect(short.lines.map(line => line.text)).toEqual(["131"]);
  expect(texts(short)).toEqual(range(51, 131));
  expect(texts(await f.view(older))).toEqual(range(11, 131));
  // The same after another chat, where nothing older is loaded yet.
  await f.view(show(2));
  const again = await f.view();
  expect(again).toMatchObject({ earlier: true });
  expect(texts(again)).toEqual(["131"]);
});

it("takes a deleted line away, also the first one", async () => {
  const f = await setup(130);
  await f.view();
  await f.view(older);
  f.rows.splice(59, 1);
  const less = texts(await f.view());
  expect(less).not.toContain("60");
  expect(less.slice(-79)).toEqual(range(51, 130).filter(text => text !== "60"));
  f.rows.splice(f.rows.findIndex(r => r.id === id(51)), 1);
  const rest = texts(await f.view());
  expect(rest).not.toContain("51");
  expect(rest.slice(-78)).toEqual(range(52, 130).filter(text => text !== "60"));
  expect(new Set(rest).size).toBe(rest.length);
});

it("shows no older lines of a request before it is answered", async () => {
  const f = await setup(90, { saved: null, unread: 90 });
  const request = await f.view();
  expect(request).toMatchObject({ request: true, readThrough: null });
  expect(request).not.toHaveProperty("older");
  expect(request).not.toHaveProperty("earlier");
  expect((await f.host.handle(older)).ok).toBe(false);
  expect(await f.view()).not.toHaveProperty("older");
  expect(f.call.mock.calls.some(([method]) => method === "mark_read")).toBe(false);
});

it.each(["a refused code", "another key"])("shows nothing of a chat paused by %s, and does not load it", async why => {
  const f = await setup(130, { saved: { accepted: true, contactCode: code, contactName: "river" } });
  await f.view();
  expect(texts(await f.view(older))).toHaveLength(80);
  if (why === "another key") f.person.code = another;
  else f.peers.set(peer, { ...f.peers.get(peer), codeMismatch: true });
  f.call.mockClear();
  const paused = await f.view();
  expect(paused).toMatchObject({ codeMismatch: true, lines: [] });
  expect(paused).not.toHaveProperty("older");
  expect(paused).not.toHaveProperty("earlier");
  expect((await f.host.handle(older)).ok).toBe(false);
  expect(f.call.mock.calls.some(([method]) => method === "messages")).toBe(false);
});

it("drops older lines when a refusal arrives while they load", async () => {
  const f = await setup(130, { saved: { accepted: true, contactCode: code, contactName: "river" } });
  await f.view();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method === "messages" && params?.before) f.peers.set(peer, { ...f.peers.get(peer), codeMismatch: true });
    return original(method, params);
  });
  const answer = await f.host.handle(older);
  expect(answer.ok).toBe(false);
  expect(JSON.stringify(answer)).not.toMatch(/"(?:text|older)"/);
});

it("starts with the last page again in another chat, after a lock and for another account", async () => {
  const f = await setup(130);
  await f.view();
  await f.view(older);
  expect(await f.view(show(2))).toMatchObject({ chat: 2, lines: [] });
  expect((await f.host.handle(older)).ok).toBe(false);
  const back = await f.view();
  expect(back).not.toHaveProperty("older");
  expect(texts(back)).toEqual(range(91, 130));
  await f.view(older);
  expect((await f.host.handle({ ...older, account: other })).ok).toBe(false);
  f.host.lock();
  expect((await f.host.handle(older)).ok).toBe(false);
  expect((await f.host.backgroundUnlock("temporary test phrase")).ok).toBe(true);
  expect(texts(await f.view())).toEqual(range(91, 130));
});

it("drops a late answer after a lock", async () => {
  const f = await setup(130);
  await f.view();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method === "messages" && params?.before) await gate;
    return original(method, params);
  });
  const late = f.host.handle(older);
  await vi.waitFor(() => expect(f.call.mock.calls.some(([, params]) => params?.before)).toBe(true));
  f.host.lock();
  release();
  const answer = await late;
  expect(answer.ok).toBe(false);
  expect(answer).not.toHaveProperty("inbox");
});

it("keeps the chat in view when older lines cannot be read", async () => {
  const f = await setup(130);
  await f.view();
  await f.view(older);
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method === "messages" && params?.before) throw Error("private diagnostic");
    return original(method, params);
  });
  expect(texts(await f.view())).toEqual(range(91, 130));
  f.call.mockImplementation(original);
  await f.view();
  // A damaged row in the past.
  f.rows[60].chat = 2;
  expect(await f.host.handle(older)).toEqual({ ok: false, error: "Could not load older messages. Try again." });
  expect(texts(await f.view())).toEqual(range(91, 130));
});

it("cleans older lines like the others", async () => {
  const f = await setup(60);
  f.rows[18].body = { text: "pay\u202Ehere" };
  f.rows[16].body = "gap";
  f.rows[14].differs = true;
  f.rows[12].body = { text: "x".repeat(16385) };
  await f.view();
  const { older: past } = await f.view(older);
  expect(past![18]).toMatchObject({ text: "payhere", hidden: 1 });
  expect(past![16]).toMatchObject({ state: "notice", text: "Part of this conversation is missing." });
  expect(past![14]).toMatchObject({ state: "notice", text: "The participants may see different messages." });
  expect(past![12]).toMatchObject({ state: "notice", text: "A message is unavailable." });
});
