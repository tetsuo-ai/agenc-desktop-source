import { createHash } from "node:crypto";
import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { InboxHost, type PeerStore } from "./inbox.js";
import { inspect, type Session, type Setup } from "./process.js";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const config: import("./route.js").InboxSetup = {
  route: () => "direct",
  path: "unused",
  home: "unused",
  pins: { arc: digest("binary"), descriptor: digest("relay") },
};
const person = "a_" + "B".repeat(22),
  me = "a_" + "A".repeat(22);
const number = "12345 67890 12345";
const unlock = { action: "unlock", create: false, passphrase: "a temporary test phrase" };
const send = { action: "send", text: "hello", chat: 1, account: person };
const show = { action: "show", chat: 1 };
const answer = { action: "answer", chat: 1, account: person };
const unblock = { action: "unblock", account: person };
const unverified = { account: person, has_new_identity: false, is_verified: false, safety_number: number };
const verify = { action: "verify", chat: 1, account: person, number };
const chat = { with: { person }, id: 1, unread: 1, waiting: 0, state: "active", hold: null as unknown };
const incoming = {
  id: 51,
  chat: 1,
  account: person,
  status: "received",
  differs: false,
  time: "2026-01-01T10:20:00Z",
  body: { text: "one line" },
};

function pilot(peers?: PeerStore) {
  const values: Record<string, unknown> = {
    settings: { route: "direct", relay: "relay" },
    account: { id: me, is_removed: false },
    status: { status: "online", has_chats: true, news: ["private"] },
    retention: { retention: "until-read" },
    chats: [chat, { with: { channel: "team" } }],
    chat: { ...chat },
    messages: [incoming],
    unread: [incoming],
    open_chat: { chat: 1 },
    look_up: { account: person },
    person: { account: person, has_new_identity: false, is_verified: true, safety_number: number },
  };
  const call = vi.fn<Session["call"]>(async (method) => values[method] ?? null);
  const event = vi.fn(),
    stop = vi.fn();
  const state = { focused: true };
  const launch = vi.fn(
    async (_setup: Setup, _pass: string, _create: boolean, abort: AbortSignal, _notify: (kind: string) => void) => {
      abort.addEventListener("abort", stop, { once: true });
      return { call, stop };
    },
  );
  const h = new InboxHost(config, event, () => state.focused, launch, peers);
  async function ready() {
    expect((await h.handle(unlock)).ok).toBe(true);
    expect((await h.handle(show)).ok).toBe(true);
  }
  return { h, ready, values, call, stop, event, state, launch };
}

describe("Direct messages", () => {
  it.each(["hello\0", "a".repeat(16385), "é".repeat(8193)])("opens and reads a conversation although one message cannot be shown (%#)", async text => {
    const p = pilot();
    await p.ready();
    const odd = { ...incoming, id: 52, body: { text } };
    p.values.messages = p.values.unread = [incoming, odd, { ...incoming, id: 53 }];
    expect(await p.h.handle(show)).toMatchObject({
      ok: true, inbox: { current: { readThrough: 53, lines: [
        { id: 51, state: "received" }, { id: 52, state: "notice", text: "A message is unavailable." },
        { id: 53, state: "received" },
      ] } },
    });
    expect((await p.h.handle({ action: "read", chat: 1, through: 53 })).ok).toBe(true);
    expect(p.call).toHaveBeenCalledWith("mark_read", { chat: 1, message: 53 });
  });
  it("lets the person in with more than 2,000 accepted conversations", async () => {
    const p = pilot(new Map([[person, { accepted:true }]]));
    p.values.chats = Array.from({ length: 2001 }, (_, i) => ({ ...chat, id: i + 1 }));
    const result = await p.h.handle(unlock);
    if (!result.ok || result.inbox.state !== "open") throw new Error("Expected an open inbox");
    expect(result.inbox.contacts).toHaveLength(2000);
    expect(result.inbox.contacts.at(-1)?.chat).toBe(2000);
    expect(p.call.mock.calls.map(([m]) => m)).toEqual([
      "settings", "account", "stay_connected", "chats", "nicknames", "status", "retention",
    ]);
    expect(await p.h.count()).toBe(999);
  });
  it("keeps channels, raw methods, credentials and relay details outside snapshots", async () => {
    const p = pilot();
    const snapshot = JSON.stringify(await p.h.handle(unlock));
    expect(snapshot).toContain(person);
    for (const word of ["team", "temporary", "private", "relay"]) expect(snapshot).not.toContain(word);
    for (const action of [
      "plain_send",
      "accept_identity",
      "approve_link",
      "change_settings",
      "send_again",
      "wallet.send",
    ]) {
      expect((await p.h.handle({ action })).ok).toBe(false);
      expect(p.call).not.toHaveBeenCalledWith(action, expect.anything());
    }
  });
  it("checks the pinned descriptor before any connection", async () => {
    const p = pilot();
    p.values.settings = { route: "direct", relay: "other" };
    expect((await p.h.handle(unlock)).ok).toBe(false);
    expect(p.call.mock.calls.map((x) => x[0])).toEqual(["settings"]);
    expect(p.stop).toHaveBeenCalledOnce();
  });
  it("rejects account mismatches and pasted line breaks in the local passphrase", async () => {
    const p = pilot();
    expect((await p.h.handle({ ...unlock, passphrase: "first line here\nsecond" })).ok).toBe(false);
    expect(p.launch).not.toHaveBeenCalled();
    await p.ready();
    expect((await p.h.handle({ ...send, account: me })).ok).toBe(false);
    expect((await p.h.handle({ ...send, chat: 2 })).ok).toBe(false);
    expect((await p.h.handle({ action: "open", account: "nickname" })).ok).toBe(false);
    expect(p.call.mock.calls.some((c) => c[0] === "send")).toBe(false);
  });
  it("binds verification to the number that was actually displayed", async () => {
    const p = pilot();
    p.values.person = { account: person, has_new_identity: false, is_verified: false, safety_number: number };
    await p.ready();
    expect((await p.h.handle(send)).ok).toBe(false);
    expect((await p.h.handle({ ...verify, number: number + " 11111" })).ok).toBe(false);
    expect((await p.h.handle(verify)).ok).toBe(true);
    expect(p.call).toHaveBeenCalledWith("set_verified", { account: person, is_verified: true });
    p.values.person = { account: person, has_new_identity: true, is_verified: false, safety_number: number };
    expect((await p.h.handle(verify)).ok).toBe(false);
  });
  it.each(["frozen", "broken", "closed", "removed"])(
    "blocks stale sends after the chat becomes %s",
    async (state) => {
      const p = pilot();
      await p.ready();
      p.values.chat = { ...chat, state };
      expect((await p.h.handle(send)).ok).toBe(false);
      expect(p.call.mock.calls.some((c) => c[0] === "send")).toBe(false);
    },
  );
  it("refuses a changed identity even before an updated page is shown", async () => {
    const p = pilot();
    await p.ready();
    p.values.person = { account: person, has_new_identity: true, is_verified: true, safety_number: number };
    expect((await p.h.handle(send)).ok).toBe(false);
    expect(p.call.mock.calls.some((c) => c[0] === "send")).toBe(false);
  });
  it.each(["catching-up", "nobody-there"])("keeps the draft while the device reports %s", async (hold) => {
    const p = pilot();
    await p.ready();
    p.values.chat = { ...chat, hold };
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true, checkingDevice: true });
    p.values.chat = { ...chat, hold, state: "frozen" };
    expect(await p.h.handle(show)).toMatchObject({ ok: true });
    expect(await p.h.handle(send)).not.toHaveProperty("checkingDevice");
    p.values.chat = { ...chat, hold };
    expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { checkingDevice: true } } });
    p.values.chat = { ...chat };
    expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { checkingDevice: false } } });
    expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(0);
    expect((await p.h.handle(send)).ok).toBe(true);
    expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  });
  it("treats a failed refresh after dispatch as uncertain", async () => {
    const p = pilot();
    await p.ready();
    p.values.chats = null;
    const result = await p.h.handle(send);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("unsent");
    expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  });
  it("only queues valid UTF-8 of at most 16384 bytes, once", async () => {
    const p = pilot();
    p.values.chat = { ...chat, hold: "offline" };
    await p.ready();
    for (const text of ["", "\ud800", "\0", "😀".repeat(4097)])
      expect((await p.h.handle({ ...send, text })).ok).toBe(false);
    expect((await p.h.handle({ ...send, text: "😀".repeat(4096) })).ok).toBe(true);
    expect(p.call.mock.calls.filter((c) => c[0] === "send")).toHaveLength(1);
  });
  it("never deletes on refresh, notification, blur or an unseen line", async () => {
    const p = pilot();
    await p.ready();
    p.launch.mock.calls[0]![4]("message");
    const read = { action: "read", chat: 1, through: 51 };
    p.state.focused = false;
    expect((await p.h.handle(read)).ok).toBe(false);
    await p.h.handle(show);
    p.state.focused = true;
    expect((await p.h.handle({ ...read, through: 52 })).ok).toBe(false);
    expect(p.call.mock.calls.some((c) => c[0] === "mark_read")).toBe(false);
    expect((await p.h.handle(read)).ok).toBe(true);
    expect(p.call).toHaveBeenCalledWith("mark_read", { chat: 1, message: 51 });
  });
  it("leaves a missing or unseen message unread", async () => {
    const p = pilot();
    p.values.unread = [{ ...incoming, id: 50 }, incoming];
    await p.ready();
    expect((await p.h.handle({ action: "read", chat: 1, through: 51 })).ok).toBe(false);
  });
  it("refuses a second operation while busy and discards a late result on lock", async () => {
    const p = pilot();
    await p.ready();
    let done!: (x: unknown) => void;
    p.call.mockImplementationOnce(
      () =>
        new Promise((r) => {
          done = r;
        }),
    );
    const current = p.h.handle(show);
    expect((await p.h.handle(send)).ok).toBe(false);
    p.h.lock();
    done(p.values.account);
    expect((await current).ok).toBe(false);
    expect(p.stop).toHaveBeenCalledOnce();
    expect(p.event).toHaveBeenCalledWith("lock");
    expect((await p.h.handle(show)).ok).toBe(false);
  });
  it("does not repeat uncertain sends or return raw error text", async () => {
    const p = pilot();
    await p.ready();
    p.call.mockImplementation(async (m) => {
      if (m === "send") throw new Error("private diagnostic");
      return p.values[m];
    });
    expect(JSON.stringify(await p.h.handle(send))).not.toContain("private diagnostic");
    await p.h.handle(show);
    expect(p.call.mock.calls.filter((c) => c[0] === "send")).toHaveLength(1);
  });
  it("checks both helper files and private directory permissions", async () => {
    const { realpath, rm } = await import("node:fs/promises");
    const root = await mkdtemp(join(await realpath(tmpdir()), "arc-pilot-"));
    const setup = { ...config, path: root, home: resolve(root, "profile") };
    try {
      await writeFile(join(root, "arc"), "binary", { mode: 0o700 });
      await writeFile(join(root, "relay.txt"), "relay", { mode: 0o600 });
      await mkdir(setup.home, { mode: 0o700 });
      await inspect(setup);
      await chmod(setup.home, 0o755);
      await expect(inspect(setup)).rejects.toThrow("private");
      await chmod(setup.home, 0o700);
      for (const file of ["arc", "relay.txt"]) {
        await writeFile(join(root, file), "changed");
        await expect(inspect(setup)).rejects.toThrow("verified");
        await writeFile(join(root, file), file === "arc" ? "binary" : "relay");
      }
    } finally {
      await rm(root, { recursive: true });
    }
  });
});

describe("Background inbox", () => {
  it("only bypasses focus for a main-process unlock and never creates a profile or writes user data", async () => {
    const peers = { get: vi.fn(), set: vi.fn() };
    const p = pilot(peers);
    p.state.focused = false;
    expect(await p.h.count()).toBeNull();
    expect((await p.h.handle({ ...unlock, background: true })).ok).toBe(false);
    expect((await p.h.handle({ action: "backgroundUnlock", passphrase: unlock.passphrase })).ok).toBe(false);
    expect(p.launch).not.toHaveBeenCalled();
    expect(await p.h.backgroundUnlock(unlock.passphrase)).toMatchObject({ ok: true, inbox: { state: "open" } });
    expect(p.launch.mock.calls[0]?.[2]).toBe(false);
    expect((await p.h.handle({ action: "history", history: "forever" })).ok).toBe(false);
    expect((await p.h.handle({ action: "open", account: person })).ok).toBe(false);
    expect(p.call.mock.calls.map(([m]) => m)).toEqual([
      "settings", "account", "stay_connected", "chats", "nicknames", "status", "retention",
    ]);
    expect(peers.set).not.toHaveBeenCalled();
  });

  it("unwinds a failed background unlock and leaves enrollment to foreground unlock", async () => {
    const p = pilot();
    p.state.focused = false;
    p.values.settings = { route: "direct", relay: "wrong" };
    expect((await p.h.backgroundUnlock(unlock.passphrase)).ok).toBe(false);
    p.values.settings = { route: "direct", relay: "relay" };
    p.values.account = null;
    expect((await p.h.backgroundUnlock(unlock.passphrase)).ok).toBe(false);
    expect(p.stop).toHaveBeenCalledTimes(2);
    expect(await p.h.count()).toBeNull();
    p.state.focused = true;
    expect(await p.h.handle(unlock)).toMatchObject({ inbox: { state: "enroll" } });
    expect(p.call.mock.calls.map(([m]) => m)).toEqual(["settings", "settings", "account", "settings", "account"]);
  });

  it("counts only visible direct chats without touching the displayed thread or looking up peers", async () => {
    const blocked = "a_" + "C".repeat(22);
    const other = "a_" + "D".repeat(22);
    const p = pilot(new Map([[blocked, { blocked: true }]]));
    await p.ready();
    p.state.focused = false;
    p.values.chats = [
      { ...chat, id: 2, unread: 10, with: { person: blocked } },
      { ...chat, id: 3, unread: 20, with: { channel: "team" } },
      { ...chat, id: 4, unread: 3, with: { person: other } },
      chat,
    ];
    p.call.mockClear();
    expect(await p.h.count()).toBe(4);
    expect(p.call.mock.calls.map(([m]) => m)).toEqual(["account", "chats", "unread"]);
    p.state.focused = true;
    expect((await p.h.handle(send)).ok).toBe(true);
  });

  it("skips concurrent, invalid and stale counts", async () => {
    const p = pilot();
    await p.ready();
    p.values.chats = null;
    expect(await p.h.count()).toBeNull();
    p.values.account = { id: person, is_removed: false };
    p.values.chats = [chat];
    expect(await p.h.count()).toBeNull();
    let finish!: (x: unknown) => void;
    p.call.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = p.h.count();
    expect(await p.h.count()).toBeNull();
    p.h.lock();
    finish({ id: me, is_removed: false });
    expect(await pending).toBeNull();
    expect(await p.h.count()).toBeNull();
  });
});

it.each([[undefined, "forever"], ["until-read", "until-read"], ["7", { days: 7 }]])(
  "keeps new messages by default and respects a chosen policy (%j)", async (history, expected) => {
    const p = pilot();
    const mine = p.values.account;
    p.values.account = null;
    await p.h.handle(unlock);
    p.call.mockImplementation(async (m) => {
      if (m === "create_account") p.values.account = mine;
      return p.values[m];
    });
    expect((await p.h.handle({ action: "enroll", name: "test", password: "example test input", history })).ok).toBe(true);
    expect(p.call).toHaveBeenCalledWith("set_retention", { retention: expected });
  },
);

describe("Contact choices", () => {
  it.each([person, "Alex_2"])("opens %s and permits an unverified first send without marking it verified", async (target) => {
    const peers = new Map();
    const p = pilot(peers);
    p.values.find_person = { account: person };
    p.values.person = { ...unverified, nickname: "Alex_2" };
    p.values.nicknames = { [person]: "Alex_2" };
    p.values.status = { status: "online", has_chats: true, nickname: "Pat" };
    expect(await p.h.handle(unlock)).toMatchObject({
      inbox: { ownName: "Pat", contacts: [{ name: "Alex_2", request: true }] },
    });
    p.values.chat = { ...chat, unread:0, newest:null };
    p.values.chats = [p.values.chat];
    p.values.messages = [];
    if (target !== person)
      expect(await p.h.handle({ action: "open", account: target })).toMatchObject({ ok: false, confirmAccount: person });
    const opened = await p.h.handle({ action: "open", account: target, ...(target !== person && { continueWith: person }) });
    expect(opened).toMatchObject({ inbox: { current: { name: "Alex_2", account: person, verified: false } } });
    expect(opened).not.toHaveProperty("inbox.current.request");
    expect(opened).not.toHaveProperty("inbox.contacts.0.request");
    if (target === person) expect(p.call.mock.calls.map(([m]) => m)).not.toContain("find_person");
    else expect(p.call).toHaveBeenCalledWith("find_person", { nickname: target });
    expect(p.call).toHaveBeenCalledWith("look_up", { account: person });
    expect(p.call).toHaveBeenCalledWith("open_chat", { person });
    expect(peers.get(person)).toBeUndefined();
    expect((await p.h.handle(send)).ok).toBe(true);
    expect(peers.get(person)).toEqual({ accepted: true });
    expect(p.call).toHaveBeenCalledWith("send", { chat: 1, text: "hello" });
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("set_verified");
  });

  it("makes a request readable and writable only after answering, including after relock", async () => {
    const p = pilot();
    p.values.person = unverified;
    await p.ready();
    expect(await p.h.handle(show)).toMatchObject({ inbox: {
      contacts: [{ request: true }], current: { request: true, readThrough: null },
    } });
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
    const read = { action: "read", chat: 1, through: 51 };
    expect((await p.h.handle(read)).ok).toBe(false);
    const result = await p.h.handle(answer);
    expect(result).toMatchObject({ inbox: { current: { verified: false, readThrough: 51 } } });
    expect(result).not.toHaveProperty("inbox.current.request");
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("mark_read");
    expect((await p.h.handle(read)).ok).toBe(true);
    p.h.lock();
    await p.ready();
    expect((await p.h.handle(send)).ok).toBe(true);
    expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  });

  it.each([{ has_new_identity: true }, { safety_number: "54321 09876 54321" }, { account: me }])(
    "checks the displayed identity again for both answer and unverified send (%j)", async (change) => {
      const p = pilot();
      p.values.person = unverified;
      await p.ready();
      p.values.person = { ...unverified, ...change };
      expect((await p.h.handle(answer)).ok).toBe(false);
      p.values.person = unverified;
      expect((await p.h.handle(answer)).ok).toBe(true);
      p.values.person = { ...unverified, ...change };
      expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
      expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
    },
  );

  it("refuses a mismatched resolved account and never remembers a mismatched chat", async () => {
    const peers = new Map();
    const p = pilot(peers);
    await p.ready();
    p.values.find_person = { account: person };
    p.values.look_up = { account: me };
    expect((await p.h.handle({ action: "open", account: "Alex" })).ok).toBe(false);
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("open_chat");
    p.values.look_up = { account: person };
    p.values.chat = { ...chat, with: { person: me } };
    expect((await p.h.handle({ action: "open", account: person })).ok).toBe(false);
    expect(peers.size).toBe(0);
  });

  it("does not grant local consent on blur during open or when the store cannot save an answer", async () => {
    const peers = { get: vi.fn(), set: vi.fn(() => { throw new Error("local diagnostic"); }) };
    const p = pilot(peers);
    p.values.person = unverified;
    await p.ready();
    p.call.mockImplementation(async (m) => {
      if (m === "open_chat") p.state.focused = false;
      return p.values[m];
    });
    expect((await p.h.handle({ action: "open", account: person })).ok).toBe(false);
    expect(peers.set).not.toHaveBeenCalled();
    p.state.focused = true;
    const result = await p.h.handle(answer);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("local diagnostic");
    expect(peers.set).toHaveBeenCalledOnce();
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
  });

  it("falls back to the full ID without exposing malformed names, login names or unrelated nicknames", async () => {
    const p = pilot();
    p.values.account = { id: me, is_removed: false, login_name: "private" };
    p.values.status = { status: "online", has_chats: true, nickname: "private\n" };
    p.values.nicknames = { [person]: "private\u202e", [me]: "private" };
    p.values.person = { ...unverified, nickname: "private\0" };
    await p.ready();
    const result = await p.h.handle(show);
    expect(result).toMatchObject({ inbox: { current: { account: person } } });
    expect(result).not.toHaveProperty("inbox.ownName");
    expect(result).not.toHaveProperty("inbox.current.name");
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("uses IDs for reserved names from saved nicknames, the person and status, and refuses reserved searches", async () => {
    const p = pilot(new Map([[person, { accepted: true }]]));
    p.values.nicknames = { [person]: "Ag_en-cNews" };
    p.values.person = { ...unverified, nickname: "Desk_SuP-pOrT" };
    p.values.status = { status: "online", has_chats: true, nickname: "Of_Ficial" };
    const initial = await p.h.handle(unlock);
    expect(initial).toMatchObject({ inbox: { contacts: [{ account: person }] } });
    expect(initial).not.toHaveProperty("inbox.contacts.0.name");
    expect(initial).not.toHaveProperty("inbox.ownName");
    const opened = await p.h.handle({ action: "open", account: person });
    expect(opened).toMatchObject({ inbox: { current: { account: person } } });
    expect(opened).not.toHaveProperty("inbox.contacts.0.name");
    expect(opened).not.toHaveProperty("inbox.current.name");
    p.call.mockClear();
    expect(await p.h.handle({ action: "open", account: "Admin" })).toMatchObject({ ok: false });
    expect(p.call.mock.calls.map(([m]) => m)).toEqual(["account"]);
  });

  it("keeps labels local, leaves requests pending, and restores the nickname when cleared", async () => {
    const peers = new Map();
    const p = pilot(peers);
    p.values.person = { ...unverified, nickname: "Alex" };
    p.values.nicknames = { [person]: "Alex" };
    await p.ready();
    const request = { ...answer, action: "label", label: "  Friend at work  " };
    for (const label of ["line\nbreak", "bad\u202e", "x".repeat(65)]) {
      expect((await p.h.handle({ ...request, label })).ok).toBe(false);
    }
    expect(await p.h.handle(request)).toMatchObject({
      inbox: { contacts: [{ name: "Friend at work" }], current: { name: "Friend at work", label: "Friend at work", request: true } },
    });
    expect(JSON.stringify(p.call.mock.calls)).not.toContain("Friend at work");
    expect((await p.h.handle(send)).ok).toBe(false);
    await p.h.handle(answer);
    expect(peers.get(person)).toEqual({ accepted: true, label: "Friend at work" });
    const cleared = await p.h.handle({ ...request, label: "" });
    expect(cleared).toMatchObject({ inbox: { current: { name: "Alex" } } });
    expect(cleared).not.toHaveProperty("inbox.current.label");
    expect(peers.get(person)).toEqual({ accepted: true });
  });

  it.each(["answer", "label", "block", "forget"])("binds %s to the displayed chat, fresh peer and focus", async (action) => {
    const peers = new Map();
    const p = pilot(peers);
    p.values.person = unverified;
    await p.ready();
    const request = { ...answer, action, label: "friend" };
    expect((await p.h.handle({ ...request, chat: 2 })).ok).toBe(false);
    expect((await p.h.handle({ ...request, account: me })).ok).toBe(false);
    p.values.chat = { ...chat, with: { person: me } };
    expect((await p.h.handle(request)).ok).toBe(false);
    p.values.chat = chat;
    p.call.mockImplementation(async (m) => {
      if (m === "chat") p.state.focused = false;
      return p.values[m];
    });
    expect((await p.h.handle(request)).ok).toBe(false);
    expect(peers.size).toBe(0);
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("forget_chat");
  });

  it("hides blocked peers across sessions, including from counts and nickname opens", async () => {
    const peers = new Map();
    const p = pilot(peers);
    p.values.person = unverified;
    await p.ready();
    expect(await p.h.handle({ ...answer, action: "block" })).toMatchObject({ inbox: { contacts: [], current: null } });
    expect(peers.get(person)).toMatchObject({ blocked: true });
    p.h.lock();
    const next = pilot(peers);
    next.values.find_person = { account: person };
    expect(await next.h.handle(unlock)).toMatchObject({ inbox: { contacts: [], blocked: [{ account: person }] } });
    expect(await next.h.count()).toBe(0);
    expect(await next.h.handle(show)).toMatchObject({ inbox: { current: null } });
    for (const account of [person, "Alex"]) {
      expect(await next.h.handle({ action: "open", account })).toEqual({
        ok: false, error: "This person is blocked.", blockedAccount: person,
      });
    }
    expect((await next.h.handle(send)).ok).toBe(false);
    for (const m of ["open_chat", "look_up", "person", "messages", "send"])
      expect(next.call.mock.calls.map(([method]) => method)).not.toContain(m);
  });

  it("lists saved blocks without chats and unblocks just the chosen account without granting consent", async () => {
    const other = "a_" + "C".repeat(22);
    const saved = new Map<string, Parameters<PeerStore["set"]>[1]>([
      [person, { blocked: true, label: "My friend" }],
      [other, { blocked: true }],
    ]);
    const p = pilot({
      get: (id) => saved.get(id),
      set: (id, value) => saved.set(id, value),
      blocked: () => [person, other, person, me, "bad", "a_" + "D".repeat(22)],
    });
    p.values.chats = [];
    p.values.nicknames = { [person]: "Alex", [other]: "Support_team" };
    const result = await p.h.handle(unlock);
    expect(result).toMatchObject({ inbox: { contacts: [], current: null } });
    expect(result).toHaveProperty("inbox.blocked", [{ account: person, name: "My friend" }, { account: other }]);
    p.call.mockClear();
    expect(await p.h.handle(unblock)).toMatchObject({ inbox: { blocked: [{ account: other }], current: null } });
    expect(saved.get(person)).toEqual({ blocked: false, accepted: false, label: "My friend" });
    expect(saved.get(other)).toEqual({ blocked: true });
    expect(p.call.mock.calls.map(([m]) => m)).toEqual(["account", "chats", "chats", "nicknames", "status", "retention"]);
    expect((await p.h.handle(unblock)).ok).toBe(false);
  });

  it("returns an unblocked chat to requests and does not open, accept, read or send", async () => {
    const peers = new Map();
    const p = pilot(peers);
    p.values.person = unverified;
    p.values.nicknames = { [person]: "Alex" };
    await p.ready();
    expect((await p.h.handle(answer)).ok).toBe(true);
    expect(await p.h.handle({ ...answer, action: "block" })).toMatchObject({
      inbox: { blocked: [{ account: person, name: "Alex" }], current: null },
    });
    p.call.mockClear();
    // Acknowledged when the block was set, no additional arrivals.
    p.values.chats = [{ ...chat, unread: 0 }];
    expect(await p.h.handle(unblock)).toMatchObject({
      inbox: { blocked: [], contacts: [{ account: person, request: true }], current: null },
    });
    expect(p.call.mock.calls.map(([m]) => m)).toEqual(["account", "chats", "chats", "nicknames", "status", "retention"]);
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
    expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { request: true, readThrough: null } } });
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
  });

  it("keeps a previous verification separate from consent after unblocking and unlocking again", async () => {
    const peers = new Map();
    const p = pilot(peers);
    await p.ready();
    expect((await p.h.handle({ ...answer, action: "block" })).ok).toBe(true);
    expect((await p.h.handle(unblock)).ok).toBe(true);
    p.h.lock();
    await p.h.handle(unlock);
    expect(await p.h.handle(show)).toMatchObject({
      inbox: { current: { verified: true, request: true, readThrough: null } },
    });
    expect(await p.h.handle(send)).toMatchObject({ ok: false, unsent: true });
    expect((await p.h.handle(answer)).ok).toBe(true);
    expect((await p.h.handle(send)).ok).toBe(true);
    expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("set_verified");
  });

  it("does not switch to the unblocked person if the selected chat ID was reassigned", async () => {
    const other = "a_" + "C".repeat(22);
    const p = pilot(new Map([[other, { blocked: true }]]));
    await p.ready();
    p.call.mockClear();
    p.values.chats = [{ ...chat, with: { person: other }, unread: 0 }];
    expect(await p.h.handle({ action: "unblock", account: other })).toMatchObject({
      inbox: { current: null, contacts: [{ account: other, request: true }] },
    });
    expect(p.call.mock.calls.map(([m]) => m)).not.toContain("person");
  });

  it("requires a focused session, an active owner and an exact blocked peer ID to unblock", async () => {
    const peers = { get: (id: string) => id === person || id === me ? { blocked: true } : undefined, set: vi.fn() };
    const p = pilot(peers);
    expect((await p.h.handle(unblock)).ok).toBe(false);
    expect((await p.h.handle(unlock)).ok).toBe(true);
    for (const account of [me, "Alex", person + " ", "a_" + "C".repeat(22), null]) {
      expect((await p.h.handle({ ...unblock, account })).ok).toBe(false);
    }
    p.state.focused = false;
    expect((await p.h.handle(unblock)).ok).toBe(false);
    p.state.focused = true;
    p.call.mockImplementationOnce(async () => {
      p.state.focused = false;
      return p.values.account;
    });
    expect((await p.h.handle(unblock)).ok).toBe(false);
    p.state.focused = true;
    p.values.account = { id: me, is_removed: true };
    expect((await p.h.handle(unblock)).ok).toBe(false);
    expect(peers.set).not.toHaveBeenCalled();
  });

  it("does not unblock during enrollment or after a change of owner", async () => {
    const peers = { get: () => ({ blocked: true }), set: vi.fn() };
    const p = pilot(peers);
    p.values.account = null;
    expect(await p.h.handle(unlock)).toMatchObject({ inbox: { state: "enroll" } });
    p.values.account = { id: me, is_removed: false };
    expect((await p.h.handle(unblock)).ok).toBe(false);
    p.h.lock();
    expect((await p.h.handle(unlock)).ok).toBe(true);
    p.values.account = { id: "a_" + "C".repeat(22), is_removed: false };
    expect((await p.h.handle(unblock)).ok).toBe(false);
    expect(peers.set).not.toHaveBeenCalled();
  });

  it("lists and deduplicates all blocked peers across saved accounts and chats", async () => {
    const ids = Array.from({ length: 2001 }, (_, i) => "a_" + String(i).padStart(22, "0"));
    const p = pilot({ get: () => ({ blocked: true }), set: vi.fn(), blocked: () => ids });
    p.values.chats = [chat, chat];
    const result = await p.h.handle(unlock);
    expect(result).toMatchObject({ inbox: { contacts: [] } });
    expect(result).toHaveProperty("inbox.blocked.length", 2002);
    expect(p.call.mock.calls.filter(([m]) => m === "nicknames")).toHaveLength(1);
  });

  it.each([true, false])("forgets once, without closing a conversation or replaying an uncertain reply (%s)", async (ok) => {
    const peers = new Map([[person, { accepted: true }]]);
    const p = pilot(peers);
    await p.ready();
    p.call.mockImplementation(async (m: string) => {
      if (m === "forget_chat") {
        if (!ok) throw new Error("private diagnostic");
        p.values.chats = [];
      }
      return p.values[m];
    });
    const result = await p.h.handle({ ...answer, action: "forget" });
    expect(result.ok).toBe(ok);
    if (ok) expect(result).toMatchObject({ inbox: { contacts: [], current: null } });
    expect(JSON.stringify(result)).not.toContain("private diagnostic");
    expect(peers.get(person)?.accepted).toBe(!ok);
    expect((await p.h.handle(send)).ok).toBe(false);
    await p.h.handle(show);
    expect(p.call).toHaveBeenCalledWith("forget_chat", { chat: 1 });
    const methods = p.call.mock.calls.map(([m]) => m);
    expect(methods.filter((m: string) => m === "forget_chat")).toHaveLength(1);
    expect(methods).not.toContain("close_chat");
    expect(methods).not.toContain("leave");
  });
});


it.each(["find_person", "look_up", "person"])("rejects a nickname mismatch at %s before opening", async method => {
  const peers = new Map(), p = pilot(peers);
  await p.h.handle(unlock);
  p.values.find_person = { account: person, nickname: "Alex" };
  p.values.person = { ...unverified, nickname: "Alex" };
  p.values[method] = { ...unverified, nickname: "Alex_" };
  expect((await p.h.handle({ action: "open", account: "Alex" })).ok).toBe(false);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("open_chat");
  expect(peers.size).toBe(0);
});

// Signup stores every name in lower case. People still type it the way they were told.
it.each(["alex_2", "Alex_2", "ALEX_2"])("finds a person who is asked for as %s", async typed => {
  const p = pilot(new Map());
  await p.h.handle(unlock);
  p.values.find_person = { account: person, nickname: "alex_2" };
  p.values.look_up = { account: person, nickname: "alex_2" };
  p.values.person = { ...unverified, nickname: "alex_2" };
  expect(await p.h.handle({ action: "open", account: typed })).toMatchObject({ ok: true, inbox: { current: { account: person, name: "alex_2" } } });
  expect(p.call).toHaveBeenCalledWith("open_chat", { person });
});

it("counts and lists up to 2,000 people after skipping channels", async () => {
  const p = pilot();
  p.values.chats = [...Array(2000).fill({ with: { channel: "team" } }), chat];
  expect(await p.h.handle(unlock)).toMatchObject({ inbox: { contacts: [{ chat: 1 }] } });
  expect(await p.h.count()).toBe(1);
});

it("drains waiting pages on block and later arrivals offscreen without changing history", async () => {
  const p = pilot();
  await p.ready();
  const waiting = Array.from({ length: 42 }, (_, i) => ({ ...incoming, id: 51 + i }));
  p.call.mockImplementation(async (m, args) => {
    const fresh = { ...chat, unread: waiting.length };
    if (m === "chats") return [fresh];
    if (m === "chat") return fresh;
    if (m === "messages") return waiting.slice(-1);
    if (m === "delete_message") waiting.splice(waiting.findIndex(x => x.id === args?.message),1);
    if (m === "unread") return waiting.slice(0, 40);
    if (m === "mark_read") waiting.splice(0, waiting.findIndex(x => x.id === args?.message) + 1);
    return p.values[m];
  });
  expect(await p.h.handle({ ...answer, action: "block" })).toMatchObject({ inbox: { contacts: [] } });
  expect(waiting.length).toBe(0);
  p.state.focused = false;
  waiting.push({ ...incoming, id: 93 });
  expect(await p.h.count()).toBe(0);
  expect(waiting.length).toBe(0);
  const methods = p.call.mock.calls.map(([m]) => m);
  expect(methods.filter(m => m === "mark_read")).toHaveLength(2);
  expect(p.call).toHaveBeenCalledWith("delete_message",{message:93});
  expect(methods).not.toContain("set_retention");
  expect(methods).not.toContain("forget_chat");
});

it("checks the blocked peer before marking and retries after a failed read", async () => {
  const p = pilot(new Map([[person, { blocked: true, keepThrough: 51 }]]));
  p.values.chat = { ...chat, with: { person: me } };
  await p.h.handle(unlock);
  expect(await p.h.count()).toBe(0);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("mark_read");
  p.values.chat = chat;
  p.call.mockImplementation(async m => {
    if (m === "mark_read") throw Error("offline");
    return p.values[m];
  });
  expect(await p.h.count()).toBe(0);
  p.call.mockImplementation(async m => p.values[m]);
  expect(await p.h.count()).toBe(0);
  expect(p.call.mock.calls.filter(([m]) => m === "mark_read")).toHaveLength(2);
});

function pendingRequest(n: number, peers: PeerStore = new Map()) {
  const p = pilot(peers);
  p.values.person = unverified;
  const waiting = Array.from({ length: n }, (_, i) => ({ ...incoming, id: 51 + i }));
  const kept = [...waiting];
  const failed = new Set<number>();
  const arrive = (id: number) => { const r = { ...incoming, id }; waiting.push(r); kept.push(r); };
  p.call.mockImplementation(async (m, args) => {
    const fresh = { ...chat, unread: waiting.length };
    if (m === "chats") return [fresh];
    if (m === "chat") return fresh;
    if (m === "unread") return waiting.slice(0, 40);
    if (m === "messages") return kept.slice(-40);
    const id = Number(args?.message);
    if (m === "delete_message") {
      if (failed.has(id)) throw Error("not available");
      for (const list of [waiting, kept]) {
        const i = list.findIndex(r => r.id === id);
        if (i !== -1) list.splice(i, 1);
      }
    }
    if (m === "mark_read") waiting.splice(0, waiting.findIndex(r => r.id === id) + 1);
    return p.values[m];
  });
  return { ...p, waiting, kept, failed, arrive };
}

it("keeps the first 20 incoming messages, shows a single notice, then keeps every answer", async () => {
  const p = pendingRequest(25);
  await p.ready();
  expect(p.kept.map(x => x.id)).toEqual(Array.from({ length: 20 }, (_, i) => 51 + i));
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { request: true, trimmed: true, unread: 20 } } });
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("mark_read");
  p.arrive(76);
  expect(await p.h.count()).toBe(20);
  expect(p.kept.at(-1)?.id).toBe(70);
  expect((await p.h.handle(answer)).ok).toBe(true);
  for (let id = 77; id <= 102; id++) p.arrive(id);
  expect(await p.h.count()).toBe(46);
  expect(p.kept.at(-1)?.id).toBe(102);
  expect(p.call.mock.calls.filter(([m]) => m === "delete_message")).toHaveLength(6);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
});

it("cleans successive request pages offscreen without losing the first 20", async () => {
  const p = pendingRequest(0);
  await p.h.handle(unlock);
  p.state.focused = false;
  for (let id = 1; id <= 67; id++) p.arrive(id);
  expect(await p.h.count()).toBe(20);
  expect(p.kept.map(m => m.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("mark_read");
});

it.each(["answered", "verified"])("does not trim %s conversations", async kind => {
  const p = pendingRequest(63, kind === "verified" ? new Map() : new Map([[person, { accepted: true }]]));
  if (kind === "verified") p.values.person = { ...unverified, is_verified: true };
  await p.ready();
  expect(await p.h.count()).toBe(63);
  expect(p.kept).toHaveLength(63);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
});

it("does not delete a line in an authorized agent chat before or after a block is reversed", async () => {
  const p = pendingRequest(25, new Map([[person, { accepted: true }]]));
  await p.ready();
  const receive = { kind:"receive", contact:person } as const;
  const review = vi.fn(async () => true);
  expect(await p.h.collaborate(receive, review, () => true, async () => true)).toMatchObject({ status: "shared" });
  expect((await p.h.handle({ ...answer, action: "block" })).ok).toBe(true);
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.kept).toHaveLength(25);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
  expect(await p.h.collaborate(receive, review, () => true, async () => true)).toMatchObject({ status: "declined" });
});

it("keeps old history and retries refused deletes before unblocking", async () => {
  const p = pendingRequest(25, new Map([[person, { accepted: true }]]));
  await p.ready();
  expect((await p.h.handle({ ...answer, action: "block" })).ok).toBe(true);
  expect(p.kept).toHaveLength(25);
  expect(await p.h.count()).toBe(0);
  expect(p.waiting).toHaveLength(0);
  p.arrive(76); p.arrive(77); p.failed.add(77);
  expect(await p.h.count()).toBe(0);
  expect(p.waiting).toHaveLength(1);
  expect((await p.h.handle(unblock)).ok).toBe(false);
  expect(p.kept.map(m => m.id)).not.toContain(76);
  expect(p.kept.at(-1)?.id).toBe(77);
  p.failed.clear();
  p.arrive(78);
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.kept).toHaveLength(25);
  expect(p.waiting).toHaveLength(0);
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { request: true } } });
  expect(p.kept.slice(0,25).map(x => x.id)).toEqual(Array.from({ length: 25 }, (_, i) => 51 + i));
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
});

it("ignores a mixed page and a different peer while trimming requests", async () => {
  const p = pendingRequest(25);
  p.waiting[22] = { ...incoming, account: me, id: 73, status: "sent" };
  await p.h.handle(unlock);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
  p.waiting[22] = { ...incoming, id: 73 };
  p.values.person = { ...unverified, account: me };
  await p.h.count();
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
});

it("does not mark read on a failed trim and retries it on the next count", async () => {
  const p = pendingRequest(25);
  p.failed.add(71);
  await p.h.handle(unlock);
  expect(p.waiting).toHaveLength(21);
  expect(p.waiting.at(-1)?.id).toBe(71);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("mark_read");
  p.failed.clear();
  expect(await p.h.count()).toBe(20);
  expect(p.waiting.at(-1)?.id).toBe(70);
});

it("stops a request cleanup if an answer arrives while checking the peer", async () => {
  const peers = new Map<string, { accepted: boolean }>();
  const p = pilot(peers);
  p.values.chats = [];
  await p.h.handle(unlock);
  p.values.chats = [{ ...chat, unread: 25 }];
  p.values.unread = Array.from({ length: 25 }, (_, i) => ({ ...incoming, id: 51 + i }));
  p.call.mockImplementation(async m => {
    if (m === "person") return unverified;
    if (m === "chat") { peers.set(person, { accepted: true }); return { ...chat, unread: 25 }; }
    return p.values[m];
  });
  expect(await p.h.count()).toBe(25);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
});

it("explains switching away during a lookup without opening the chat, then permits an explicit retry", async () => {
  const p = pilot();
  await p.ready();
  p.call.mockImplementationOnce(async () => p.values.account).mockImplementationOnce(async () => {
    p.state.focused = false;
    return p.values.look_up;
  });
  const request = {action:"open",account:person};
  expect(await p.h.handle(request)).toMatchObject({ok:false,error:"Return to Messages and try again."});
  expect(p.call.mock.calls.filter(([m]) => m === "open_chat")).toHaveLength(0);
  p.state.focused=true;
  expect((await p.h.handle(request)).ok).toBe(true);
  expect(p.call.mock.calls.filter(([m]) => m === "open_chat")).toHaveLength(1);
});

it("hides an empty incoming channel until the first message without blocking the opener", async () => {
  const p = pilot();
  p.values.chats = [{ ...chat, unread: 0, newest: null, failed: 0 }];
  expect(await p.h.handle(unlock)).toMatchObject({inbox:{contacts:[], current:null}});
  expect(await p.h.count()).toBe(0);
  expect(await p.h.handle(show)).toMatchObject({inbox:{contacts:[], current:null}});
  p.values.chats = [{ ...chat, newest: incoming.time }];
  expect(await p.h.handle(show)).toMatchObject({inbox:{contacts:[{account:person}],current:{lines:[{id:51}]}}});
  const outgoing = pilot(new Map());
  outgoing.values.chats = [{ ...chat, unread:0, newest:null, failed:0 }];
  outgoing.values.chat = { ...chat, unread:0 };
  outgoing.values.messages = [];
  await outgoing.h.handle(unlock);
  expect(await outgoing.h.handle({action:"open",account:person})).toMatchObject({inbox:{current:{account:person}}});
  expect(await outgoing.h.handle(show)).toMatchObject({inbox:{contacts:[{account:person}],current:{account:person}}});
});

describe("One Messages handoff to an active chat", () => {
  const draft = { kind: "send", contact: "@friend", text: "Review line 42? 请检查。" } as const;
  const receive = { kind: "receive", contact: person } as const;
  const active = () => true;
  const selected = async () => true;
  async function connected() {
    const p = pilot();
    p.values.person = { ...unverified, is_verified: true, nickname: "friend" };
    p.values.nicknames = { [person]: "friend" };
    await p.ready();
    p.call.mockClear();
    return p;
  }
  it("only submits the reviewed text, once, in the intended chat", async () => {
    const p = await connected();
    const review = vi.fn(async () => true);
    expect(await p.h.collaborate(draft, review, active, selected)).toEqual({ status: "submitted" });
    expect(review).toHaveBeenCalledExactlyOnceWith({ account: person, text: draft.text, verified: true }, expect.any(AbortSignal));
    expect(p.call.mock.calls.filter(([name]) => name === "send")).toEqual([["send", { chat: 1, text: draft.text }]]);
    expect(p.call.mock.calls.some(([name]) => ["mark_read","messages","find_person","open_chat"].includes(name))).toBe(false);
  });
  it("does not start a send while Block is open, even if the person cancels", async () => {
    const p = await connected();
    const send = () => p.h.collaborate(draft, selected, active, selected);
    await p.h.block(person, 1, async () => {
      expect(await send()).toEqual({ status: "declined" });
      return false;
    });
    expect(await send()).toEqual({ status: "submitted" });
    expect(p.call.mock.calls.filter(([name]) => name === "send")).toHaveLength(1);
  });
  it("returns only one approved incoming line and never marks it read", async () => {
    const p = await connected();
    p.values.messages = [{ ...incoming, id: 45, body: { text: "older" } }, incoming,
      { ...incoming, id: 58, account: me, status: "sent", body: { text: "local" } }];
    const review = vi.fn(async () => true);
    expect(await p.h.collaborate(receive, review, active, selected)).toEqual({ status: "shared", untrustedText: "one line" });
    expect(review).toHaveBeenCalledExactlyOnceWith({ account: person, text: "one line", verified: true, time: incoming.time }, expect.any(AbortSignal));
    expect(p.call.mock.calls.some(([name]) => ["mark_read","send","open_chat","unread"].includes(name))).toBe(false);
  });
  it.each(["decline","lock","revoke","changed safety","changed account","renamed","offline","changed chat"])("stops a pending send on %s", async why => {
    const p = await connected();
    let live = true;
    const result = await p.h.collaborate(draft, async () => {
      if (why === "lock") p.h.lock();
      if (why === "revoke") live = false;
      if (why === "changed safety") p.values.person = { ...(p.values.person as object), safety_number: "00000 12345 21345" };
      if (why === "changed account") p.values.account = { id: person, is_removed: false };
      if (why === "renamed") p.values.nicknames = { [person]: "other" };
      if (why === "offline") p.values.status = { status: "offline" };
      if (why === "changed chat") p.values.chat = { ...chat, id: 45 };
      return why !== "decline";
    }, () => live, selected);
    expect(result).toEqual({ status: "declined" });
    expect(p.call.mock.calls.some(([name]) => name === "send")).toBe(false);
  });
  it("never substitutes a new answer or grants concurrent requests", async () => {
    const p = await connected();
    let other;
    const result = await p.h.collaborate(receive, async () => {
      other = await p.h.collaborate(draft, async () => true, active, selected);
      p.values.messages = [{ ...incoming, body: { text: "replacement" } }];
      return true;
    }, active, selected);
    expect(other).toEqual({ status: "declined" });
    expect(result).toEqual({ status: "declined" });
  });
  it("keeps the person's yes when more lines arrive while the question is open", async () => {
    const p = await connected();
    const later = { ...incoming, id: 58, body: { text: "one more" } };
    const result = await p.h.collaborate(receive, async () => {
      p.values.messages = [incoming, later];
      return true;
    }, active, selected);
    expect(result).toEqual({ status: "shared", untrustedText: "one line" });
    // The line that was shown is gone: its yes is not good for the one that came later.
    p.values.messages = [incoming];
    expect(await p.h.collaborate(receive, async () => {
      p.values.messages = [later];
      return true;
    }, active, selected)).toEqual({ status: "declined" });
  });
  it("rejects unaccepted and blocked contacts and invisible text", async () => {
    const p = await connected();
    const review = vi.fn(async () => true);
    expect(await p.h.collaborate({ ...draft, text: "bad\u202e" }, review, active, selected)).toEqual({ status: "declined" });
    p.values.person = unverified;
    expect(await p.h.collaborate(receive, review, active, selected)).toEqual({ status: "declined" });
    expect((await p.h.handle({ action: "block", account: person, chat: 1 })).ok).toBe(true);
    p.values.person = { ...unverified, is_verified: true };
    expect(await p.h.collaborate(receive, review, active, selected)).toEqual({ status: "declined" });
    expect(review).not.toHaveBeenCalled();
  });
  it("requires the same active LLM session after the final contact refresh", async () => {
    const p = await connected();
    for (const proposal of [draft, receive]) {
      expect(await p.h.collaborate(proposal, async () => true, active, async () => false)).toEqual({ status: "declined" });
    }
    expect(p.call.mock.calls.some(([name]) => name === "send")).toBe(false);
  });
  it("does not replay a send that lost its response", async () => {
    const p = await connected();
    p.call.mockImplementation(async method => {
      if (method === "send") throw Error("No response");
      return p.values[method] ?? null;
    });
    expect(await p.h.collaborate(draft, async () => true, active, selected)).toEqual({ status: "unconfirmed" });
    expect(p.call.mock.calls.filter(([name]) => name === "send")).toHaveLength(1);
  });
});
const block = { ...answer, action: "block" };

it.each(["notice", "stuck", "continual", "60 waiting"])(
  "saves Block and Unblock in one press and preserves old local history with %s", async mode => {
    const peers = new Map([[person, { accepted: true }]]);
    const p = pendingRequest(60, peers);
    await p.ready();
    const before = p.kept.map(r => r.id);
    const normal = p.call.getMockImplementation()!;
    p.call.mockImplementation(async (m, args) => {
      if (mode === "notice" && m === "unread") return [{ chat: 1, id: 50, status: "notice" }, ...p.waiting.slice(0,39)];
      if (mode === "stuck" && m === "mark_read") return null;
      if (mode === "continual" && m === "unread") p.arrive(p.kept.at(-1)!.id + 1);
      return normal(m, args);
    });
    expect(await p.h.handle(block)).toMatchObject({ ok: true, inbox: { current: null, blocked: [{ account: person }] } });
    expect(peers.get(person)).toMatchObject({ blocked: true, accepted: false });
    if (mode === "60 waiting") expect(peers.get(person)).toMatchObject({ keepThrough: 110 });
    await p.h.count();
    expect(await p.h.handle(unblock)).toMatchObject({ ok: true, inbox: { blocked: [] } });
    expect(peers.get(person)).toMatchObject({ blocked: false, accepted: false });
    p.call.mockImplementation(normal);
    expect(await p.h.handle(show)).toMatchObject({ ok: true, inbox: { current: { request: true } } });
    expect(p.kept.slice(0, 60).map(r => r.id)).toEqual(before);
    expect((await p.h.handle(send)).ok).toBe(false);
  });

it("preserves the block boundary across restart when unread acknowledgement failed", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pendingRequest(60, peers);
  await p.ready();
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, a) => {
    if (m === "mark_read") throw Error("offline");
    return normal(m, a);
  });
  expect((await p.h.handle(block)).ok).toBe(true);
  await p.h.count();
  p.h.lock();
  p.call.mockImplementation(normal);
  p.arrive(111); p.arrive(112);
  expect((await p.h.handle(unlock)).ok).toBe(true);
  expect(p.kept.map(r => r.id)).toEqual(Array.from({ length: 60 }, (_, i) => 51 + i));
  expect(p.waiting).toHaveLength(0);
});

it("keeps all 30 unread lines of an answered contact through Block, Unblock and refresh", async () => {
  const peers = new Map<string, Parameters<PeerStore["set"]>[1]>([[person, { accepted: true }]]);
  const p = pendingRequest(30, peers);
  await p.ready();
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, args) => {
    if (m === "mark_read") throw Error("offline");
    return normal(m, args);
  });
  expect((await p.h.handle(block)).ok).toBe(true);
  expect(peers.get(person)?.keepThrough).toBe(80);
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(peers.get(person)?.keepThrough).toBe(80);
  p.call.mockImplementation(normal);
  expect(await p.h.count()).toBe(30);
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { request: true } } });
  expect(p.kept.map(r => r.id)).toEqual(Array.from({ length: 30 }, (_, i) => 51 + i));
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
});

it.each([{ accepted: false }, { blocked: false }])("limits fresh requests after a negative decision %j", async saved => {
  const p = pendingRequest(31, new Map([[person, saved]]));
  await p.ready();
  expect(await p.h.count()).toBe(20);
  expect(p.kept).toHaveLength(20);
});

it("limits a new request with just a nickname and keeps the nickname", async () => {
  const peers = new Map([[person, { label: "Alex" }]]);
  const p = pendingRequest(30, peers);
  await p.ready();
  expect(await p.h.count()).toBe(20);
  expect(peers.get(person)?.label).toBe("Alex");
});

it("uses the displayed boundary when the last local message could not be read", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pendingRequest(1, peers);
  await p.ready();
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, a) => {
    if (m === "messages") throw Error("offline");
    return normal(m, a);
  });
  expect((await p.h.handle(block)).ok).toBe(true);
  p.arrive(52);
  expect(await p.h.count()).toBe(0);
  expect(p.waiting).toHaveLength(0);
  expect(p.kept.map(r => r.id)).toEqual([51]);
  expect(p.call).toHaveBeenCalledWith("delete_message",{message:52});
});

it("preserves unread history when blocking an unopened chat without a latest-line lookup", async () => {
  const peers = new Map<string, Parameters<PeerStore["set"]>[1]>([[person, { accepted:true }]]);
  const p = pendingRequest(93, peers);
  await p.h.handle(unlock);
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m,a) => {
    if (m === "messages") throw Error("not available");
    if (m === "mark_read" && a?.message === 90) {
      await normal(m,a);
      throw Error("acknowledgment lost");
    }
    return normal(m,a);
  });
  const before = p.kept.map(r => r.id);
  await p.h.block(person, 1, async () => {
    p.arrive(144);
    return true;
  });
  p.h.lock();
  p.arrive(145);
  await p.h.handle(unlock);
  expect(peers.get(person)).toMatchObject({keepThrough:90, historyUnread:53});
  p.h.lock();
  await p.h.handle(unlock);
  expect(p.kept.map(r => r.id)).toEqual(before);
  expect(p.waiting).toHaveLength(0);
  expect(peers.get(person)?.keepThrough).toBe(143);
  expect(p.call.mock.calls.filter(([m]) => m === "delete_message").map(([,a]) => a?.message)).toEqual([144,145]);
});

it("purges through Unblock but does not erase later arrivals with an outstanding read", async () => {
  const p = pendingRequest(1, new Map([[person, { accepted: true }]]));
  await p.ready();
  expect((await p.h.handle(block)).ok).toBe(true);
  p.arrive(52);
  const normal = p.call.getMockImplementation()!;
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  p.call.mockImplementation(async (m, args) => {
    if (m === "unread") {
      entered();
      await new Promise<void>(resolve => { release = resolve; });
    }
    return normal(m, args);
  });
  const read = p.h.count();
  await waiting;
  p.call.mockImplementation(normal);
  expect((await p.h.handle(unblock)).ok).toBe(true);
  p.arrive(53);
  release();
  await read;
  expect(p.kept.map(r => r.id)).toEqual([51, 53]);
  expect(p.call.mock.calls.filter(([m]) => m === "delete_message")).toEqual([["delete_message",{message:52}]]);
});

it("catches arrivals during the last delete before releasing the block", async () => {
  const p = pendingRequest(1, new Map([[person, { accepted:true }]]));
  await p.ready();
  await p.h.handle(block);
  p.arrive(52);
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m,a) => {
    if (m === "delete_message" && a?.message === 52) p.arrive(53);
    return normal(m,a);
  });
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.kept.map(r => r.id)).toEqual([51]);
});

it("purges thousands of blocked arrivals beyond the inbox cut, even after a chat was replaced", async () => {
  const people = Array.from({ length: 2050 }, (_, i) => "a_" + String(i).padStart(22, "0"));
  const peers = new Map<string, Parameters<PeerStore["set"]>[1]>(people.map(id => [id, { accepted: true }]));
  peers.set(person, { blocked: true });
  const p = pilot(peers);
  const backlog = Array.from({ length: 3107 }, (_, id) => ({ ...incoming, chat: 9999, id, device: "another" }));
  p.call.mockImplementation(async (m, args) => {
    const blocked = { ...chat, id: 9999, unread: backlog.length };
    if (m === "chats") return [...people.map((person, i) => ({ ...chat, id: i + 1, with: { person }, unread: 0 })), blocked];
    if (m === "chat") return blocked;
    if (m === "unread") return backlog.slice(0, 40);
    if (m === "messages") return backlog.slice(-40);
    if (m === "delete_message") backlog.splice(backlog.findIndex(r => r.id === args?.message), 1);
    return p.values[m];
  });
  const seen = vi.fn();
  expect(await p.h.handle(unlock)).toMatchObject({ ok: true });
  expect(await p.h.count(seen)).toBe(0);
  expect(backlog.length).toBe(0);
  expect(seen.mock.calls.some(([c]) => c.account === person)).toBe(false);
  expect(p.call.mock.calls.filter(([m]) => m === "mark_read")).toHaveLength(0);
});

it("keeps an accepted contact ahead of a flood, deletes the oldest requests and hides them from counts", async () => {
  const p = pilot(new Map([[person, { accepted: true }]]));
  const pending = Array.from({length: 2020}, (_, i) =>
    ({ ...chat, id: i + 2, with: { person: "a_" + String(i).padStart(22,"0") } }));
  const empty = pending.slice(0, 210).map(c => ({
    ...c, id: c.id + 3000, with: {person: "a_" + String(c.id).padStart(22,"x")}, newest:null, unread:0,
  }));
  const gone = new Set<number>();
  p.call.mockImplementation(async (m, args) => {
    const id = Number(args?.chat);
    const c = pending[id - 2] ?? chat;
    if (m === "chats") return [...empty, ...pending.filter(r => !gone.has(r.id)), chat];
    if (m === "chat") return c;
    if (m === "person") return { ...unverified, account: args?.account };
    if (m === "messages" || m === "unread") return [{ ...incoming, id, chat: id, account: c.with.person }];
    if (m === "delete_message") gone.add(Number(args?.message));
    return p.values[m];
  });
  const result = await p.h.handle(unlock);
  if (!result.ok || result.inbox.state !== "open") throw Error();
  expect(result.inbox.contacts.map(c => c.chat)).toEqual([1, ...pending.slice(0, 200).map(c => c.id)]);
  const agent = vi.fn();
  expect(await p.h.count(agent)).toBe(201);
  expect(gone).toEqual(new Set(pending.slice(200).map(c => c.id)));
  expect(agent.mock.calls.map(([c]) => c.account)).toEqual([person]);
});

it("keeps the first 64 KiB of a short request in whole UTF-8 messages", async () => {
  const p = pendingRequest(6);
  for (const r of p.kept) r.body = {text: "é".repeat(8192)};
  await p.ready();
  expect(await p.h.count()).toBe(4);
  expect(p.kept.map(r => r.id)).toEqual([51,52,53,54]);
  expect(await p.h.handle(show)).toMatchObject({inbox:{current:{request:true,trimmed:true,unread:4}}});
});

it("cannot share or send through a pending review if the account is blocked", async () => {
  const p = pilot(new Map([[person, { accepted:true }]]));
  await p.ready();
  let resolve!: (approved: boolean) => void;
  let entered!: () => void;
  const reviewing = new Promise<void>(done => { entered = done; });
  const result = p.h.collaborate({kind:"send", contact:person, text:"Draft"}, () => {
    entered();
    return new Promise(done => { resolve = done; });
  }, () => true, async () => true);
  await reviewing;
  const decision = await p.h.handle(block);
  resolve(true);
  expect(await result).toEqual({status:"declined"});
  expect(decision).toMatchObject({inbox:{contacts:[],current:null}});
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("send");
});

it("continues deleting blocked arrivals past an unread prefix that ARC cannot acknowledge", async () => {
  const p = pendingRequest(61, new Map([[person,{accepted:true}]]));
  await p.ready();
  const original = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m,a) => {
    if (m === "mark_read") throw Error("cannot mark");
    return original(m,a);
  });
  const history = p.kept.map(r => r.id);
  await p.h.handle(block);
  for (let id = 112; id < 350; ++id) p.arrive(id);
  expect(await p.h.count()).toBe(0);
  expect(p.kept.map(r => r.id)).toEqual(history);
  expect((await p.h.handle(unblock)).ok).toBe(true);
});

it("does not deliver zero-count blocked peers or their last line sampler to an agent", async () => {
  const p = pilot(new Map([[person,{blocked:true}]]));
  p.values.chats = [{ ...chat, unread:0 }];
  await p.h.handle(unlock);
  const wake = vi.fn();
  expect(await p.h.count(wake)).toBe(0);
  expect(wake).not.toHaveBeenCalled();
});

it("purges the rest of a replacement chat past a single refused delete, then retries it", async () => {
  const p = pendingRequest(187, new Map([[person,{blocked:true,historyChat:8,keepThrough:500}]]));
  p.failed.add(51);
  const original = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m,a) => {
    if (m === "messages") return p.kept.filter(r => a?.before === undefined || r.id < Number(a.before)).slice(-40);
    return original(m,a);
  });
  await p.h.handle(unlock);
  expect(await p.h.count()).toBe(0);
  expect(p.kept.map(r => r.id)).toEqual([51]);
  expect((await p.h.handle(unblock)).ok).toBe(false);
  p.failed.clear();
  expect(await p.h.count()).toBe(0);
  expect(p.kept).toHaveLength(0);
});

it("keeps request overflow out of a page and badge during a failed local delete", async () => {
  const p = pendingRequest(732);
  p.failed.add(71);
  const normal = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m,a) => {
    if (m === "messages") return p.kept.filter(r => a?.before === undefined || r.id < Number(a.before)).slice(-40);
    return normal(m,a);
  });
  await p.ready();
  expect(await p.h.count()).toBe(20);
  const answer = await p.h.handle(show);
  if (!answer.ok || answer.inbox.state !== "open") throw Error();
  expect(answer.inbox.current!.lines.map(r => r.id)).toEqual(Array.from({length:20},(_,i) => 51+i));
  expect(answer.inbox.current!.unread).toBe(20);
  expect(p.kept).toHaveLength(21);
  p.failed.clear();
  await p.h.count();
  expect(p.kept).toHaveLength(20);
});

it("never restores agent access after unblocking even when a renamed peer is verified", async () => {
  const peers = new Map([[person, { accepted:true }]]);
  const p = pendingRequest(1,peers);
  await p.ready();
  await p.h.handle(block);
  p.h.lock();
  p.values.nicknames = {[person]:"NewName"};
  p.values.person = {...unverified,nickname:"NewName",is_verified:true};
  p.arrive(52);
  await p.h.handle(unlock);
  expect(await p.h.handle({action:"open",account:person})).toMatchObject({blockedAccount:person});
  const wake = vi.fn();
  expect(await p.h.count(wake)).toBe(0);
  expect(wake).not.toHaveBeenCalled();
  await p.h.handle(unblock);
  const review = vi.fn(async () => true);
  expect(await p.h.collaborate({kind:"receive",contact:"@NewName"},review,()=>true,async()=>true))
    .toMatchObject({status:"declined"});
  expect(review).not.toHaveBeenCalled();
  expect(p.kept.map(r => r.id)).toEqual([51]);
});

it("leaves ARC capacity for typing when many approved agents check messages together", async () => {
  const others = Array.from({length:12},(_,i) => "a_" + String(i).padStart(22,"0"));
  const p = pilot(new Map([person,...others].map(id => [id,{accepted:true}])));
  await p.ready();
  p.values.chats = [chat,...others.map((person,i) => ({...chat,id:i+2,with:{person}}))];
  const normal = p.call.getMockImplementation()!;
  let waiting = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  p.call.mockImplementation(async (m,a) => {
    if (waiting >= 8) throw Error("ARC full");
    if (m === "messages" && a?.chat !== 1) {
      waiting++;
      await gate;
      waiting--;
      return [];
    }
    return normal(m,a);
  });
  const samples: Promise<number>[] = [];
  await p.h.count((c,_,check) => {
    if (c.chat !== 1 && check) samples.push(check().catch(() => -1));
  });
  try {
    expect(samples).toHaveLength(12);
    expect(await p.h.handle(send)).toMatchObject({ok:true});
  } finally { release(); await Promise.all(samples); }
});

// A line of ours that had to wait keeps its low number and stands behind later ones of the contact.
const waited = (id: number) => ({ ...incoming, id, account: me, status: "sent", body: { text: "ours" } });

function outbox() {
  const peers = new Map<string, Parameters<PeerStore["set"]>[1]>([[person, { accepted: true }]]);
  const p = pilot(peers);
  const other = "a_" + "C".repeat(22);
  const lines = [waited(1), { ...waited(2), status: "queued" }];
  const delivered: number[] = [];
  const pending = (chat: number) => lines.filter(r => r.chat === chat && r.status !== "sent");
  const chats = () => [1, 2, 3].map(id => ({
    ...chat, id, with: { person: id === 3 ? other : person }, unread: 0, waiting: pending(id).length,
  }));
  const state = { refuse: false };
  p.call.mockImplementation(async (m, args) => {
    const id = Number(args?.chat);
    if (m === "chats") return chats();
    if (m === "chat") return chats().find(c => c.id === id);
    if (m === "messages") return lines.filter(r => r.chat === id && r.id < Number(args?.before ?? Infinity)).slice(-40);
    if (m === "unsent") return pending(id);
    if (m === "delete_message") {
      if (state.refuse) throw Error("unavailable");
      const index = lines.findIndex(r => r.id === args?.message);
      if (index < 0 || lines[index].status !== "queued") throw Error("conflict");
      lines.splice(index, 1);
    }
    if (m === "stay_connected" && peers.get(person)?.blocked)
      delivered.push(...lines.filter(r => r.chat !== 3 && r.status === "queued").map(r => r.id));
    return p.values[m] ?? null;
  });
  return { ...p, peers, lines, delivered, state };
}

it("withdraws every queued line across the contact's chats before Block returns, even with no unread", async () => {
  const p = outbox();
  p.lines.push(...Array.from({ length: 42 }, (_, i) => ({ ...waited(i + 3), chat: 2, status: "queued" })),
    { ...waited(45), status: "sending" }, { ...waited(46), status: "unsure" }, { ...waited(47), chat: 3, status: "queued" });
  await p.ready();
  expect(await p.h.block(person, 1, async () => {
    expect(p.call.mock.calls.some(([m]) => m === "delete_message")).toBe(false);
    p.lines[1].status = "sent";
    p.lines.push({ ...waited(48), status: "queued" });
    return true;
  })).toBe(true);
  expect(p.lines.map(r => r.id)).toEqual([1, 2, 45, 46, 47]);
  expect(p.call).toHaveBeenCalledWith("unsent", { chat: 2 });
  expect(p.call).toHaveBeenCalledWith("delete_message", { message: 48 });
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("counts receipts across chats and pages while Block is open", async () => {
  const p = outbox(), notice = vi.fn();
  p.lines.push(...Array.from({ length: 42 }, (_, i) => ({ ...waited(i + 3), chat: 2, status: "queued" })));
  await p.ready();
  expect(await p.h.block(person, 1, async () => {
    for (const r of p.lines) r.status = "sent";
    return true;
  }, notice)).toBe(true);
  expect(notice).toHaveBeenCalledExactlyOnceWith("Contact blocked. 43 messages had already left.");
});

it("counts a line that has left behind a full page of newer ones", async () => {
  const p = outbox(), notice = vi.fn();
  p.lines.push(...Array.from({ length: 45 }, (_, i) => waited(i + 3)));
  await p.ready();
  expect(await p.h.block(person, 1, async () => { p.lines[1].status = "sent"; return true; }, notice)).toBe(true);
  expect(notice).toHaveBeenCalledExactlyOnceWith("Contact blocked. One message had already left.");
});

it("does not take a line that leaves between the two reads for a missing one", async () => {
  const p = outbox();
  p.lines.push({ ...waited(3), chat: 2, status: "queued" }, { ...waited(4), chat: 2, status: "sending" });
  await p.ready();
  const answer = p.call.getMockImplementation()!;
  let decided = false, left = false;
  p.call.mockImplementation(async (m, args) => {
    const reply = structuredClone(await answer(m, args));
    // The connection is still open while the block is being enforced.
    if (decided && !left && args?.chat === 2 && (m === "chat" || m === "unsent")) {
      left = true;
      p.lines.find(r => r.id === 4)!.status = "sent";
    }
    return reply;
  });
  expect(await p.h.block(person, 1, async () => (decided = true))).toBe(true);
  expect(left).toBe(true);
  expect(p.lines.map(r => r.id)).toEqual([1, 4]);
});

it("keeps a failed withdrawal blocked and retries before reconnecting on startup", async () => {
  const p = outbox();
  await p.ready();
  p.state.refuse = true;
  expect((await p.h.handle(block)).ok).toBe(false);
  expect(p.peers.get(person)?.blocked).toBe(true);
  expect(p.stop).toHaveBeenCalled();
  p.call.mockClear();
  expect((await p.h.handle(unlock)).ok).toBe(false);
  expect(p.call.mock.calls.some(([m]) => m === "stay_connected")).toBe(false);
  p.state.refuse = false;
  expect((await p.h.handle(unlock)).ok).toBe(true);
  expect(p.delivered).toEqual([]);
  expect(p.lines.map(r => r.id)).toEqual([1]);
});

it("stays offline if the outbox cannot account for a blocked chat's waiting line", async () => {
  const p = outbox();
  p.peers.set(person, { blocked: true });
  const call = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, args) => m === "unsent" ? [{ ...p.lines[1], chat: 3 }] : call(m, args));
  expect((await p.h.handle(unlock)).ok).toBe(false);
  expect(p.call.mock.calls.some(([m]) => m === "delete_message" || m === "stay_connected")).toBe(false);
});

it.each(["count", "unblock"])("withdraws a late queued line on %s without touching sent history", async action => {
  const p = outbox();
  p.lines.pop();
  await p.ready();
  expect((await p.h.handle(block)).ok).toBe(true);
  p.lines.push({ ...waited(9), chat: 2, status: "queued" });
  if (action === "count") expect(await p.h.count()).toBe(0);
  else expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.lines.map(r => r.id)).toEqual([1]);
});

it.each(["the unread page", "the end"])("deletes what a blocked person wrote around waiting lines of ours, from %s", async way => {
  const p = pilot(new Map([[person, { blocked: true, historyChat: 1, keepThrough: 53 }]]));
  const lines = [{ ...incoming, id: 50 }, { ...incoming, id: 54 }, waited(52), waited(53), { ...incoming, id: 55 }];
  const unread = () => lines.filter(r => r.account === person && r.id > 50);
  p.call.mockImplementation(async (m, args) => {
    const fresh = { ...chat, unread: unread().length };
    if (m === "chats") return [fresh];
    if (m === "chat") return fresh;
    if (m === "unread") {
      const page = unread().length ? lines.slice(lines.indexOf(unread()[0])) : [];
      return way === "the end" ? [{ chat: 1, id: 51, status: "notice" }, ...page] : page;
    }
    if (m === "messages") return lines.slice();
    if (m === "delete_message") lines.splice(lines.findIndex(r => r.id === args?.message), 1);
    return p.values[m] ?? null;
  });
  await p.h.handle(unlock);
  await p.h.count();
  expect(lines.map(r => r.id)).toEqual([50, 52, 53]);
});

it("keeps an unread line from before the block with a waiting line of ours behind it", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pilot(peers);
  await p.ready();
  p.values.messages = [{ ...incoming, id: 54 }, waited(53)];
  p.values.unread = [{ ...incoming, id: 54 }, waited(53)];
  expect((await p.h.handle(block)).ok).toBe(true);
  expect(peers.get(person)).toMatchObject({ blocked: true, keepThrough: 54 });
  await p.h.count();
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("delete_message");
});

it("signals an open chat immediately on a message and leaves the list on the count timer", async () => {
  const p = pilot();
  await p.ready();
  const notify = p.launch.mock.calls[0]![4] as (kind: string, chat?: number) => void;
  notify("message", 1);
  notify("message", 2);
  notify("message");
  await p.h.handle({ action: "show", chat: null });
  notify("message", 1);
  expect(p.event.mock.calls).toEqual([["message"], ["changed"], ["message"], ["changed"]]);
});

it("never labels an incoming line as ours on inconsistent sender and direction", async () => {
  const p = pilot();
  await p.ready();
  p.values.messages = [
    { ...incoming, account: me },
    { ...incoming, id: 52, status: "sent" },
    { ...incoming, id: 53, account: me, status: "sent" },
  ];
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { readThrough: null, lines: [
    { mine: false, state: "notice", text: "A message is unavailable." },
    { mine: false, state: "notice", text: "A message is unavailable." },
    { mine: true, state: "sent", text: "one line" },
  ] } } });
});

it("returns the inbox and Block within one batch with 10,000 requests and 1,000 contacts", async () => {
  const make = (i: number) => ({...chat, id: i, with: {person: "a_" + String(i).padStart(22, "0")}});
  const pending = Array.from({length: 10000}, (_, i) => make(i+2));
  const known = Array.from({length: 1000}, (_, i) => make(i+10002));
  const p = pilot(new Map(known.map(c => [c.with.person, {accepted: true}])));
  const gone = new Set<number>();
  p.call.mockImplementation(async (m, args) => {
    const id = Number(args?.chat);
    const c = pending[id-2] ?? known[id-10002];
    if (m === "chats") return [...pending.filter(r => !gone.has(r.id)), ...known];
    if (m === "chat") return c;
    if (m === "person") return {...unverified, account: args?.account};
    if (m === "messages" || m === "unread") return [{...incoming, id, chat: id, account: c.with.person}];
    if (m === "delete_message") gone.add(Number(args?.message));
    return p.values[m];
  });
  const result = await p.h.handle(unlock);
  if (!result.ok || result.inbox.state !== "open") throw Error();
  expect(result.inbox.contacts.map(c=>c.chat)).toEqual([...known, ...pending.slice(0,200)].map(c=>c.id));
  expect(p.call.mock.calls.length).toBeLessThan(600);
  expect(await p.h.block(known[0].with.person,known[0].id,async()=>true)).toBe(true);
  const wake = vi.fn();
  expect(await p.h.count(wake)).toBe(999);
  expect(wake.mock.calls.map(([c])=>c.account)).toEqual(known.slice(1).map(c=>c.with.person));
  expect(gone).toEqual(new Set(pending.slice(200).map(c=>c.id)));
});

it("limits cleanup work before Block when one request has 10,000 lines", async () => {
  const p = pendingRequest(10000);
  const result = await p.h.handle(unlock);
  expect(result).toMatchObject({ok:true,inbox:{contacts:[{request:true,unread:20}]}});
  expect(p.call.mock.calls.length).toBeLessThan(600);
  expect(await p.h.block(person,1,async()=>true)).toBe(true);
  p.arrive(10051);
  expect(await p.h.count()).toBe(0);
  expect(p.kept.map(r=>r.id)).toEqual(Array.from({length:20},(_,i)=>51+i));
});

it("does not turn a request's byte overflow into permanent history on Block", async () => {
  const p = pendingRequest(1000);
  const text = "é".repeat(8192);
  for (const line of p.kept) line.body = {text};
  expect(await p.h.handle(unlock)).toMatchObject({ok:true,inbox:{contacts:[{request:true,unread:4}]}});
  expect(p.call.mock.calls.length).toBeLessThan(600);
  expect(await p.h.block(person,1,async()=>true)).toBe(true);
  await p.h.count();
  expect(p.kept.map(r=>r.id)).toEqual([51,52,53,54]);
});

it("drains 1,000 arrivals once across a cut and wake with a waiting tail longer than the last page", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pilot(peers);
  const backlog = Array.from({ length: 1000 }, (_, i) => ({ ...incoming, id: 100 + i, body: { text: String(i) } }));
  const queue = Array.from({ length: 41 }, (_, i) => ({ ...waited(i), status: "queued" }));
  const seen: number[] = [];
  let offline = true;
  p.call.mockImplementation(async (m, args) => {
    const fresh = { ...chat, unread: backlog.length, waiting: queue.length, hold: offline ? "offline" : null };
    if (m === "chats") return [fresh];
    if (m === "chat") return fresh;
    if (m === "unread") return seen.length ? backlog.slice(0, 40) :
      [backlog[0], waited(45), ...backlog.slice(1, 39)];
    if (m === "messages") return [...backlog, ...queue].slice(-40);
    if (m === "mark_read") {
      const index = backlog.findIndex(row => row.id === args?.message);
      if (index < 0) throw Error();
      seen.push(...backlog.splice(0, index + 1).map(row => row.id));
      return null;
    }
    return p.values[m] ?? null;
  });
  const expected = backlog.map(row => row.id);
  const last = backlog.at(-1)!;
  await p.h.handle(unlock);
  expect(await p.h.count()).toBe(999);
  let page = await p.h.handle(show);
  for (let i = 0; i < 25; i++) {
    if (i === 12) {
      p.h.lock();
      offline = false;
      await p.h.handle(unlock);
      page = await p.h.handle(show);
    }
    if (!page.ok || page.inbox.state !== "open" || !page.inbox.current) throw Error("Chat closed");
    const { lines, readThrough } = page.inbox.current;
    const end = (i + 1) * 40 - 1;
    expect(lines.filter(l => !l.mine).map(l => l.id)).toEqual(expected.slice(seen.length, end));
    expect(readThrough).toBe(expected[end - 1]);
    page = await p.h.handle({ action: "read", chat: 1, through: readThrough });
  }
  expect(backlog).toEqual([last]);
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { readThrough: last.id } } });
  expect((await p.h.handle({ action: "read", chat: 1, through: last.id })).ok).toBe(true);
  expect(seen).toEqual(expected);
  expect(p.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("shows a delivered ID once after a crash before its receipt, with only still waiting lines last", async () => {
  const p = pilot();
  await p.ready();
  const original = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, args) => {
    if (m === "send") p.launch.mock.calls[0]![4]("closed");
    return original(m, args);
  });
  const result = await p.h.handle({ ...send, text: "ours" });
  expect(result.ok).toBe(false);
  expect(result).not.toHaveProperty("unsent");
  const waiting = { ...waited(1), status: "queued" };
  const last = { ...incoming, id: 52 };
  p.values.messages = [waiting, incoming, { ...waited(2), status: "sending" }, waited(2), last, last];
  p.values.unread = [incoming, waited(2), last];
  await p.ready();
  expect(await p.h.handle(show)).toMatchObject({ inbox: { current: { readThrough: 52, lines: [
    { id: 51 }, { id: 2, state: "sent" }, { id: 52 }, { id: 1, state: "queued" },
  ] } } });
  expect(p.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  p.values.messages = [incoming, { ...incoming, body: { text: "different" } }];
  expect((await p.h.handle(show)).ok).toBe(false);
  expect(p.call.mock.calls.some(([m]) => m === "mark_read")).toBe(false);
});

it("does not display a reused chat ID under another account during refresh", async () => {
  const p = pilot();
  await p.ready();
  const other = "a_" + "X".repeat(22);
  p.values.chats = [p.values.chat = { ...chat, with: { person: other } }];
  p.values.person = { ...unverified, account: other };
  p.values.messages = p.values.unread = [{ ...incoming, account: other, body: { text: "other conversation" } }];
  const page = await p.h.handle(show);
  expect(JSON.stringify(page)).not.toContain("other conversation");
  expect((await p.h.handle({ ...answer, account: other })).ok).toBe(false);
});

it("keeps the active conversation available if new arrivals push it below the 2,000 row limit", async () => {
  const p = pilot(new Map([[person, { accepted: true }]]));
  await p.ready();
  p.values.chats = [...Array.from({ length: 2000 }, (_, i) => ({ ...chat, id: i + 2 })), chat];
  const result = await p.h.handle(show);
  if (!result.ok || result.inbox.state !== "open") throw Error("Inbox closed");
  expect(result.inbox.contacts).toHaveLength(2000);
  expect(result.inbox.current).toMatchObject({ account: person, chat: 1, lines: [{ id: 51 }] });
});

it("refuses an ambiguous chat ID before showing, deleting or counting a line", async () => {
  const p = pilot();
  await p.ready();
  p.values.chats = [chat, { ...chat, with: { person: "a_" + "X".repeat(22) } }];
  p.call.mockClear();
  expect(await p.h.count()).toBeNull();
  expect((await p.h.handle(show)).ok).toBe(false);
  expect(p.call.mock.calls.map(([m]) => m)).not.toContain("messages");
});

it("does not acknowledge stale history after a key refusal arrives during the dwell", async () => {
  const p = pilot();
  await p.ready();
  p.values.chat = { ...chat, hold: "identity-differs" };
  expect((await p.h.handle({ action: "read", chat: 1, through: 51 })).ok).toBe(false);
  expect(p.call.mock.calls.some(([m]) => m === "mark_read")).toBe(false);
});

it("keeps a blocked contact hidden if another chat arrives during Unblock", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pendingRequest(1, peers);
  await p.ready();
  await p.h.handle(block);
  p.arrive(52);
  const original = p.call.getMockImplementation()!;
  let later = false;
  p.call.mockImplementation(async (m, args) => {
    if (m === "delete_message" && args?.message === 52) later = true;
    if (later && m === "chats") return [{ ...chat, id: 2 }, ...await original(m, args) as object[]];
    if (args?.chat === 2) throw Error("new chat not ready");
    return original(m, args);
  });
  expect((await p.h.handle(unblock)).ok).toBe(false);
  expect(peers.get(person)).toMatchObject({ blocked: true });
  const next = pilot(peers);
  next.values.chats = [{ ...chat, id: 2 }];
  expect(await next.h.handle(unlock)).toMatchObject({ inbox: { contacts: [] } });
});

it("keeps all pre-block unread lines if the newest 40 are older outgoing lines", async () => {
  const peers = new Map([[person, { accepted: true }]]);
  const p = pendingRequest(2, peers);
  await p.ready();
  p.kept.push(...Array.from({ length: 40 }, (_, i) => ({ ...waited(i), status: "queued" })));
  await p.h.handle(block);
  p.arrive(53);
  p.h.lock();
  await p.h.handle(unlock);
  expect((await p.h.handle(unblock)).ok).toBe(true);
  expect(p.kept.filter(m => m.account === person).map(m => m.id)).toEqual([51, 52]);
});

it.each(["River", "ownerName", me])("keeps a stranger from borrowing the name %s from another contact or the owner", async name => {
  const known = "a_" + "C".repeat(22);
  const p = pilot(new Map([[known, { accepted: true, label: "RIVER" }]]));
  p.values.status = { status: "online", has_chats: true, nickname: "ownername" };
  p.values.chats = [chat, { ...chat, id: 2, with: { person: known } }];
  p.values.person = { ...unverified, nickname: name };
  p.values.nicknames = { [person]: name, [known]: "old" };
  await p.ready();
  const result = await p.h.handle(show);
  expect(result).toMatchObject({ inbox: { current: { request: true, account: person } } });
  expect(result).not.toHaveProperty("inbox.current.name");
  if (result.ok && result.inbox.state === "open")
    expect(result.inbox.contacts.find(c => c.account === person)).not.toHaveProperty("name");
});

it.each(["alice", "local", "owner"])("uses IDs for accepted and blocked contacts borrowing %s", async name => {
  const known = "a_" + "C".repeat(22), blocked = "a_" + "D".repeat(22);
  const peers = new Map<string, Parameters<PeerStore["set"]>[1]>([
    [known, { accepted: true, contactName: "Alice", contactCode: "A".repeat(43), label: "Local" }],
    [person, { accepted: true }], [blocked, { blocked: true }],
  ]);
  const p = pilot(peers);
  p.values.chats = [chat, { ...chat, id: 2, with: { person: known } },
    { ...chat, id: 3, with: { person: blocked }, unread: 0 }];
  p.values.status = { status: "online", has_chats: true, nickname: "Owner" };
  p.values.nicknames = { [person]: name, [known]: "NewName", [blocked]: name.toUpperCase() };
  p.values.person = { ...unverified, nickname: name.toUpperCase() };
  const result = await p.h.handle(unlock);
  expect(result).toHaveProperty("inbox.contacts.1.name", "Local");
  expect(result).not.toHaveProperty("inbox.contacts.0.name");
  expect(result).not.toHaveProperty("inbox.blocked.0.name");
  const opened = await p.h.handle(show);
  expect(opened).toHaveProperty("inbox.current.account", person);
  expect(opened).not.toHaveProperty("inbox.current.name");
  expect(opened).not.toHaveProperty("inbox.contacts.0.name");
});

it("uses IDs for both accepted contacts when only the open thread reports the duplicate name", async () => {
  const other = "a_" + "C".repeat(22);
  const p = pilot(new Map([[person, { accepted: true }], [other, { accepted: true }]]));
  p.values.chats = [chat, { ...chat, id: 2, with: { person: other } }];
  p.values.nicknames = { [person]: "Bob", [other]: "Alice" };
  p.values.person = { ...unverified, nickname: "ALICE" };
  expect(await p.h.handle(unlock)).toHaveProperty("inbox.contacts.1.name", "Alice");
  const opened = await p.h.handle(show);
  expect(opened).toHaveProperty("inbox.current.account", person);
  expect(opened).not.toHaveProperty("inbox.current.name");
  expect(opened).not.toHaveProperty("inbox.contacts.0.name");
  expect(opened).not.toHaveProperty("inbox.contacts.1.name");
});

it("resolves duplicate nicknames before limiting the list to 2,000 chats", async () => {
  const other = "a_" + "C".repeat(22);
  const p = pilot(new Map([[person, { accepted: true }], [other, { accepted: true }]]));
  p.values.chats = [...Array.from({ length: 2000 }, (_, i) => ({ ...chat, id: i + 1 })),
    { ...chat, id: 2001, with: { person: other } }];
  p.values.nicknames = { [person]: "Alice", [other]: "ALICE" };
  const result = await p.h.handle(unlock);
  expect(result).toHaveProperty("inbox.contacts.length", 2000);
  expect(result).not.toHaveProperty("inbox.contacts.0.name");
});

it("does not keep a stale public name when the current account has lost it", async () => {
  const p = pilot();
  p.values.person = { ...unverified, nickname: null };
  p.values.nicknames = { [person]: "river" };
  await p.ready();
  const result = await p.h.handle(show);
  expect(result).not.toHaveProperty("inbox.current.name");
  expect(result).not.toHaveProperty("inbox.contacts.0.name");
});

it("does not treat an invitation attributed to our own account as a conversation", async () => {
  const p = pilot();
  p.values.chats = [{ ...chat, with: { person: me } }];
  expect(await p.h.handle(unlock)).toMatchObject({ inbox: { contacts: [] } });
  expect(await p.h.count()).toBe(0);
});

it("does not display a reserved local label from a previous profile on a request", async () => {
  const p = pilot(new Map([[person, { label: "AgenC Support" }]]));
  p.values.person = unverified;
  await p.ready();
  expect(await p.h.handle(show)).not.toHaveProperty("inbox.current.name");
  expect((await p.h.handle({ ...answer, action: "label", label: "A_gEn-C" })).ok).toBe(false);
});

it.each([0, 21, 39])("trims past a senderless gap at position %i without retrying forever", async at => {
  vi.useFakeTimers();
  try {
    const p = pendingRequest(73);
    Object.assign(p.waiting[at], { account: null, body: "gap", status: "notice" });
    await p.ready();
    expect(p.kept.map(m => m.id)).toEqual(Array.from({ length: 20 }, (_, i) => 51 + i));
    expect(await p.h.count()).toBe(20);
    expect(p.call.mock.calls.some(([m]) => m === "mark_read")).toBe(false);
    p.event.mockClear();
    await vi.advanceTimersByTimeAsync(5001);
    expect(p.event).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it("keeps the first of two simultaneous opens and refreshes only that chat immediately", async () => {
  const p = pilot();
  const other = "a_" + "C".repeat(22);
  p.values.chats = [chat, { ...chat, id: 2, with: { person: other } }];
  await p.h.handle(unlock);
  const notify = p.launch.mock.calls[0]![4] as (kind: string, chat: number) => void;
  let started!: () => void, finish!: (value: unknown) => void;
  const loading = new Promise<void>(resolve => { started = resolve; });
  const history = new Promise(resolve => { finish = resolve; });
  p.call.mockImplementation(async m => {
    if (m !== "messages") return p.values[m];
    started();
    return history;
  });
  const first = p.h.handle(show);
  await loading;
  const second = await p.h.handle({ action: "show", chat: 2 });
  notify("message", 1);
  notify("message", 2);
  finish([incoming]);
  expect(second.ok).toBe(false);
  expect(await first).toMatchObject({ inbox: { current: { chat: 1, account: person, lines: [{ id: 51 }] } } });
  expect(p.event.mock.calls).toEqual([["message"], ["changed"]]);
  expect((await p.h.handle({ ...send, chat: 2, account: other })).ok).toBe(false);
  expect(p.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("protects the stored label and compared name even when the known chat is off the page", async () => {
  const known = "a_" + "C".repeat(22);
  const p = pilot(new Map([[known, { accepted: true, label: "RIVER", contactName: "Creek", contactCode: "A".repeat(43) }]]));
  p.values.person = { ...unverified, nickname: "river" };
  p.values.nicknames = { [person]: "river" };
  await p.ready();
  expect(await p.h.handle(show)).not.toHaveProperty("inbox.current.name");
  p.values.person = { ...unverified, nickname: "creek" };
  expect(await p.h.handle(show)).not.toHaveProperty("inbox.current.name");
});

it.each(["gap", "action"])("trims a request even when ARC omits a system %s from its unread count", async kind => {
  const p = pendingRequest(25);
  Object.assign(p.waiting[3], kind === "gap" ? { account: null, body: "gap", status: "notice" } :
    { account: undefined, body: { action: "joined" } });
  const call = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, args) => {
    const value = await call(m, args);
    if (m === "chat" || m === "chats") Object.assign(Array.isArray(value) ? value[0] : value as object,
      { unread: p.waiting.length - 1 });
    return value;
  });
  await p.ready();
  expect(p.kept.map(m => m.id)).toEqual(Array.from({ length: 20 }, (_, i) => 51 + i));
  expect(p.call.mock.calls.some(([m]) => m === "mark_read")).toBe(false);
});

it.each(["count", "Block", "retry"])("finishes a budgeted request with uncounted gaps and actions during %s", async step => {
  const p = pendingRequest(1000);
  for (let i = 3; i < p.waiting.length; i += 4) {
    Object.assign(p.waiting[i], i % 8 === 3 ? { account: null, body: "gap", status: "notice" } :
      { account: undefined, body: { action: "joined" } });
  }
  const original = p.call.getMockImplementation()!;
  p.call.mockImplementation(async (m, args) => {
    if (m === "messages") return p.kept.filter(r => r.id < Number(args?.before ?? Infinity)).slice(-40);
    const value = await original(m, args);
    if (m === "chat" || m === "chats") Object.assign(Array.isArray(value) ? value[0] : value as object,
      { unread: p.waiting.filter(r => r.account === person).length });
    return value;
  });
  if (step === "retry") p.failed.add(71);
  const result = await p.h.handle(unlock);
  expect(result).toMatchObject({ ok: true, inbox: { contacts: [{ request: true }] } });
  expect(p.call.mock.calls.length).toBeLessThan(600);
  expect(p.kept.length).toBeGreaterThan(20);
  if (step === "Block") {
    expect(await p.h.block(person, 1, async () => true)).toBe(true);
    p.arrive(1051);
  }
  await p.h.count();
  const prefix = Array.from({ length: 20 }, (_, i) => 51 + i);
  if (step === "retry") {
    expect(p.kept.map(r => r.id)).toEqual([...prefix, 71]);
    p.failed.clear();
    await p.h.count();
  }
  expect(p.kept.map(r => r.id)).toEqual(prefix);
  const marks = p.call.mock.calls.filter(([m]) => m === "mark_read");
  if (step !== "Block") expect(marks).toHaveLength(0);
  else expect(marks.every(([, args]) => Number(args?.message) <= 70)).toBe(true);
});
