import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageNotices, parseAlerts, readAlerts, readDetails, saveAlerts, saveDetails, type NoticeRow, type Notice } from "./alerts.js";

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "messages-alerts-"));
  file = join(dir, "prefs.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("stores only the two device switches and restores them on restart", () => {
  expect(readAlerts(file)).toEqual({ notifications: true, badge: true });
  for (const badge of [true, false]) {
    const value = { notifications: false, badge };
    expect(saveAlerts(file, value)).toBe(true);
    expect(readAlerts(file)).toEqual(value);
    expect(readdirSync(dir)).toEqual(["prefs.json"]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(value);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
  }
});

it("rejects extra fields and never re-enables alerts on malformed data", () => {
  for (const value of [null, [], { notifications: "false", badge: true },
    { notifications: false }, { notifications: true, badge: false, account: "test" }]) {
    expect(parseAlerts(value)).toBeUndefined();
  }
  for (const data of ["", "broken", "{}", " ".repeat(256) + '{"notifications":true,"badge":true}']) {
    writeFileSync(file, data);
    expect(readAlerts(file)).toBeUndefined();
  }
  expect(saveAlerts(dir, { notifications: true, badge: true })).toBe(false);
  expect(readdirSync(dir)).toEqual(["prefs.json"]);
});

it.skipIf(process.platform === "win32")("does not read through a link or overwrite its target", () => {
  const target = join(dir, "other");
  const original = '{"notifications":true,"badge":true}';
  writeFileSync(target, original);
  symlinkSync(target, file);
  expect(readAlerts(file)).toBeUndefined();
  expect(saveAlerts(file, { notifications: false, badge: false })).toBe(true);
  expect(readFileSync(target, "utf8")).toBe(original);
});


const preferences = { notifications:true, badge:true, names:true, sound:false };
const row = (chat: number, unread = 1): NoticeRow => ({ account:"peer" + chat, chat, unread, name:"Person " + chat });
function notices() {
  vi.useFakeTimers();
  const shown: Notice[] = [], removed: string[] = [];
  const badge = vi.fn(), activate = vi.fn(), front = vi.fn(() => false);
  const state = new MessageNotices({
    show: n => shown.push(n), remove: id => removed.push(id), badge, now: () => Date.now(),
  }, preferences, front, activate);
  const count = (...rows: NoticeRow[]) => state.set("me", rows, rows.reduce((n,r) => n + r.unread, 0));
  return { state, count, shown, removed, badge, activate, front };
}
afterEach(() => vi.useRealTimers());

it("gives two people independent banners and delivers the tenth line at ten seconds", () => {
  const { count, shown, removed } = notices();
  count(row(1));
  for (let i=2; i<=10; i++) {
    vi.advanceTimersByTime(500);
    count(row(1,i), row(2));
  }
  expect(shown.map(n => n.title)).toEqual(["Person 1","Person 2"]);
  vi.advanceTimersByTime(5499);
  expect(shown).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(shown[2]).toMatchObject({ id:shown[0].id, body:"10 new messages", silent:true });
  expect(removed).not.toContain(shown[1].id);
  expect(shown[0].id).not.toContain("peer");
  expect(shown[1].id).not.toBe(shown[0].id);
});

it("leaves the chat on the screen out of the number beside Messages and never out of the system's", () => {
  const { state, count, badge, shown } = notices();
  count(row(1,2), row(2,3), { ...row(3,4), request:true });
  expect([null, 1, 2, 3, 9].map(chat => state.number(chat))).toEqual([9, 7, 6, 9, 9]);
  expect(badge).toHaveBeenLastCalledWith(9);
  // Another window is in front, so its banner comes all the same.
  expect(shown.map(n => n.title)).toContain("Person 1");
  state.read(row(1,0));
  expect([null, 1].map(chat => state.number(chat))).toEqual([7, 7]);
  state.configure({ ...preferences, badge:false });
  expect(state.number(1)).toBe(0);
  state.configure(preferences);
  state.pause();
  expect(state.number(1)).toBe(0);
});

it("cancels the trailing banner on read and keeps the other chat", () => {
  const { count, shown, removed } = notices();
  count(row(1),row(2));
  count(row(1,2),row(2));
  count(row(2));
  vi.advanceTimersByTime(11000);
  expect(removed).toEqual([shown[0].id]);
  expect(shown).toHaveLength(2);
  count(row(2,2));
  expect(shown[2].body).toBe("2 new messages");
});

it("queues requests for a minute and never displays the supplied names", () => {
  const { count, shown, activate } = notices();
  const request = (n:number) => ({...row(n),request:true});
  count(request(1),request(2),request(3),row(4));
  count(request(1),request(3),row(4));
  vi.advanceTimersByTime(59999);
  expect(shown.map(n=>n.title)).toEqual(["AgenC Messages","Person 4"]);
  vi.advanceTimersByTime(1);
  expect(shown[2]).toMatchObject({title:"AgenC Messages",body:"New message request"});
  shown[2].click();
  expect(activate).toHaveBeenCalledWith({owner:"me",account:"peer3",chat:3});
});

it("keeps the previous counts through flapping and delivers a pending line after sleep", () => {
  const { count, shown, state, badge } = notices();
  count(row(1));
  for (let i=0;i<3;i++) { state.pause(); count(row(1)); }
  count(row(1,2));
  state.pause();
  vi.advanceTimersByTime(20000);
  expect(badge).toHaveBeenLastCalledWith(0);
  expect(shown).toHaveLength(1);
  count(row(1,2), row(2), row(3));
  expect(shown.slice(1).map(n=>n.title)).toEqual(["Person 1","Person 2","Person 3"]);
  count(row(1,2), row(2), row(3));
  expect(shown).toHaveLength(4);
});

it("summarizes more than three returning chats once and withdraws a stale summary", () => {
  const { count, shown, removed, state } = notices();
  const rows = [row(1,8),row(2),row(3),row(4),row(5)];
  count(...rows);
  count(...rows);
  expect(shown).toHaveLength(1);
  expect(shown[0]).toMatchObject({title:"AgenC Messages",body:"12 new messages in 5 chats"});
  count(...rows.slice(1));
  expect(removed).toEqual([shown[0].id]);
  vi.advanceTimersByTime(11000);
  const more = rows.slice(1).map(c => ({...c,unread:2}));
  count(...more);
  expect(shown).toHaveLength(5);
  vi.advanceTimersByTime(11000);
  state.pause();
  count(...more.map(c => ({...c,unread:3})));
  expect(shown.at(-1)?.body).toBe("4 new messages in 4 chats");
});

it("counts muted and agent chats, suppresses the foreground page and cleans names", () => {
  const { count, shown, removed, badge, front, state } = notices();
  count({...row(1),muted:true},{...row(2),quiet:true},{...row(3),name:"\nA\u200b\u202eB\u2066\u034f" + "🌙".repeat(42)});
  expect(badge).toHaveBeenCalledWith(3);
  expect(shown.map(n=>n.title)).toEqual(["AB"+"🌙".repeat(38)]);
  count({...row(3,2),muted:true});
  expect(removed).toContain(shown[0].id);
  front.mockReturnValue(true);
  count(row(3,3));
  front.mockReturnValue(false);
  vi.advanceTimersByTime(11000);
  expect(shown).toHaveLength(1);
  state.configure({...preferences,names:false,sound:true,badge:false});
  count(row(3,4));
  expect(shown[1]).toMatchObject({title:"AgenC Messages",body:"New message",silent:false});
  expect(badge).toHaveBeenLastCalledWith(0);
  removed.length = 0;
  state.finished();
  expect(shown[2].body).toBe("An agent conversation has ended or paused.");
  expect(removed).not.toContain(shown[1].id);
});

it("invalidates clicks on an old notice after sign-out or a change of account", () => {
  const { count, shown, state, activate } = notices();
  count(row(1));
  state.clear();
  state.set("elsewhere",[row(1)],1);
  shown[0].click();
  expect(activate.mock.calls.flat().filter(Boolean)).toEqual([]);
  expect(shown[1].id).not.toBe(shown[0].id);
});

it("keeps the extra switches independent and fails closed on damage", () => {
  const path = join(dir,"details");
  expect(readDetails(path)).toEqual({names:true,sound:false});
  expect(saveDetails(path, {names:false,sound:true})).toBe(true);
  expect(readDetails(path)).toEqual({names:false,sound:true});
  for (const bad of ["{","{}",'{"names":true,"sound":true,"chat":1}'," ".repeat(260)+'{"names":true,"sound":true}']) {
    writeFileSync(path,bad);
    expect(readDetails(path)).toEqual({names:false,sound:false});
  }
});

it("starts from sealed counts without replaying an old line or forgetting a deferred banner", () => {
  const {state,shown,activate} = notices();
  state.set("me",[row(1,2),row(2)],3,{peer1:{chat:1,unread:2}});
  expect(shown.map(n=>n.title)).toEqual(["Person 2"]);
  state.set("me",[row(1,2),row(2,2)],4);
  expect(state.snapshot()).toEqual({owner:"me",counts:{peer1:{chat:1,unread:2}}});
  state.pause();
  shown[0].click();
  expect(activate).toHaveBeenCalledWith({owner:"me",account:"peer2",chat:2});
  expect(shown).toHaveLength(1);
});

it("does not lose an unrelated notice when a chat is blocked, and lets only the page open", () => {
  const {state,shown,removed,count,activate,badge} = notices();
  count(row(1),row(2,3));
  state.block("peer1");
  expect(removed).toEqual([shown[0].id]);
  expect(badge).toHaveBeenLastCalledWith(3);
  shown[0].click();
  expect(activate).toHaveBeenCalledWith(undefined);
});
