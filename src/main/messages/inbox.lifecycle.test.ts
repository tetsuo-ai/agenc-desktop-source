import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { InboxHost } from "./inbox.js";
import type { Session } from "./process.js";

const me = "a_" + "A".repeat(22);
const peer = "a_" + "B".repeat(22);
const unlock = { action: "unlock", create: false, passphrase: "local test phrase" };
const show = { action: "show", chat: 2 };
const read = { action: "read", chat: 2, through: 11 };
const send = { action: "send", chat: 2, text: "example", account: peer };
const line = {
  chat: 2, id: 11, account: peer, status: "received", differs: false,
  body: { text: "first" }, time: "2026-12-24T18:30:00.000Z",
};

function fixture(focused = () => true) {
  const descriptor = createHash("sha256").update("test").digest("hex");
  const chat = { with: { person: peer }, id: 2, unread: 1, waiting: 0, state: "active", hold: null };
  const values: Record<string, unknown> = {
    settings: { route: "direct", relay: "test" },
    account: { id: me, is_removed: false },
    status: { status: "online", has_chats: true },
    chats: [chat], chat, retention: { retention: "until-read" },
    person: { account: peer, is_verified: true, safety_number: "12345 67890 12345", has_new_identity: false },
    unread: [line], messages: [line],
  };
  const call = vi.fn<Session["call"]>(async (method) => values[method] ?? null);
  const event = vi.fn();
  const stop = vi.fn();
  const events: ((kind: string) => void)[] = [];
  const host = new InboxHost(
    { route: () => "direct", home: "unused", path: "unused", pins: { descriptor, arc: descriptor } },
    event, focused,
    async (_setup, _secret, _create, signal, notify) => {
      events.push(notify);
      signal.addEventListener("abort", stop);
      return { call, stop };
    },
  );
  async function ready() {
    expect((await host.handle(unlock)).ok).toBe(true);
    return host.handle(show);
  }
  const methods = () => call.mock.calls.map(([m]) => m);
  return { host, call, values, methods, ready, events, stop, event };
}

it.each(["account", "stay_connected", "chats", "status", "retention"])(
  "unwinds failed unlock at %s and permits a fresh unlock", async (failure) => {
    const p = fixture();
    p.call.mockImplementation(async (m) => {
      if (m === failure) throw new Error("local diagnostic");
      return p.values[m];
    });
    const result = await p.host.handle(unlock);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("local diagnostic");
    expect(p.stop).toHaveBeenCalledOnce();
    expect((await p.host.handle(show)).ok).toBe(false);
    p.call.mockImplementation(async (m) => p.values[m]);
    await p.ready();
  },
);

it("forgets restore state and ignores late events from a closed helper", async () => {
  const p = fixture();
  await p.ready();
  const old = p.events[0]!;
  old("restored");
  expect(await p.host.handle(show)).toMatchObject({ inbox: { restored: true } });
  old("closed");
  await p.host.handle(unlock);
  old("restored");
  old("closed");
  expect(await p.host.handle(show)).toMatchObject({ inbox: { restored: false, state: "open" } });
  expect(p.stop).toHaveBeenCalledOnce();
});

it.each(["lock", "closed"])("never dispatches after %s during the final send check", async (reason) => {
  const p = fixture();
  await p.ready();
  p.call.mockImplementation(async (m) => {
    if (m === "chat") {
      if (reason === "lock") p.host.lock();
      else p.events[0]!("closed");
    }
    return p.values[m];
  });
  expect(await p.host.handle(send)).toMatchObject({ ok: false, unsent: true });
  expect(p.methods()).not.toContain("send");
  expect(p.methods().at(-1)).toBe("chat");
});

it("discards a late send reply without claiming it was unsent or replaying it", async () => {
  const p = fixture();
  await p.ready();
  p.call.mockImplementation(async (m) => {
    if (m === "send") p.events[0]!("closed");
    return p.values[m];
  });
  const result = await p.host.handle(send);
  expect(result.ok).toBe(false);
  expect(result).not.toHaveProperty("unsent");
  expect(p.methods().at(-1)).toBe("send");
  await p.ready();
  expect(p.methods().filter((m) => m === "send")).toHaveLength(1);
});

it.each([null, { id: peer, is_removed: false }, { id: me, is_removed: true }])(
  "locks if the unlocked account disappears, changes or is removed (%j)", async (account) => {
    const p = fixture();
    await p.ready();
    p.values.account = account;
    expect((await p.host.handle(send)).ok).toBe(false);
    expect(p.event).toHaveBeenCalledWith("lock");
    expect(p.methods()).not.toContain("send");
  },
);

it.each([
  { body: "gap" }, { differs: true }, { body: { action: "first" } },
  { account: me }, { account: null }, { status: "queued" },
])("cannot acknowledge a non-displayable incoming row (%j)", async (change) => {
  const p = fixture();
  p.values.messages = p.values.unread = [{ ...line, ...change }];
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: null } } });
  expect((await p.host.handle(read)).ok).toBe(false);
  expect(p.methods()).not.toContain("mark_read");
});

it.each([
  [{ ...line, body: { text: "edited" } }], [{ ...line, account: me }], [line, line],
  [{ ...line, id: 10 }, line], [{ ...line, differs: true }], [{ ...line, chat: 3 }],
])("rechecks the exact unread page immediately before deletion (%#)", async (...changed) => {
  const p = fixture();
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 11 } } });
  p.values.unread = changed;
  expect((await p.host.handle(read)).ok).toBe(false);
  expect(p.methods()).not.toContain("mark_read");
});

it("shows and acknowledges only the first page of a backlog", async () => {
  const p = fixture();
  p.values.chat = { ...(p.values.chat as object), unread: 80 };
  p.values.unread = Array.from({ length: 40 }, (_, i) => ({ ...line, id: i + 1 }));
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 40 } } });
  expect(p.call).not.toHaveBeenCalledWith("messages", { chat: 2, limit: 40 });
  expect((await p.host.handle({ ...read, through: 40 })).ok).toBe(true);
  expect(p.call).toHaveBeenCalledWith("mark_read", { chat: 2, message: 40 });
});

it("does not copy arbitrary metadata into message timestamps", async () => {
  const p = fixture();
  p.values.messages = [{ ...line, time: "private diagnostic" }];
  const result = await p.ready();
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain("private diagnostic");
});

it("aborts a read if the helper closes during confirmation", async () => {
  const p = fixture();
  await p.ready();
  p.call.mockImplementation(async (m) => {
    if (m === "unread") p.events[0]!("closed");
    return p.values[m];
  });
  expect((await p.host.handle(read)).ok).toBe(false);
  expect(p.methods().at(-1)).toBe("unread");
  expect(p.methods()).not.toContain("mark_read");
});

it("locks after enrollment if the first connection fails and never repeats account creation", async () => {
  const p = fixture();
  p.values.account = null;
  expect(await p.host.handle(unlock)).toMatchObject({ inbox: { state: "enroll" } });
  p.call.mockImplementation(async (m) => {
    if (m === "create_account") p.values.account = { id: me, is_removed: false };
    if (m === "stay_connected") throw new Error("private diagnostic");
    return p.values[m];
  });
  const enroll = {
    action: "enroll", name: "test", password: "example test input", history: "until-read",
  };
  expect((await p.host.handle(enroll)).ok).toBe(false);
  expect(p.stop).toHaveBeenCalledOnce();
  expect((await p.host.handle(enroll)).ok).toBe(false);
  p.call.mockImplementation(async (m) => p.values[m]);
  await p.ready();
  expect(p.methods().filter((m) => m === "create_account")).toHaveLength(1);
});

it("rejects a chat returned for a different contact", async () => {
  const p = fixture();
  await p.ready();
  const other = "a_" + "C".repeat(22);
  p.values.look_up = { account: other };
  p.values.open_chat = { chat: 2 };
  expect((await p.host.handle({ action: "open", account: other })).ok).toBe(false);
  expect(p.methods().at(-1)).toBe("retention");
});

it("can read two incoming lines separated by an exact copy of our sent reply", async () => {
  const p = fixture();
  const reply = { ...line, id: 12, account: me, status: "sent", body: { text: "my reply" } };
  const last = { ...line, id: 13, body: { text: "their reply" } };
  p.values.chat = { ...(p.values.chat as object), unread: 2 };
  p.values.messages = p.values.unread = [line, reply, last];
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 13 } } });
  expect((await p.host.handle({ ...read, through: 13 })).ok).toBe(true);
  expect(p.call).toHaveBeenCalledWith("mark_read", { chat: 2, message: 13 });
});

it("never marks through a changed outgoing line between two incoming ones", async () => {
  const p = fixture();
  const reply = { ...line, id: 12, account: me, status: "sent", body: { text: "my reply" } };
  const last = { ...line, id: 13 };
  p.values.messages = p.values.unread = [line, reply, last];
  await p.ready();
  p.values.unread = [line, { ...reply, body: { text: "changed" } }, last];
  expect((await p.host.handle({ ...read, through: 13 })).ok).toBe(false);
  expect(p.methods()).not.toContain("mark_read");
});

it("registers without an invitation, rejects old forms, then unlocks without registering twice", async () => {
  const p = fixture();
  p.values.account = null;
  expect(await p.host.handle(unlock)).toMatchObject({ inbox: { state: "enroll" } });
  const enroll = { action: "enroll", name: "test", password: "example test input", history: "until-read" };
  expect((await p.host.handle({...enroll, invitation: "obsolete"})).ok).toBe(false);
  expect(p.methods()).not.toContain("create_account");
  p.call.mockImplementation(async (m) => {
    if (m === "create_account") p.values.account = { id: me, is_removed: false };
    return p.values[m];
  });
  const result = await p.host.handle(enroll);
  expect(result).toMatchObject({ok:true,inbox:{state:"open",account:me}});
  expect(p.call).toHaveBeenCalledWith("create_account", {credentials:{name:enroll.name,password:enroll.password},device_name:"Desktop"});
  p.host.lock();
  await p.ready();
  expect(p.methods().filter(m => m === "create_account")).toHaveLength(1);
});

it("returns a newly made profile to Unlock when focus moves during setup", async () => {
  let focused = true;
  const p = fixture(() => focused);
  p.values.account = null;
  p.call.mockImplementation(async (m) => {
    if (m === "settings") focused = false;
    return p.values[m];
  });
  const reply = await p.host.handle({ ...unlock, create: true });
  expect(reply).toMatchObject({ ok: false, reopen: true, error: expect.stringContaining("Unlock") });
  expect(p.stop).toHaveBeenCalledOnce();
  expect(p.methods()).not.toContain("create_account");
  focused = true;
  p.call.mockImplementation(async (m) => p.values[m]);
  expect(await p.host.handle(unlock)).toMatchObject({ ok: true, inbox: { state: "enroll" } });
});

it.each([true, false])("checks an unconfirmed signup only after unlock, account saved %s", async (saved) => {
  const p = fixture();
  const prior = p.values.account;
  p.values.account = null;
  expect(await p.host.handle(unlock)).toMatchObject({ inbox: { state: "enroll" } });
  p.call.mockImplementation(async (m) => {
    if (m === "create_account") {
      if (saved) p.values.account = prior;
      throw new Error("private diagnostic");
    }
    return p.values[m];
  });
  const signup = { action: "enroll", name: "test", password: "example test input", history: "7" };
  const reply = await p.host.handle(signup);
  expect(reply).toMatchObject({ ok: false, reopen: true, error: expect.stringContaining("Unlock") });
  expect(JSON.stringify(reply)).not.toContain("private diagnostic");
  expect(p.stop).toHaveBeenCalledOnce();
  expect((await p.host.handle(signup)).ok).toBe(false);
  expect(await p.host.handle(unlock)).toMatchObject({ inbox: { state: saved ? "open" : "enroll" } });
  expect(p.methods().filter(m => m === "create_account")).toHaveLength(1);
});

it("leaves a bad signup form editable before an account request is sent", async () => {
  const p = fixture();
  p.values.account = null;
  await p.host.handle(unlock);
  const bad = await p.host.handle({action:"enroll",name:"bad name", password:"example test input",history:"7"});
  expect(bad.ok).toBe(false);
  expect(bad).not.toHaveProperty("reopen");
  expect(p.stop).not.toHaveBeenCalled();
  expect(p.methods()).not.toContain("create_account");
});

it.each(["blur", "already blurred", "replaced pane", "contact changed", "lock"])(
  "finishes only a focused send from the same document after %s", async reason => {
    let focused = true, live = true;
    const p = fixture(() => focused);
    await p.ready();
    if (reason === "already blurred") focused = false;
    p.call.mockImplementation(async m => {
      if (m === "chat") {
        focused = false;
        if (reason === "replaced pane") live = false;
        if (reason === "lock") p.host.lock();
        if (reason === "contact changed") return { ...p.values.chat as object, with:{person:me} };
      }
      return p.values[m];
    });
    const result = await p.host.handle(send, () => live);
    if (reason === "blur") {
      expect(result.ok).toBe(true);
      expect(p.methods().filter(m => m === "send")).toHaveLength(1);
    } else {
      expect(result).toMatchObject({ok:false,unsent:true});
      expect(p.methods()).not.toContain("send");
    }
  },
);

it.each([
  "Hello there!", "¿Dónde estás?", "你好，世界！", "مَرْحَبًا\u061c",
  "שלום \u2067(123)\u2069 עולם\u200f", "می\u200cخواهم یک شعر", "👩🏽‍🚀 ❤️‍🔥 🏳️‍🌈 1️⃣",
])("keeps ordinary writing in %s and reads the original line endings", async text => {
  const p = fixture();
  const lines = [text, "one\r\ntwo\rthree", "\u2068Alex\u2069\u200e"].map((text, i) =>
    ({ ...line, id: 11 + i, body: { text } }));
  p.values.messages = p.values.unread = lines;
  const result = await p.ready();
  expect(result).toMatchObject({ inbox: { current: { readThrough: 13, lines: [
    { text: text.replace(/\p{Bidi_Control}/gu, "") }, { text: "one\ntwo\nthree" }, { text: "Alex" },
  ] } } });
  expect(JSON.stringify(result)).not.toMatch(/hidden|�/);
  expect((await p.host.handle({ ...read, through: 13 })).ok).toBe(true);
});

it("strips forced direction even in Hebrew and counts hidden code points separately", async () => {
  const p = fixture();
  const text = "שלום\u202aA\u202bB\u202cC\u202dD\u202eE";
  p.values.messages = p.values.unread = [{ ...line, body: { text } },
    { ...line, id: 12, body: { text: "\u2068a\u2069\u{e0041}\u200d\u0007b" } }];
  const result = await p.ready();
  expect(result).toMatchObject({ inbox: { current: { lines: [
    { text: "שלוםABCDE" }, { text: "ab", hidden: 3 },
  ], readThrough: 12 } } });
  expect(JSON.stringify(result)).not.toContain("\u{e0041}");
});

it("bounds stacked marks and gaps in the selectable text", async () => {
  const p = fixture();
  const text = "a" + "\u0301".repeat(500) + "\n".repeat(5000) + "b";
  p.values.messages = p.values.unread = [{ ...line, body: { text } }];
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 11, lines: [
    { text: "a" + "\u0301".repeat(8) + "\n[4999 empty lines]\nb" },
  ] } } });
});

it.each([["a\r\nb", "a\nb"], ["a\u200bb", "ab"], ["bad\0", "other\0"], ["\u200b", "\u200c"]])(
  "rechecks raw content even when the displayed lines match (%#)", async (text, changed) => {
    const p = fixture();
    p.values.messages = p.values.unread = [{ ...line, body: { text } }];
    const shown = await p.ready();
    expect(shown).toMatchObject({ inbox: { current: { readThrough: 11 } } });
    expect(JSON.stringify(shown)).not.toContain(JSON.stringify(text));
    p.values.unread = [{ ...line, body: { text: changed } }];
    expect((await p.host.handle(read)).ok).toBe(false);
    expect(p.methods()).not.toContain("mark_read");
  },
);

it("reads an unavailable body after its notice has been shown", async () => {
  const p = fixture();
  p.values.messages = p.values.unread = [{ ...line, body: "unreadable" }];
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 11, lines: [
    { state: "notice", text: "A message is unavailable." },
  ] } } });
  expect((await p.host.handle(read)).ok).toBe(true);
  expect(p.call).toHaveBeenCalledWith("mark_read", { chat: 2, message: 11 });
});

it("matches the sender and status of a notice as well as the text", async () => {
  const p = fixture();
  const body = { text: "bad\0" };
  p.values.messages = p.values.unread = [{ ...line, body }];
  expect(await p.ready()).toMatchObject({ inbox: { current: { readThrough: 11 } } });
  for (const change of [{account:me}, {status:"queued"}, {differs:true}]) {
    p.values.messages = [{ ...line, body, ...change }];
    expect(await p.host.handle(show)).toMatchObject({ inbox: { current: { readThrough: null } } });
  }
});

it("bounds empty lines even with ordinary direction marks in right-to-left text", async () => {
  const p = fixture();
  const text = "שלום" + "\n\u200f".repeat(2000) + "עולם";
  p.values.messages = p.values.unread = [{ ...line, body: { text } }];
  const shown = await p.ready();
  expect(shown).toMatchObject({ inbox: { current: { readThrough: 11, lines: [
    { text: "שלום\n[1999 empty lines]\nעולם" },
  ] } } });
  expect(JSON.stringify(shown)).not.toContain("hidden");
});

it("removes stray direction and format signs inside a multilingual line without splitting its writing", async () => {
  const p = fixture();
  const writing = "👩🏽‍🚀 ❤️‍🔥 🏳️‍🌈 🇹🇭 🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f} สวัสดี 1️⃣ می‌خواهم क्‍ष שלום مَرْحَبًا";
  const body = {text:writing+"\u200e\u200f\u2066A\u2069\u061c\u0600\ue000\u200b\u2800\u{f0000}\u0378\u{10ffff}"};
  p.values.messages = p.values.unread = [{...line,body}];
  expect(await p.ready()).toMatchObject({inbox:{current:{lines:[{text:writing+"A",hidden:7}]}}});
  expect((await p.host.handle(read)).ok).toBe(true);
});

it("does not copy a two million character body into the displayed line's read record", async () => {
  const p = fixture();
  const body = {text:"x".repeat(2_000_000)};
  p.values.messages = p.values.unread = [{...line,body}];
  const shown = await p.ready();
  expect(shown).toMatchObject({inbox:{current:{lines:[{state:"notice"}],readThrough:11}}});
  expect(JSON.stringify(shown).length).toBeLessThan(2000);
  expect((await p.host.handle(read)).ok).toBe(true);
  expect(p.methods()).toContain("mark_read");
});
