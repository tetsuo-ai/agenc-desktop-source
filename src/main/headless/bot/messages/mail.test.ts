import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { botPaths } from "../paths.js";
import { Messages, offerUnread, unreadNotice } from "./desk.js";
import { Relay, type Connect } from "./relay.js";

const one = "1".repeat(16), two = "2".repeat(16);
const owner = "a_" + "m".repeat(22), peer = "a_" + "p".repeat(22), name = "alder_sample";
let paths: ReturnType<typeof botPaths>, now: number, arrival: string | undefined;
const rows: { id: number; chat: number; account: string; time: string; status: string; differs: boolean; body: { text: string } }[] = [];
function append(text: string, mine = false) {
  rows.push({ id: rows.length + 1, chat: 7, account: mine ? owner : peer, time: new Date(now).toISOString(),
    status: mine ? "sent" : "received", differs: false, body: { text } });
}
const incoming = () => rows.filter(m => m.account === peer);
const connect: Connect = async () => Object.assign(new Relay({
  stop() {},
  async call(method, args = {}) {
    if (method === "chat") return { id: 7, with: { person: peer }, unread: incoming().length, waiting: 0 };
    if (method === "unread") return incoming().slice(0, Number(args.limit));
    if (method === "messages") {
      if (arrival) { append(arrival); arrival = undefined; }
      return rows.filter(m => args.before === undefined || m.id < Number(args.before)).slice(-Number(args.limit));
    }
    throw Error("Unexpected sample operation");
  },
}, owner, "my_sample", []), {
  find: async () => peer, open: async () => 7, confirm: async () => "1".repeat(32),
  inbox: async () => incoming().length ? [{ name, peer, chat: 7, unread: incoming().length }] : [],
  send: async (_chat: number, text: string, queued: (id: number) => void) => { append(text, true); queued(rows.length); },
});
// Reopen from the book on each action.
const run = (action: string, args = {}, session = one) =>
  new Messages(paths, connect, () => now).run(session, { action, ...args }, new AbortController().signal);
async function allow(session = one) {
  const { ask } = await run("ask", { name }, session);
  now += 5000;
  expect((await run("allow", { ask }, session)).failed).toBeFalsy();
}
beforeEach(() => {
  paths = botPaths(realpathSync(mkdtempSync(join(tmpdir(), "bot-mail-"))));
  now = Date.UTC(2026, 8, 1);
  rows.length = 0;
  arrival = undefined;
});
afterEach(() => rmSync(paths.home, { recursive: true, force: true }));

it.each([0, 1, 41])("excludes the previous reply and %i blocked arrivals from the first inbox after unblock", async count => {
  await allow();
  await allow(two);
  append("Before");
  expect((await run("read")).aboutMessages).toHaveLength(1);
  await run("block", { name }, two);
  for (let i = 0; i < count; ++i) append("During " + i);
  await allow();
  expect(await unreadNotice(paths, connect)).toBeUndefined();
  expect((await run("inbox")).aboutRequests).toEqual([]);
  append("After");
  expect(await unreadNotice(paths, connect)).toContain("unread");
  expect((await run("inbox")).aboutRequests).toEqual([{ name, unread: 1 }]);
  expect((await run("read")).aboutMessages).toMatchObject([{ text: "After" }]);
  expect(offerUnread(paths)).toBeUndefined();
});

it.each([false, true])("offers one badge for the remaining line after a partial read (old write in flight %s)", async inFlight => {
  await allow();
  append("First");
  await unreadNotice(paths, connect);
  const writing = inFlight ? offerUnread(paths)! : undefined;
  for (let i = 0; i < 10; ++i) append("Reply " + i);
  const read = await run("read");
  expect(read.aboutMessages).toHaveLength(10);
  expect(read.remainingUnread).toBe(1);
  writing?.finish(true);
  offerUnread(paths)!.finish(true);
  expect(await unreadNotice(paths, connect)).toBeUndefined();
  expect(offerUnread(paths)).toBeUndefined();
  expect((await run("inbox")).aboutRequests).toEqual([{ name, unread: 1 }]);
  now += 60_000;
  expect((await run("read")).aboutMessages).toMatchObject([{ text: "Reply 9" }]);
});

it("counts a reply arriving between unread and messages just once", async () => {
  await allow();
  arrival = "Blue paper";
  expect((await run("wait", { seconds: 1 })).aboutMessages).toMatchObject([{ text: "Blue paper" }]);
  expect(await unreadNotice(paths, connect)).toBeUndefined();
  expect((await run("inbox")).aboutRequests).toEqual([]);
  expect((await run("read")).aboutMessages).toEqual([]);
});

it("keeps a standalone inbox increase pending just like a joined poll", async () => {
  append("Green paper");
  expect((await run("inbox")).aboutRequests).toEqual([{ name, unread: 1 }]);
  expect(await unreadNotice(paths, connect)).toBeUndefined();
  offerUnread(paths)!.finish(true);
  await run("inbox");
  expect(offerUnread(paths)).toBeUndefined();
});

it("keeps only this chat's identical reply in relay order after the other grant stops", async () => {
  await allow();
  await allow(two);
  await run("send", { text: "Thanks" }, two);
  await run("stop", { name }, two);
  append("Between");
  await run("send", { text: "Thanks" });
  expect((await run("history")).aboutMessages).toMatchObject([{ text: "Between" }, { text: "Grok for my_sample: Thanks" }]);
});

it("matches identical sends across a history boundary in either chat", async () => {
  await allow();
  await allow(two);
  await run("send", { text: "Thanks" });
  for (let i = 0; i < 39; ++i) append("Other line " + i, true);
  await run("send", { text: "Thanks" }, two);
  for (const session of [one, two]) {
    const latest = await run("history", {}, session);
    expect(latest.before).toBeTruthy();
    expect(latest.aboutMessages).toHaveLength(session === two ? 1 : 0);
    expect((await run("history", { before: latest.before }, session)).aboutMessages).toHaveLength(session === one ? 1 : 0);
  }
});
