import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { InboxHost } from "./inbox.js";
import type { Session } from "./process.js";
import type { Peer } from "./vault.js";

const owner = "a_" + "Z".repeat(22), peer = "a_" + "x".repeat(22);
const code = "A".repeat(43), replacement = "s".repeat(43);
const contact = "agenc:river:" + code;
const target = { chat: 1, account: peer };
const send = { action: "send", text: "hello", ...target };
const check = (text: string) => ({ action: "checkContact", ...target, text });
const open = (account: string) => ({ action: "open", account });
const show = { action: "show", chat: 1 };
const different = { code: "IDENTITY_DIFFERS", detail: "private diagnostic" };

async function setup() {
  const confirmReplacement = vi.fn(async () => true);
  const peers = Object.assign(new Map<string, Peer>([[peer, { accepted: true }]]), { confirmReplacement });
  const person = { account: peer, nickname: "river", has_new_identity: false, code, is_verified: false,
    safety_number: "12345 67890 12345" };
  const chat = { id: 1, with: { person: peer }, unread: 0, waiting: 0, state: "active", hold: null };
  const found = { account: peer };
  const chats = [chat];
  let replaced = false;
  // renewed: the relay shows another key than the helper knew. ARC refuses the lookup until a replacement.
  const state = { older: false, failure: "", focused: true, renewed: false };
  const call = vi.fn<Session["call"]>(async (method, params) => {
    if (method === state.failure) throw different;
    if (state.older && ["identity", "expect_identity"].includes(method)) throw Error("unknown method");
    switch (method) {
      case "settings": return { route: "direct", relay: "fixture" };
      case "account": return { id: owner, is_removed: false };
      case "status": return { status: "online", has_chats: true };
      case "retention": return { retention: "forever" };
      case "find_person": return found;
      case "identity": return { code: "g".repeat(43) };
      case "expect_identity":
        if (params?.replaces === code && params.code === replacement) {
          person.has_new_identity = false;
          person.code = replacement;
          Object.assign(chat, { hold: "identity-differs", state: "broken" });
          replaced = true;
          state.renewed = false;
        }
        if (params?.account !== peer || params.code !== person.code) throw different;
        return null;
      case "look_up":
        if (state.renewed) throw different;
        return { ...person, code: state.older ? undefined : person.code };
      case "person": return { ...person, code: state.older ? undefined : person.code };
      case "accept_identity": person.has_new_identity = false; return null;
      case "chats": return chats;
      case "chat": return chats.find(c => c.id === params?.chat) ?? chat;
      case "nicknames": return { [peer]: person.nickname };
      case "messages": return [];
      case "open_chat":
        if (!chats.length) chats.push(chat);
        if (!replaced) return { chat: 1 };
        if (chats.length === 1) chats.unshift({ ...chat, id: 2, state: "active", hold: null });
        return { chat: 2 };
      default: return null;
    }
  });
  const start = async () => {
    const descriptor = createHash("sha256").update("fixture").digest("hex");
    const host = new InboxHost({ route: () => "direct", home: "unused", path: "unused", pins: { arc: descriptor, descriptor } },
      vi.fn(), () => state.focused, async () => ({ call, stop() {} }), peers);
    expect((await host.backgroundUnlock("temporary test phrase")).ok).toBe(true);
    call.mockClear();
    return host;
  };
  // Without a key to compare, a pasted code goes to ARC, which refuses a wrong one.
  const hide = () => { Object.assign(person, { code: null }); };
  return { host: await start(), start, call, chats, found, person, state, peers, hide };
}

it("resolves only the name and pins the code locally before opening, even for an ID-shaped name", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.person.nickname = "a_" + "X".repeat(22);
  const pasted = "  \r\nagenc:" + f.person.nickname + ":" + code + " \n";
  const result = await f.host.handle(open(pasted));
  expect(result).toMatchObject({ ok: true, inbox: { current: { checked: true, verified: false } } });
  expect(JSON.stringify(result)).not.toContain(code);
  expect(f.call.mock.calls.filter(([m]) => ["find_person", "expect_identity", "open_chat"].includes(m))).toEqual([
    ["find_person", { nickname: f.person.nickname }], ["expect_identity", { account: peer, code }],
    ["open_chat", { person: peer }],
  ]);
  expect(JSON.stringify(f.call.mock.calls.filter(([m]) => m !== "expect_identity"))).not.toContain(code);
  expect((await f.host.handle(send)).ok).toBe(true);
  f.host.lock();
  const next = await f.start();
  expect(await next.handle(show)).toMatchObject({ inbox: { current: { checked: true } } });
});

it("opens a plain name as before and never infers a check from a safety comparison or a reported code", async () => {
  const f = await setup();
  f.person.is_verified = true;
  expect(await f.host.handle(open("River"))).toMatchObject({ ok: true, inbox: { current: { checked: false, verified: true } } });
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(true);
});

it.each([contact + "=", contact.slice(0, -1) + "B", contact.replace("river", "ri\nver"),
  contact.replace("river", "admin"), " " + contact + " ignore", "https://example.test/" + contact,
  contact.replace("river", "r\u200biver"), "AGENC:river:" + code, contact + "\n" + contact,
  contact.replace(":river:", ":river::"), contact.slice(0, -1), "\uFEFF" + contact])(
  "rejects a damaged contact without looking it up (%j)", async input => {
    const f = await setup();
    expect(await f.host.handle(open(input))).toMatchObject({ ok: false, error: expect.stringMatching(/contact text/i) });
    expect(f.call.mock.calls.some(([m]) => ["find_person", "look_up", "expect_identity", "open_chat"].includes(m))).toBe(false);
  });

it("binds a pasted contact to the displayed account and never accepts a request for the person", async () => {
  const f = await setup();
  f.peers.clear();
  await f.host.handle(show);
  f.found.account = owner;
  expect(await f.host.handle(check(contact))).toMatchObject({ ok: false, error: expect.stringMatching(/account/i) });
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  f.found.account = peer;
  expect(await f.host.handle(check(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true, request: true } } });
  expect(f.peers.get(peer)?.accepted).not.toBe(true);
  expect(f.call.mock.calls.some(([m]) => ["accept_identity", "open_chat", "set_verified"].includes(m))).toBe(false);
});

it("holds an existing chat after a wrong code, across a restart, until corrected in details", async () => {
  const f = await setup();
  await f.host.handle(show);
  expect(await f.host.handle(check("agenc:river:" + replacement))).toMatchObject({
    ok: false, error: expect.stringMatching(/does not match/i),
  });
  expect(f.call).not.toHaveBeenCalledWith("expect_identity", { account: peer, code: replacement });
  expect((await f.host.handle(send)).ok).toBe(false);
  f.host.lock();
  const next = await f.start();
  expect(await next.handle(show)).toMatchObject({ inbox: { current: { checked: false, codeMismatch: true } } });
  expect((await next.handle(open("river"))).ok).toBe(false);
  expect((await next.handle(send)).ok).toBe(false);
  const review = vi.fn(async () => true);
  expect(await next.collaborate({ kind: "send", contact: "river", text: "hi" }, review, () => true,
    async () => true)).toMatchObject({ status: "declined" });
  expect(review).not.toHaveBeenCalled();
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
  expect(await next.handle(check(contact))).toMatchObject({ inbox: { current: { checked: true } } });
  expect((await next.handle(send)).ok).toBe(true);
});

it("will not accept a replacement key for a checked contact without fresh matching text in details", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.has_new_identity = true;
  f.person.code = replacement;
  const changed = await f.host.handle(show);
  expect(changed).toMatchObject({ inbox: { current: { checked: false, changed: true, codeMismatch: true } } });
  expect((await f.host.handle({ action: "acceptIdentity", ...target })).ok).toBe(false);
  expect((await f.host.handle(check(contact))).ok).toBe(false);
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity" || m === "send")).toBe(false);
  expect(await f.host.handle(check("agenc:river:" + replacement))).toMatchObject({
    ok: true, inbox: { current: { chat: 2, checked: true, changed: false } },
  });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.filter(([m]) => ["expect_identity", "accept_identity"].includes(m)).at(-1)).toEqual(
    ["expect_identity", { account: peer, code: replacement, replaces: code }]);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect((await f.host.handle({ ...send, chat: 2 })).ok).toBe(true);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { chat: 1, codeMismatch: true } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle({ action: "show", chat: 2 })).toMatchObject({ inbox: { current: { checked: true } } });
});

it("only accepts an unchecked identity after an explicit decision for the same displayed number", async () => {
  const f = await setup();
  f.person.has_new_identity = true;
  await f.host.handle(show);
  f.person.safety_number = "98765 43210 98765";
  expect((await f.host.handle({ action: "acceptIdentity", ...target })).ok).toBe(false);
  await f.host.handle(show);
  expect(await f.host.handle({ action: "acceptIdentity", ...target })).toMatchObject({
    ok: true, inbox: { current: { checked: false, changed: false } },
  });
  expect(f.call.mock.calls.filter(([m]) => m === "accept_identity")).toHaveLength(1);
});

it("catches an unexpected key even without a change flag and keeps sending paused", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.code = replacement;
  expect(await f.host.handle(send)).toMatchObject({ ok: false, unsent: true, error: expect.stringMatching(/does not match/i) });
  f.person.code = code;
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: false, codeMismatch: true } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it.each(["look_up", "open_chat", "send"])("remembers IDENTITY_DIFFERS from %s even if the helper later reports the old key", async method => {
  const f = await setup();
  f.chats.length = 0;
  f.state.failure = method;
  const opened = await f.host.handle(open(contact));
  const result = method === "send" ? await f.host.handle(send) : opened;
  expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/does not match/i) });
  if (method === "send") expect(result).toHaveProperty("unsent", true);
  f.state.failure = "";
  expect((await f.host.handle(open("river"))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(method === "send" ? 1 : 0);
});

it("never silently downgrades a checked contact or a pasted code on an older helper", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.host.lock();
  f.state.older = true;
  const next = await f.start();
  expect(await next.handle(show)).toMatchObject({ inbox: { current: { checked: false, cannotCheck: true } } });
  expect(await next.handle(open(contact))).toMatchObject({ ok: false, error: expect.stringMatching(/cannot check contacts/i) });
  expect((await next.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => ["open_chat", "send"].includes(m))).toBe(false);
});

it("keeps contact text out of outgoing messages and does not interpret it in someone else's words", async () => {
  const f = await setup();
  const words = "My text " + contact;
  const read = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => m === "messages" ? [{ id: 1, chat: 1, account: peer,
    time: "2026-01-01T10:20:00Z", differs: false, status: "received", body: { text: words } }] : read(m, args));
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { lines: [{ text: words }], checked: false } } });
  expect((await f.host.handle({ ...send, text: words })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => ["find_person", "look_up", "expect_identity", "send"].includes(m))).toBe(false);
});

it("lets the person correct a first mismatch in details even when there is no chat yet", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.hide();
  const bad = await f.host.handle(open("agenc:river:" + replacement));
  expect(bad).toMatchObject({ ok: false, checkAccount: peer });
  f.person.code = code;
  const repair = { action: "checkFirstContact", account: peer, text: contact };
  expect((await f.host.handle(open("river"))).ok).toBe(false);
  expect((await f.host.handle({ ...repair, account: owner })).ok).toBe(false);
  expect((await f.host.handle({ ...repair, text: "river" })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => ["send", "open_chat", "accept_identity"].includes(m))).toBe(false);
  expect(await f.host.handle(repair)).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
});

it("does not grant a first-meeting shortcut for a changed key in an existing chat", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.code = replacement;
  await f.host.handle(show);
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: "agenc:river:" + replacement }))
    .toMatchObject({ ok: false, error: expect.stringMatching(/Contact details/) });
  expect((await f.host.handle(send)).ok).toBe(false);
});

it("allows a correction when only an empty thread hidden from the list survived a refusal", async () => {
  const f = await setup();
  f.peers.clear();
  Object.assign(f.chats[0], { newest: null });
  f.state.failure = "open_chat";
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: false, checkAccount: peer });
  f.state.failure = "";
  expect(await f.host.handle({ action: "show", chat: null })).toMatchObject({ inbox: { contacts: [] } });
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: contact }))
    .toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity" || m === "send")).toBe(false);
});

it("does not ignore a different key in the fresh lookup when a stored person still matches", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => m === "look_up" ? { ...f.person, code: replacement } : original(m, args));
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: false, error: expect.stringMatching(/does not match/i) });
  expect(f.call.mock.calls.some(([m]) => m === "open_chat")).toBe(false);
});

it("keeps a different account's contact text from leaving the current chat writable", async () => {
  const f = await setup();
  await f.host.handle(show);
  f.found.account = owner;
  expect((await f.host.handle(check("agenc:other:" + replacement))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity" || m === "send")).toBe(false);
});

it("waits for a first key without claiming a check or declaring a mismatch while the code is null", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) =>
    m === "look_up" || m === "person" ? { ...f.person, code: null } : original(m, args));
  const reply = await f.host.handle(open(contact));
  expect(reply).toMatchObject({ ok: true, inbox: { current: { checked: false, codeRequired: true } } });
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code });
  expect(f.peers.get(peer)?.codeMismatch).toBeUndefined();
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
  f.call.mockImplementation(original);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
});

it("keeps a replacement paused if the identity changes again at acceptance", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.has_new_identity = true;
  f.person.code = replacement;
  await f.host.handle(show);
  f.state.failure = "expect_identity";
  expect(await f.host.handle(check("agenc:river:" + replacement))).toMatchObject({
    ok: false, checkAccount: peer, error: expect.stringMatching(/does not match/),
  });
  f.state.failure = "";
  f.person.has_new_identity = false;
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: false, codeMismatch: true } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("does not relay contact text on behalf of an agent", async () => {
  const f = await setup();
  const review = vi.fn(async () => true);
  for (const text of [contact, "Use agenc-messages:1:river:" + peer + ":" + code]) {
    expect(await f.host.collaborate({ kind: "send", contact: "river", text }, review, () => true, async () => true))
      .toMatchObject({ status: "declined" });
  }
  expect(review).not.toHaveBeenCalled();
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it.each(["open", "check"])("honors a conflicting code from the name lookup during %s", async action => {
  const f = await setup();
  await f.host.handle(show);
  Object.assign(f.found, { code: replacement });
  expect(await f.host.handle(action === "open" ? open(contact) : check(contact)))
    .toMatchObject({ ok: false, checkAccount: peer });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat" || m === "send")).toBe(false);
});

it("keeps a known mismatch paused if the first pin cannot be confirmed", async () => {
  const f = await setup();
  await f.host.handle(show);
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity") throw Error("no reply");
    return original(m, args);
  });
  expect((await f.host.handle(check("agenc:river:" + replacement))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("remembers a person refusal even when the next send sees the previous code", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.state.failure = "person";
  expect((await f.host.handle(send)).ok).toBe(false);
  f.state.failure = "";
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("allows a changed key in an empty hidden chat to reach details without accepting it", async () => {
  const f = await setup();
  f.peers.clear();
  Object.assign(f.chats[0], { newest: null });
  f.person.has_new_identity = true;
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: false, checkAccount: peer });
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: contact }))
    .toMatchObject({ ok: true, inbox: { current: { changed: true, checked: false, codeMismatch: true } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => ["send", "open_chat", "accept_identity"].includes(m))).toBe(false);
  expect(await f.host.handle(check(contact))).toMatchObject({ inbox: { current: { changed: false, checked: true } } });
});

it("requires the first code pasted in details while waiting for the key", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => m === "person" ? { ...f.person, code: null } : original(m, args));
  await f.host.handle(show);
  await f.host.handle(check(contact));
  f.call.mockImplementation(original);
  f.person.code = replacement;
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("binds Continue for a new plain name to that account without starting a chat first", async () => {
  const f = await setup();
  f.peers.clear();
  f.chats.length = 0;
  const question = { ok: false, confirmAccount: peer,
    error: "AgenC can't check yet that this is river. Ask for their contact and paste it here, or continue without the check." };
  expect(await f.host.handle(open("river"))).toMatchObject(question);
  expect(await f.host.handle({ ...open("river"), continueWith: owner })).toMatchObject(question);
  expect(f.call.mock.calls.some(([m]) => ["open_chat", "expect_identity", "send"].includes(m))).toBe(false);
  expect(f.peers.size).toBe(0);
  expect(await f.host.handle({ ...open("river"), continueWith: peer }))
    .toMatchObject({ ok: true, inbox: { current: { checked: false } } });
  expect((await f.host.handle(send)).ok).toBe(true);
  expect((await f.host.handle(open("river"))).ok).toBe(true);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
});

it("keeps a held chat readable and out of waiting, including with a null person code", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  Object.assign(f.person, { code: null, has_new_identity: true, safety_number: null });
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: {
    codeMismatch: true, checked: false, checkingDevice: false, readThrough: null,
    stopped: "This account does not match the contact code. Nothing was sent.",
  } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(check("agenc:river:" + replacement)))
    .toMatchObject({ ok: true, inbox: { current: { chat: 2, checked: true } } });
  expect(f.call.mock.calls.some(([m]) => ["send", "accept_identity"].includes(m))).toBe(false);
});

it.each(["decline", "lock"])("cannot replace a pin after %s, by itself or for an agent", async reason => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.code = replacement;
  f.person.has_new_identity = true;
  await f.host.handle(show);
  const text = "agenc:river:" + replacement;
  expect((await f.host.handle(open(text))).ok).toBe(false);
  const review = vi.fn(async () => true);
  expect(await f.host.collaborate({ kind: "send", text: "hello", contact: "river" }, review, () => true, async () => true))
    .toMatchObject({ status: "declined" });
  expect(review).not.toHaveBeenCalled();
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  f.peers.confirmReplacement.mockImplementationOnce(async () => {
    if (reason === "lock") f.host.lock();
    return reason === "lock";
  });
  expect((await f.host.handle(check(text))).ok).toBe(false);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.peers.get(peer)?.contactCode).toBe(code);
  expect(f.call.mock.calls.some(([m, args]) => m === "send" || m === "accept_identity" || args?.replaces)).toBe(false);
});

for (const restart of [false, true]) {
  it.each(["wrong then right", "right then wrong", "wrong then plain name", "wrong then right declined"])(
    "checks a second paste in New conversation: %s (restart " + restart + ")", async sequence => {
      const f = await setup();
      f.chats.length = 0;
      f.peers.clear();
      const wrong = "agenc:river:" + replacement;
      const rightFirst = sequence === "right then wrong";
      if (!rightFirst) f.hide();
      expect((await f.host.handle(open(rightFirst ? contact : wrong))).ok).toBe(rightFirst);
      f.person.code = code;
      const saved = rightFirst ? code : replacement;
      expect(f.peers.get(peer)?.contactCode).toBe(saved);
      if (restart) f.host.lock();
      const host = restart ? await f.start() : f.host;
      f.call.mockClear();
      if (sequence === "wrong then right declined") f.peers.confirmReplacement.mockResolvedValueOnce(false);
      const input = rightFirst ? wrong : sequence === "wrong then plain name" ? "river" : contact;
      const result = await host.handle(open(input));
      expect(f.call.mock.calls.some(([m]) => ["send", "accept_identity"].includes(m))).toBe(false);
      expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(input === contact ? 1 : 0);
      if (sequence === "wrong then right") {
        expect(result).toMatchObject({ ok: true, inbox: { current: { checked: true, contactName: "river" } } });
        expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([
          ["expect_identity", { account: peer, code, replaces: replacement }],
        ]);
        expect(f.peers.get(peer)).toMatchObject({ contactCode: code, contactName: "river" });
        return;
      }
      expect(result).toMatchObject({ ok: false });
      if (rightFirst) expect(result).toMatchObject({ error: expect.stringMatching(/does not match/) });
      if (input === contact) expect(result).toMatchObject({ error: "Contact unchanged." });
      const plain = input === "river" ? result : await host.handle(open("river"));
      expect(plain).toMatchObject({ ok: false, checkAccount: peer,
        error: "You pasted a contact for this account that does not match. Ask for their contact text and paste it here." });
      expect(f.peers.get(peer)).toMatchObject({ contactCode: saved, codeMismatch: true });
      expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat"].includes(m))).toBe(false);
    });
}

it.each(["key", "directory", "new chat"])("rejects a second paste if the %s changes during the question", async change => {
  const f = await setup();
  const oldChat = f.chats.pop()!;
  f.peers.clear();
  f.hide();
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  f.person.code = code;
  f.peers.confirmReplacement.mockImplementationOnce(async () => {
    if (change === "key") f.person.code = replacement;
    if (change === "directory") Object.assign(f.found, { code: replacement });
    if (change === "new chat") f.chats.push(oldChat);
    return true;
  });
  expect((await f.host.handle(open(contact))).ok).toBe(false);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.peers.get(peer)).toMatchObject({ contactCode: replacement, codeMismatch: true });
  expect(f.call.mock.calls.some(([m, args]) => ["open_chat", "accept_identity", "send"].includes(m) || args?.replaces)).toBe(false);
});

it.each(["empty thread", "lost reply"])("corrects a first paste in New conversation (%s)", async why => {
  const f = await setup();
  f.peers.clear();
  if (why === "empty thread") Object.assign(f.chats[0], { newest: null });
  else {
    f.chats.length = 0;
    const original = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (m, args) => {
      if (m === "expect_identity" && args?.code === replacement) throw Error("Reply lost.");
      return original(m, args);
    });
  }
  f.hide();
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  f.person.code = code;
  f.host.lock();
  const host = await f.start();
  expect(await host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code, replaces: replacement });
  expect(f.call.mock.calls.some(([m]) => ["send", "accept_identity"].includes(m))).toBe(false);
});

it.each([false, true])("asks before correcting a paste rejected by the directory before ARC (restart %s)", async restart => {
  const f = await setup();
  f.chats.length = 0;
  Object.assign(f.found, { code });
  expect(await f.host.handle(open("agenc:river:" + replacement))).toMatchObject({ ok: false, checkAccount: peer });
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  if (restart) f.host.lock();
  const host = restart ? await f.start() : f.host;
  f.peers.confirmReplacement.mockResolvedValueOnce(false);
  expect(await host.handle(open(contact))).toMatchObject({ ok: false, error: "Contact unchanged." });
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat"].includes(m))).toBe(false);
  expect(await host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
  expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
});

it.each(["name lookup", "account lookup", "empty thread"])("leaves nothing behind after a wrong paste for a stranger (%s)", async source => {
  const f = await setup();
  f.peers.clear();
  if (source === "empty thread") Object.assign(f.chats[0], { newest: null });
  else f.chats.length = 0;
  if (source === "name lookup") Object.assign(f.found, { code });
  const wrong = open("agenc:river:" + replacement);
  for (let n = 0; n < 2; n++) {
    const refused = await f.host.handle(wrong);
    expect(refused).toEqual({ ok: false, error: "This account does not match the contact code. Nothing was sent." });
  }
  expect(f.peers.size).toBe(0);
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "accept_identity", "send"].includes(m))).toBe(false);
  // A plain name gets the usual question again.
  expect(await f.host.handle(open("river"))).toMatchObject({ ok: false, confirmAccount: peer });
  expect(await f.host.handle(open(contact)))
    .toMatchObject({ ok: true, inbox: { current: { checked: true, contactName: "river" } } });
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
  expect((await f.host.handle(send)).ok).toBe(true);
});

it.each(["checked", "answered", "with a conversation", "refused by ARC before"])(
  "keeps the pause after a wrong paste for a contact %s", async known => {
    const f = await setup();
    if (known === "checked") expect((await f.host.handle(open(contact))).ok).toBe(true);
    if (known === "answered") f.chats.length = 0;
    if (known === "with a conversation") f.peers.clear();
    if (known === "refused by ARC before") {
      f.peers.clear();
      f.chats.length = 0;
      f.state.failure = "look_up";
    }
    expect(await f.host.handle(open("agenc:river:" + replacement))).toMatchObject({ ok: false, checkAccount: peer });
    f.state.failure = "";
    expect(f.peers.get(peer)).toMatchObject({ codeMismatch: true });
    // Told of a wrong first code, ARC would give up the conversation itself.
    expect(f.call).not.toHaveBeenCalledWith("expect_identity", { account: peer, code: replacement });
    f.host.lock();
    const next = await f.start();
    expect((await next.handle(open("river"))).ok).toBe(false);
    await next.handle(show);
    expect((await next.handle(send)).ok).toBe(false);
    expect(f.call.mock.calls.some(([m]) => ["open_chat", "send"].includes(m))).toBe(false);
  });

it("goes on in the same conversation once the right text follows a wrong paste in New conversation", async () => {
  const f = await setup();
  await f.host.handle(open("River"));
  expect((await f.host.handle(send)).ok).toBe(true);
  expect(await f.host.handle(open("agenc:river:" + replacement))).toMatchObject({ ok: false, checkAccount: peer });
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { codeMismatch: true, stopped: "Sending is paused." } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(check(contact)))
    .toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true, contactName: "river", stopped: "" } } });
  expect((await f.host.handle(send)).ok).toBe(true);
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
});

it("refuses a new code while the relay still shows the saved key, and the right text goes on", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  for (let n = 0; n < 2; n++) {
    expect(await f.host.handle(check("agenc:river:" + replacement)))
      .toMatchObject({ ok: false, error: expect.stringMatching(/does not match/) });
  }
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  expect(f.peers.get(peer)).toMatchObject({ contactCode: code, codeMismatch: true });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(check(contact))).toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
  expect(f.call.mock.calls.some(([m, a]) => m === "accept_identity" || a?.replaces)).toBe(false);
});

it("pauses after a wrong first paste even if the relay does not answer, and never tells ARC", async () => {
  const f = await setup();
  await f.host.handle(open("River"));
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "look_up") throw Error("offline");
    return original(m, args);
  });
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.peers.get(peer)).toMatchObject({ codeMismatch: true });
  expect(f.peers.get(peer)?.contactCode).toBeUndefined();
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
});

it.each(["no key", "no answer"])("tells ARC nothing while neither side can show a key (%s here)", async here => {
  const f = await setup();
  await f.host.handle(open("River"));
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "look_up" || (m === "person" && here === "no answer")) throw Error("offline");
    return m === "person" ? { ...f.person, code: null } : original(m, args);
  });
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  expect(f.peers.get(peer)?.contactCode).toBeUndefined();
  f.call.mockImplementation(original);
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true } } });
});

it("compares a first paste with the relay's key while ARC holds none", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => m === "person" ? { ...f.person, code: null } : original(m, args));
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  expect(f.peers.get(peer)).toMatchObject({ codeMismatch: true });
});

it("tells ARC a first code that only the relay's new key matches", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  let asked = false;
  f.call.mockImplementation(async (m, args) => {
    if (m === "look_up") asked = true;
    return m === "person" && !asked ? { ...f.person, code: replacement } : original(m, args);
  });
  expect((await f.host.handle(open(contact))).ok).toBe(true);
  expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
});

it("asks for no replacement when the relay cannot be asked", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "look_up") throw Error("offline");
    return original(m, args);
  });
  expect((await f.host.handle(check("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  expect(f.peers.get(peer)).toMatchObject({ contactCode: code });
  expect(f.call.mock.calls.some(([, a]) => a?.replaces)).toBe(false);
});

it("corrects a refused code after ARC dropped the key it knew", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.hide();
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  f.person.code = code;
  const original = f.call.getMockImplementation()!;
  let pinned = false;
  f.call.mockImplementation(async (m, args) => {
    const reply = await original(m, args);
    if (m === "expect_identity") pinned = true;
    return m === "person" ? { ...f.person, code: null, has_new_identity: !pinned } : reply;
  });
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: true });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code, replaces: replacement });
  // Not checked, and nothing goes out, until ARC reports the key.
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(false);
  f.call.mockImplementation(original);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
});

it("remembers a first expectation refused by ARC so only deliberate correction can replace it", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.hide();
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  f.person.code = code;
  expect(f.peers.get(peer)).toMatchObject({ contactCode: replacement, codeMismatch: true });
  expect((await f.host.handle({ action: "checkFirstContact", account: peer, text: contact })).ok).toBe(true);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code, replaces: replacement });
});

it("does not mistake ARC code verification for answering a stranger or giving an agent permission", async () => {
  const f = await setup();
  f.peers.clear();
  await f.host.handle(show);
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    const reply = await original(m, args);
    if (m === "expect_identity") f.person.is_verified = true;
    return reply;
  });
  const result = await f.host.handle(check(contact));
  const review = vi.fn(async () => true);
  expect(await f.host.collaborate({ kind: "send", text: "hello", contact: "river" }, review, () => true, async () => true))
    .toMatchObject({ status: "declined" });
  expect(result).toMatchObject({ inbox: { current: { checked: true, request: true } } });
  expect(review).not.toHaveBeenCalled();
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("keeps a requested pin after an unavailable helper so a later plain send cannot skip the check", async () => {
  const f = await setup();
  f.state.older = true;
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(false);
  f.state.older = false;
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("can replace a saved contact in details while the helper still knows the old key", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  Object.assign(f.found, { code });
  f.state.renewed = true;
  expect(await f.host.handle(check("agenc:river:" + replacement)))
    .toMatchObject({ ok: true, inbox: { current: { chat: 2, checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code: replacement, replaces: code });
});

it("refuses an accept-identity action on closed history even without a saved code", async () => {
  const f = await setup();
  f.person.has_new_identity = true;
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  await f.host.handle(show);
  expect((await f.host.handle({ action: "acceptIdentity", ...target })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity")).toBe(false);
});

const arrival = { id: 4, chat: 1, account: peer, status: "received", differs: false,
  time: "2026-12-29T12:00:00Z", body: { text: "waiting invitation" } };

it.each([null, replacement, undefined])("withholds a pending invitation on restart until the saved key matches (%j)", async reported => {
  const f = await setup();
  f.peers.clear();
  await f.host.handle(open(contact));
  f.host.lock();
  Object.assign(f.chats[0], { unread: 1 });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "person") return { ...f.person, code: reported, is_verified: true };
    if (m === "messages" || m === "unread") return [arrival];
    return original(m, args);
  });
  const host = await f.start();
  expect(await host.handle(show)).toMatchObject({ inbox: { current: {
    checked: false, verified: false, request: true, lines: [], readThrough: null,
  } } });
  expect((await host.handle({ action: "answer", ...target })).ok).toBe(false);
  expect((await host.handle(send)).ok).toBe(false);
  reported = code;
  if (f.peers.get(peer)?.codeMismatch) await host.handle(check(contact));
  expect(await host.handle(show)).toMatchObject({ inbox: { current: {
    checked: true, request: true, lines: [{ text: arrival.body.text }],
  } } });
  expect((await host.handle({ action: "answer", ...target })).ok).toBe(true);
  expect((await host.handle(send)).ok).toBe(true);
});

it("reasserts the pin before loading cached history, then keeps closed history readable", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.host.lock();
  const host = await f.start();
  let filtered = false;
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity") filtered = true;
    if (m === "messages") return filtered ? [arrival] : [arrival, { ...arrival, id: 5, body: { text: "other key" } }];
    return original(m, args);
  });
  const result = await host.handle(show);
  expect(result).toMatchObject({ inbox: { current: { checked: true, lines: [{ id: 4 }] } } });
  expect(JSON.stringify(result)).not.toContain("other key");
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  expect(await host.handle(show)).toMatchObject({ inbox: { current: { checked: false, lines: [{ id: 4 }] } } });
  expect((await host.handle(send)).ok).toBe(false);
});

it.each(["name", "account", "third key"])("cancels replacement if the %s changes during the native question", async what => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.state.renewed = true;
  f.peers.confirmReplacement.mockImplementationOnce(async () => {
    if (what === "name") f.person.nickname = "another";
    if (what === "account") f.found.account = owner;
    if (what === "third key") f.person.code = "g".repeat(43);
    return true;
  });
  expect((await f.host.handle(check("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([, a]) => a?.replaces)).toBe(false);
  expect(f.peers.get(peer)?.contactCode).toBe(code);
});

it("can correct a refused first pin while the name still leads to the old code", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.state.failure = "open_chat";
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: false, checkAccount: peer });
  f.state.failure = "";
  Object.assign(f.found, { code });
  f.state.renewed = true;
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: "agenc:river:" + replacement }))
    .toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
});

it("can start again with the correct original key from closed history", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  const live = { ...f.chats[0]!, id: 2 };
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  await f.host.handle(show);
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "open_chat") {
      f.chats.unshift(live);
      return { chat: 2 };
    }
    return original(m, args);
  });
  expect(await f.host.handle(check(contact))).toMatchObject({ ok: true, inbox: { current: { chat: 2, checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect((await f.host.handle({ ...send, chat: 2 })).ok).toBe(true);
  expect(f.call.mock.calls.some(([m, a]) => m === "accept_identity" || a?.replaces)).toBe(false);
});

it("does not accept a non-ASCII look-alike when comparing a contact in details", async () => {
  const f = await setup();
  f.person.nickname = "Kay";
  await f.host.handle(show);
  expect((await f.host.handle(check("agenc:kay:" + code))).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
});

it.each(["name", "key", "removed"])("does not send a plain draft after a silent change of %s", async what => {
  const f = await setup();
  expect((await f.host.handle(open("River"))).ok).toBe(true);
  if (what === "name") f.person.nickname = "rlver";
  if (what === "key") f.person.code = replacement;
  if (what === "removed") Object.assign(f.person, { is_removed: true });
  expect(await f.host.handle(send)).toMatchObject({ ok: false, unsent: true });
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("binds an unchecked agent question to the same reported key", async () => {
  const f = await setup();
  const review = vi.fn(async () => { f.person.code = replacement; return true; });
  expect(await f.host.collaborate({ kind: "send", text: "hi", contact: "river" }, review, () => true, async () => true))
    .toMatchObject({ status: "declined" });
  expect(review).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("does not use a previous Continue if the second name lookup picks an existing request", async () => {
  const f = await setup();
  f.peers.clear();
  const [existing] = f.chats.splice(0);
  const other = "a_" + "Z".repeat(21) + "A";
  f.found.account = other;
  expect(await f.host.handle(open("river"))).toMatchObject({ confirmAccount: other });
  f.found.account = peer;
  f.chats.push(existing!);
  expect((await f.host.handle({ ...open("river"), continueWith: other })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat")).toBe(false);
});

it("never describes a successful send as unsent when the next history refresh reports a key change", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "send") f.state.failure = "person";
    return original(m, args);
  });
  const reply = await f.host.handle(send);
  expect(reply).not.toHaveProperty("unsent");
  expect(JSON.stringify(reply)).not.toContain("Nothing was sent");
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
});

it("does not let Continue approve a different first key or a different name on the same account", async () => {
  const f = await setup();
  f.peers.clear();
  f.chats.length = 0;
  Object.assign(f.found, { code });
  expect(await f.host.handle(open("River"))).toMatchObject({ confirmAccount: peer });
  Object.assign(f.found, { code: replacement });
  f.person.code = replacement;
  expect((await f.host.handle({ ...open("river"), continueWith: peer })).ok).toBe(false);
  f.person.nickname = "another";
  expect((await f.host.handle({ ...open("another"), continueWith: peer })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat")).toBe(false);
});

it.each(["name", "look_up", "open_chat"])("checks a plain name across disagreeing answers at %s", async when => {
  const f = await setup();
  Object.assign(f.found, { code: when === "name" ? replacement : code });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (when === m && m === "look_up") return { ...f.person, code: replacement };
    if (when === m && m === "open_chat") f.person.nickname = "r1ver";
    return original(m, args);
  });
  expect((await f.host.handle(open("river"))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it.each([false, true])("asks again after a lost replacement reply, helper committed %s", async committed => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.state.renewed = true;
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity" && args?.replaces) {
      if (committed) await original(m, args);
      throw Error("reply lost");
    }
    return original(m, args);
  });
  const text = "agenc:river:" + replacement;
  expect((await f.host.handle(check(text))).ok).toBe(false);
  expect(f.peers.get(peer)).toMatchObject({ contactCode: code, codeMismatch: true });
  f.host.lock();
  const next = await f.start();
  expect(await next.handle(show)).toMatchObject({ inbox: { current: { checked: false, codeMismatch: true } } });
  expect((await next.handle(send)).ok).toBe(false);
  f.call.mockImplementation(original);
  expect(await next.handle(check(text))).toMatchObject({ inbox: { current: { checked: true, chat: 2 } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
});

it("allows a refused first meeting to retry the same pin with no cached key, without permitting a send", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.state.failure = "open_chat";
  expect(await f.host.handle(open(contact))).toMatchObject({ checkAccount: peer });
  f.state.failure = "";
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => m === "person" || m === "look_up"
    ? { ...f.person, code: null } : original(m, args));
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: contact }))
    .toMatchObject({ inbox: { current: { codeRequired: true, checked: false } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  f.call.mockImplementation(original);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
});

it("rejects a matching code attached to a removed account before showing Checked", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  Object.assign(f.person, { is_removed: true });
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: false, verified: false } } });
  expect((await f.host.handle(send)).ok).toBe(false);
});

it("never marks an old display read when a key has changed quietly", async () => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  Object.assign(f.chats[0], { unread: 1 });
  f.call.mockImplementation(async (m, args) => m === "messages" || m === "unread" ? [arrival] : original(m, args));
  expect(await f.host.handle(open(contact))).toMatchObject({ inbox: { current: { readThrough: arrival.id } } });
  f.person.code = replacement;
  expect((await f.host.handle({ action: "read", chat: 1, through: arrival.id })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "mark_read")).toBe(false);
});

it("keeps the compared name under a local label and rejects a reassignment even after restart", async () => {
  const f = await setup();
  await f.host.handle(open("agenc:River:" + code));
  f.host.lock();
  f.person.nickname = "another";
  const host = await f.start();
  expect(await host.handle(show)).toMatchObject({ inbox: { contacts: [{ name: "River" }], current: {
    checked: true, name: "River", contactName: "River", renamed: "another",
  } } });
  expect(await host.handle({ action: "label", ...target, label: "My friend" }))
    .toMatchObject({ inbox: { current: { name: "My friend", contactName: "River", renamed: "another" } } });
  // If only the nickname directory answered, the local label is never the new public name.
  const original = f.call.getMockImplementation()!;
  const { nickname: _name, ...withoutName } = f.person;
  f.call.mockImplementation(async (m, args) => m === "person" ? withoutName : original(m, args));
  expect(await host.handle(show))
    .toMatchObject({ inbox: { current: { name: "My friend", contactName: "River", renamed: "another" } } });
  f.call.mockImplementation(original);
  f.found.account = "a_" + "b".repeat(22);
  f.peers.set(f.found.account, { accepted: true });
  f.call.mockClear();
  expect(await host.handle(open("RIVER"))).toMatchObject({ ok: false, error: expect.stringMatching(/another account/) });
  expect(f.call.mock.calls.some(([m]) => ["look_up", "open_chat"].includes(m))).toBe(false);
  expect(f.peers.get(peer)?.codeMismatch).toBeFalsy();
});

it("does not promote a bare stored code or a helper verification from a previous version", async () => {
  const f = await setup();
  f.peers.set(peer, { contactCode: code, accepted: true });
  f.person.is_verified = true;
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { checked: false, verified: false, stopped: "Sending is paused." } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(check(contact))).toMatchObject({ inbox: { current: { checked: true } } });
});

it.each(["expect_identity", "look_up", "person", "open_chat", "chats", "status", "retention", "chat", "messages",
  "wrong name", "wrong account", "late rename", "lost focus", "restart"])("holds a half-finished check after %s", async step => {
  const f = await setup();
  const original = f.call.getMockImplementation()!;
  let opened = false;
  f.call.mockImplementation(async (m, args) => {
    if (m === step) throw Error("reply lost");
    if (m === "look_up" && step === "wrong name") return { ...f.person, nickname: "r1ver" };
    if (m === "person" && step === "wrong account") return { ...f.person, account: owner };
    if (m === "open_chat") opened = true;
    if (m === "person" && opened && step === "late rename") return { ...f.person, nickname: "r1ver" };
    if (m === "messages" && step === "lost focus") f.state.focused = false;
    if (m === "open_chat" && step === "restart") f.host.lock();
    return original(m, args);
  });
  expect((await f.host.handle(open(contact))).ok).toBe(false);
  f.host.lock();
  f.call.mockImplementation(original);
  f.state.focused = true;
  const host = await f.start();
  expect(await host.handle(show)).toMatchObject({ inbox: { current: { checked: false, stopped: "Sending is paused." } } });
  expect((await host.handle(send)).ok).toBe(false);
  expect(await host.collaborate({ kind: "send", text: "hello", contact: "river" }, async () => true, () => true, async () => true))
    .toMatchObject({ status: "declined" });
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
  expect(await host.handle(check(contact))).toMatchObject({ inbox: { current: { checked: true, contactName: "river" } } });
  expect((await host.handle(send)).ok).toBe(true);
});

it.each(["open_chat", "lost focus"])("retries the same replacement from the old details after %s", async step => {
  const f = await setup();
  await f.host.handle(open(contact));
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (step === "open_chat" && m === step) throw Error("no reply");
    const result = await original(m, args);
    if (step === "lost focus" && m === "expect_identity") f.state.focused = false;
    return result;
  });
  const request = check("agenc:river:" + replacement);
  f.state.renewed = true;
  expect((await f.host.handle(request)).ok).toBe(false);
  f.call.mockImplementation(original);
  f.state.focused = true;
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(request)).toMatchObject({ inbox: { current: { chat: 2, checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity" || m === "send")).toBe(false);
  expect((await f.host.handle({ ...send, chat: 2 })).ok).toBe(true);
});

it("does not rebind an unchecked draft on a quiet refresh with the same safety number", async () => {
  const f = await setup();
  await f.host.handle(open("River"));
  f.person.code = replacement;
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { codeMismatch: true, stopped: "Sending is paused." } } });
  expect(await f.host.handle(send)).toMatchObject({ ok: false, unsent: true });
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("drops a late history page after a simultaneous agent check detected another key", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  let answer!: (value: boolean) => void, asked!: () => void;
  const question = new Promise<void>(resolve => { asked = resolve; });
  const result = f.host.collaborate({ kind: "send", text: "hi", contact: "river" }, () =>
    new Promise(resolve => { answer = resolve; asked(); }), () => true, async () => true);
  await question;
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m !== "messages") return original(m, args);
    f.person.code = replacement;
    answer(true);
    await result;
    return [arrival];
  });
  const page = await f.host.handle(show);
  expect(await result).toMatchObject({ status: "declined" });
  expect(JSON.stringify(page)).not.toContain(arrival.body.text);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { codeMismatch: true, checked: false, lines: [] } } });
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("reopens after the new key cleared the change flag before the replacement reply was lost", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.person.has_new_identity = true;
  f.person.code = replacement;
  await f.host.handle(show);
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "open_chat") throw Error("offline");
    return original(m, args);
  });
  const request = check("agenc:river:" + replacement);
  expect((await f.host.handle(request)).ok).toBe(false);
  f.call.mockImplementation(original);
  expect(await f.host.handle(request)).toMatchObject({ inbox: { current: { chat: 2, checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
});
