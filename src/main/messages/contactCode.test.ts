import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { identityDouble } from "./identityDouble.js";
import { InboxHost } from "./inbox.js";
import type { Session } from "./process.js";
import type { Peer } from "./vault.js";

const owner = "a_" + "Z".repeat(22), peer = "a_" + "x".repeat(22);
const code = "A".repeat(43), replacement = "s".repeat(43);
const contact = "agenc:river:" + code;
const newText = "agenc:river:" + replacement;
const newIdentity = "This contact has a new identity. Check it in Contact details.";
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
  const arc = identityDouble(person, chat);
  const state = { older: false, failure: "", focused: true };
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
        if (params?.account !== peer) throw different;
        return arc.expect(String(params.code), params.replaces);
      case "look_up": return state.older ? { ...person, code: undefined } : arc.lookup();
      case "person": return { ...person, code: state.older ? undefined : person.code };
      case "accept_identity": person.has_new_identity = false; return null;
      case "chats": return chats;
      case "chat": return chats.find(c => c.id === params?.chat) ?? chat;
      case "nicknames": return { [peer]: person.nickname };
      case "messages": return [];
      case "open_chat":
        if (!chats.length) chats.push(chat);
        return arc.open();
      case "send":
        if (chat.hold === "identity-differs") throw different;
        return null;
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
  return { host: await start(), arc, start, call, chats, found, person, state, peers, hide };
}

it("resolves only the name and pins the code locally before opening, even for an ID-shaped name", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.person.nickname = "a_" + "X".repeat(22);
  const pasted = "  \r\nagenc:" + f.person.nickname + ":" + code + " \n";
  const result = await f.host.handle(open(pasted));
  expect(result).toMatchObject({ ok: true, inbox: { current: { checked: true, verified: true } } });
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
  f.arc.relay = replacement;
  f.person.code = replacement;
  const changed = await f.host.handle(show);
  expect(changed).toMatchObject({ inbox: { current: { checked: false, changed: true, codeMismatch: true } } });
  expect((await f.host.handle({ action: "acceptIdentity", ...target })).ok).toBe(false);
  expect((await f.host.handle(check(contact))).ok).toBe(false);
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity" || m === "send")).toBe(false);
  expect(await f.host.handle(check("agenc:river:" + replacement))).toMatchObject({
    ok: true, inbox: { current: { chat: 1, checked: true, changed: false } },
  });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.filter(([m]) => ["expect_identity", "accept_identity"].includes(m)).at(-1)).toEqual(
    ["expect_identity", { account: peer, code: replacement, replaces: code }]);
  expect((await f.host.handle(send)).ok).toBe(true);
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: { chat: 1, checked: true } } });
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
  f.arc.relay = replacement;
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

it.each(["open", "check"])("honors a conflicting code from the account lookup during %s", async action => {
  const f = await setup();
  await f.host.handle(show);
  f.person.code = replacement;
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
    .toMatchObject({ ok: true, inbox: { current: { changed: true, checked: false, codeRequired: false } } });
  expect(f.peers.has(peer)).toBe(false);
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
  f.arc.relay = replacement;
  Object.assign(f.person, { code: null, has_new_identity: true, safety_number: null });
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  expect(await f.host.handle(show)).toMatchObject({ inbox: { current: {
    codeMismatch: true, checked: false, checkingDevice: false, readThrough: null,
    stopped: "This account does not match the contact code. Nothing was sent.",
  } } });
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(check("agenc:river:" + replacement)))
    .toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true } } });
  expect(f.call.mock.calls.some(([m]) => ["send", "accept_identity"].includes(m))).toBe(false);
});

it.each(["decline", "lock"])("cannot replace a pin after %s, by itself or for an agent", async reason => {
  const f = await setup();
  await f.host.handle(open(contact));
  f.arc.relay = replacement;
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
      Object.assign(f.person, { code, has_new_identity: false });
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
      if (input === contact) expect(result).toMatchObject({ error: "" });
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
  Object.assign(f.person, { code, has_new_identity: false });
  f.peers.confirmReplacement.mockImplementationOnce(async () => {
    if (change === "key") f.person.code = replacement;
    if (change === "directory") f.found.account = owner;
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
      if (m === "expect_identity" && args?.code === replacement) {
        await original(m, args).catch(() => {});
        throw Error("Reply lost.");
      }
      return original(m, args);
    });
  }
  f.hide();
  expect((await f.host.handle(open("agenc:river:" + replacement))).ok).toBe(false);
  Object.assign(f.person, { code, has_new_identity: false });
  f.host.lock();
  const host = await f.start();
  if (why === "empty thread") {
    expect(await host.handle(open(contact))).toMatchObject({ ok: false, checkAccount: peer, error: newIdentity });
    expect((await host.handle({ action: "checkFirstContact", account: peer, text: contact })).ok).toBe(true);
    expect(await host.handle(check(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  } else expect(await host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call).toHaveBeenCalledWith("expect_identity", { account: peer, code, replaces: replacement });
  expect(f.call.mock.calls.some(([m]) => ["send", "accept_identity"].includes(m))).toBe(false);
});

it.each([false, true])("asks before correcting a paste rejected by the directory before ARC (restart %s)", async restart => {
  const f = await setup();
  f.chats.length = 0;
  expect(await f.host.handle(open("agenc:river:" + replacement))).toMatchObject({ ok: false, checkAccount: peer });
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  if (restart) f.host.lock();
  const host = restart ? await f.start() : f.host;
  f.peers.confirmReplacement.mockResolvedValueOnce(false);
  expect(await host.handle(open(contact))).toMatchObject({ ok: false, error: "" });
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat"].includes(m))).toBe(false);
  expect(await host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
  expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
});

it.each(["account lookup", "empty thread"])("leaves nothing behind after a wrong paste for a stranger (%s)", async source => {
  const f = await setup();
  f.peers.clear();
  if (source === "empty thread") Object.assign(f.chats[0], { newest: null });
  else f.chats.length = 0;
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

it("tells ARC a first code that only the relay's new key matches when there is no chat", async () => {
  const f = await setup();
  f.chats.length = 0;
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
  f.arc.relay = replacement;
  f.person.has_new_identity = true;
  await f.host.handle(show);
  expect(await f.host.handle(check("agenc:river:" + replacement)))
    .toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true } } });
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
  await f.host.handle(open("river"));
  f.arc.relay = replacement;
  f.person.has_new_identity = true;
  await f.host.handle(show);
  f.peers.confirmReplacement.mockImplementationOnce(async () => {
    if (what === "name") f.person.nickname = "another";
    if (what === "account") f.found.account = owner;
    if (what === "third key") f.arc.relay = "g".repeat(43);
    return true;
  });
  expect((await f.host.handle(check("agenc:river:" + replacement))).ok).toBe(false);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([, a]) => a?.replaces)).toBe(false);
  expect(f.peers.get(peer)?.contactCode).toBeUndefined();
});

it("can correct a refused first pin while the helper holds the old code", async () => {
  const f = await setup();
  f.chats.length = 0;
  f.peers.clear();
  f.state.failure = "open_chat";
  expect(await f.host.handle(open(contact))).toMatchObject({ ok: false, checkAccount: peer });
  f.state.failure = "";
  f.arc.relay = replacement;
  expect(await f.host.handle({ action: "checkFirstContact", account: peer, text: "agenc:river:" + replacement }))
    .toMatchObject({ ok: true, inbox: { current: { checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
});

it("can start again with the correct original key from closed history", async () => {
  const f = await setup();
  await f.host.handle(open(contact));
  Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  await f.host.handle(show);
  expect(await f.host.handle(check(contact))).toMatchObject({ ok: true, inbox: { current: { chat: 1, checked: true } } });
  expect((await f.host.handle(send)).ok).toBe(true);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity")).toBe(false);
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

it("does not let Continue approve a different name on the same account", async () => {
  const f = await setup();
  f.peers.clear();
  f.chats.length = 0;
  expect(await f.host.handle(open("River"))).toMatchObject({ confirmAccount: peer });
  f.person.nickname = "another";
  expect((await f.host.handle({ ...open("another"), continueWith: peer })).ok).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat")).toBe(false);
});

it.each(["look_up", "open_chat"])("checks a plain name across disagreeing answers at %s", async when => {
  const f = await setup();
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
  f.arc.relay = replacement;
  f.person.has_new_identity = true;
  await f.host.handle(show);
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
  expect(await next.handle(check(text))).toMatchObject({ inbox: { current: { checked: true, chat: 1 } } });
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
    if (m === step && (m === "expect_identity" || f.arc.held)) throw Error("reply lost");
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
  f.arc.relay = replacement;
  f.person.has_new_identity = true;
  await f.host.handle(show);
  expect((await f.host.handle(request)).ok).toBe(false);
  f.call.mockImplementation(original);
  f.state.focused = true;
  expect((await f.host.handle(send)).ok).toBe(false);
  expect(await f.host.handle(request)).toMatchObject({ inbox: { current: { chat: 1, checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
  expect(f.call.mock.calls.some(([m]) => m === "accept_identity" || m === "send")).toBe(false);
  expect((await f.host.handle(send)).ok).toBe(true);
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
  f.arc.relay = replacement;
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
  expect(await f.host.handle(request)).toMatchObject({ inbox: { current: { chat: 1, checked: true } } });
  expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
});

const own = { ...arrival, account: owner, status: "sent", id: 5, body: { text: "My line" } };

type History = "saved" | "none" | "new" | "missing" | "already saved new" | "unnoticed checked" | "unnoticed by name" | "closed by name" | "interrupted" | "interrupted checked";
const stale = "g".repeat(43), wrong = "c".repeat(43);
async function moved(held: History) {
  const f = await setup();
  const byName = ["none", "unnoticed by name", "closed by name", "interrupted"].includes(held);
  expect((await f.host.handle(open(byName ? "river" : contact))).ok).toBe(true);
  f.arc.relay = replacement;
  if (held === "already saved new") f.peers.set(peer, { accepted: true, contactCode: replacement, codeMismatch: true });
  if (held === "new" || held === "already saved new" || held === "closed by name") {
    f.arc.held = replacement;
    Object.assign(f.person, { code: replacement, has_new_identity: false, is_verified: true });
    Object.assign(f.chats[0], { hold: "identity-differs", state: "broken" });
  } else if (held === "interrupted" || held === "interrupted checked") {
    f.arc.held = stale;
    f.peers.set(peer, { ...f.peers.get(peer), codeMismatch: true, replacing: stale });
    expect(() => f.arc.lookup()).toThrow();
  } else if (held === "saved") {
    expect(() => f.arc.lookup()).toThrow();
    f.chats[0]!.state = "broken";
  } else if (held === "none" || held === "missing") {
    f.arc.held = undefined;
    f.arc.lookup();
  }
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "messages") return !f.arc.held || f.arc.held === code ? [arrival, own] : [own];
    return original(m, args);
  });
  expect((await f.host.handle(show)).ok).toBe(true);
  f.call.mockClear();
  return f;
}

async function continueWriting(f: Awaited<ReturnType<typeof moved>>, host = f.host) {
  f.call.mockClear();
  const result = await host.handle(check(newText));
  expect(result).toMatchObject({ ok: true, inbox: { current: {
    chat: 1, checked: true, changed: false, stopped: "", reopened: true, lines: [{ text: "My line", mine: true }],
  } } });
  const calls = f.call.mock.calls.map(([m]) => m);
  expect(calls.slice(calls.indexOf("find_person"), calls.indexOf("expect_identity"))).toEqual([
    "find_person", "look_up", "person", "find_person", "look_up", "person",
  ]);
  const last = calls.lastIndexOf("expect_identity");
  expect(calls.slice(last, last + 4)).toEqual(["expect_identity", "look_up", "open_chat", "chat"]);
  expect(f.arc.held).toBe(replacement);
  expect(f.peers.get(peer)).toEqual({ accepted: true, contactCode: replacement, contactName: "river" });
  expect(f.call).toHaveBeenCalledWith("open_chat", { person: peer });
  expect(calls).not.toContain("accept_identity");
  expect((await host.handle(send)).ok).toBe(true);
  expect(f.call).toHaveBeenCalledWith("send", { chat: 1, text: send.text });
}

it.each(["saved", "none", "new", "missing", "already saved new", "unnoticed checked", "unnoticed by name", "closed by name"] as const)(
  "writes again in the same chat with the %s expectation", async held => {
    const f = await moved(held);
    await continueWriting(f);
    expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  });

// Count from the first expectation through proof, then opening and reading
// the chat, or restoring the previous expectation and settling its flags.
for (const [held, attempts, undo] of [
  ["saved", 1, 2], ["none", 3, 0], ["new", 5, 0], ["already saved new", 3, 0],
  ["missing", 5, 0], ["interrupted", 4, 1], ["interrupted checked", 5, 2],
] as const) {
  for (const bad of undo ? [false, true] : [false]) {
    const count = attempts + 1 + (bad ? undo : 2);
    it.each(Array.from({ length: count }, (_, i) => i + 1))(
      "resumes after losing reply %i with " + held + " held and " + (bad ? "wrong" : "right") + " text", async stop => {
        const f = await moved(held);
        const original = f.call.getMockImplementation()!;
        let interrupt!: () => void;
        const crash = new Promise<void>(resolve => { interrupt = resolve; });
        let step = 0;
        f.call.mockImplementation(async (m, args) => {
          if ((m === "expect_identity" || step) && ++step === stop) {
            await original(m, args).catch(() => {});
            interrupt();
            return new Promise(() => {});
          }
          return original(m, args);
        });
        const lost = f.host.handle(check(bad ? "agenc:river:" + wrong : newText));
        expect(await Promise.race([crash, lost])).toBeUndefined();
        expect(f.peers.get(peer)?.codeMismatch).toBe(true);
        if (step >= attempts) expect(f.peers.get(peer)?.replacing).toBe(bad ? wrong : replacement);
        f.host.lock();
        expect((await lost).ok).toBe(false);
        f.call.mockImplementation(original);
        const next = await f.start();
        expect(await next.handle(show)).toMatchObject({ inbox: { current: { checked: false, codeMismatch: true } } });
        expect((await next.handle(send)).ok).toBe(false);
        await continueWriting(f, next);
        expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(2);
      });
  }
}

it.each(["saved", "none"] as const)("leaves both stores untouched on Cancel (%s)", async held => {
  const f = await moved(held);
  const saved = structuredClone(f.peers.get(peer));
  const before = structuredClone([f.arc.held, f.person, f.chats]);
  f.peers.confirmReplacement.mockResolvedValueOnce(false);
  expect(await f.host.handle(check(newText))).toMatchObject({ ok: false, error: "" });
  expect(f.peers.get(peer)).toEqual(saved);
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "accept_identity"].includes(m))).toBe(false);
  expect([f.arc.held, f.person, f.chats]).toEqual(before);
  await continueWriting(f);
});

for (const held of ["saved", "none"] as const) {
  for (const restart of [false, true]) {
    it.each(["wrong", "outdated", "original", "name", "account"])(
      "rejects %s text with " + held + " held and recovers " + (restart ? "after restart" : "without restart"), async problem => {
        const f = await moved(held);
        const saved = structuredClone(f.peers.get(peer));
        const undo = held === "saved" && (problem === "wrong" || problem === "outdated");
        if (problem === "account") f.found.account = owner;
        if (problem === "outdated") {
          f.arc.relay = stale;
          if (held === "saved") expect(() => f.arc.lookup()).toThrow();
          else f.arc.lookup();
          f.arc.relay = replacement;
        }
        const text = problem === "name" ? newText.replace("river", "other") : problem === "account" ? newText :
          "agenc:river:" + (problem === "original" ? code : problem === "outdated" ? stale : wrong);
        expect(await f.host.handle(check(text))).toMatchObject({ ok: false, checkAccount: peer });
        expect(f.peers.confirmReplacement).toHaveBeenCalledTimes(undo ? 1 : 0);
        const mutations = f.call.mock.calls.filter(([m]) => ["expect_identity", "accept_identity", "open_chat", "send"].includes(m));
        const tried = text.split(":")[2];
        expect(mutations).toEqual(undo ? [
          ["expect_identity", { account: peer, code: tried, replaces: code }],
          ["expect_identity", { account: peer, code, replaces: tried }],
        ] : []);
        if (undo) expect(f.call.mock.calls.slice(-4).map(([m]) => m)).toEqual(["expect_identity", "look_up", "expect_identity", "look_up"]);
        expect(f.arc.held).toBe(held === "saved" ? code : undefined);
        expect(f.peers.get(peer)).toEqual({ ...saved, codeMismatch: true });
        f.found.account = peer;
        if (restart) f.host.lock();
        const host = restart ? await f.start() : f.host;
        const shown = await host.handle(show);
        if (held === "saved") expect(shown).toMatchObject({ inbox: { current: { lines: [{ id: arrival.id }, { id: own.id }] } } });
        expect((await host.handle(send)).ok).toBe(false);
        await continueWriting(f, host);
      });
  }
}

it("returns to the temporary expectation when there is no saved code to restore", async () => {
  const f = await moved("interrupted");
  expect(await f.host.handle(check("agenc:river:" + wrong))).toMatchObject({ ok: false, checkAccount: peer });
  const changes = f.call.mock.calls.filter(([m]) => m === "expect_identity");
  const third = changes[0]![1]?.code;
  expect(changes.at(-1)).toEqual(["expect_identity", { account: peer, code: third, replaces: wrong }]);
  expect(f.arc.held).toBe(third);
  expect(f.peers.get(peer)).toEqual({ accepted: true, codeMismatch: true, replacing: wrong });
  expect((await f.host.handle(send)).ok).toBe(false);
  await continueWriting(f);
});

it("stops if an answer becomes a refusal while the question is open", async () => {
  const f = await moved("none");
  f.peers.confirmReplacement.mockImplementationOnce(async () => { f.arc.held = code; return true; });
  expect(await f.host.handle(check(newText))).toMatchObject({ ok: false, error: "The contact changed. Check again." });
  expect(f.call.mock.calls.filter(([m]) => m === "look_up")).toHaveLength(2);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  expect(f.peers.get(peer)).toEqual({ accepted: true });
  f.arc.held = undefined;
  await continueWriting(f);
});

it.each(["offline", "missing code", "changed", "removed", "wrong account", "another code", "undo offline", "settling offline"])(
  "never opens on an unsuccessful proof (%s) and can try again", async problem => {
    const f = await moved("saved");
    const original = f.call.getMockImplementation()!;
    const bad = problem === "undo offline" || problem === "settling offline";
    let lookups = 0;
    f.call.mockImplementation(async (m, args) => {
      if (m === "expect_identity" && args?.replaces === wrong && problem === "undo offline") throw Error("offline");
      if (m === "look_up") {
        lookups++;
        if (lookups === 4 && problem === "settling offline") throw Error("offline");
        if (lookups === 3 && !bad) {
          if (problem === "offline") throw Error("offline");
          return {
            account: problem === "wrong account" ? owner : peer,
            code: problem === "another code" ? stale : problem === "missing code" ? null : replacement,
            is_removed: problem === "removed", has_new_identity: problem === "changed",
          };
        }
      }
      return original(m, args);
    });
    const result = await f.host.handle(check(bad ? "agenc:river:" + wrong : newText));
    expect(result.ok).toBe(false);
    expect(lookups).toBe(problem === "settling offline" || problem === "another code" ? 4 : 3);
    expect(f.call.mock.calls.some(([m]) => m === "open_chat")).toBe(false);
    const saved = f.peers.get(peer);
    expect(saved).toMatchObject({ codeMismatch: true, contactCode: code });
    if (problem === "another code") {
      expect(saved).not.toHaveProperty("replacing");
      expect(f.arc.held).toBe(code);
      expect(result).toMatchObject({ checkAccount: peer });
    } else {
      expect(saved?.replacing).toBe(bad ? wrong : replacement);
      expect(result).toMatchObject({ error: expect.stringMatching(/cannot check/i) });
    }
    f.call.mockImplementation(original);
    await f.host.handle(show);
    expect((await f.host.handle(send)).ok).toBe(false);
    await continueWriting(f);
  });

it.each(["saved", "none", "lookup", "different keys"] as const)("routes a changed contact from New conversation to details without pinning (%s)", async kind => {
  const f = await moved(kind === "saved" ? "saved" : "none");
  if (kind === "lookup" || kind === "different keys") {
    f.person.has_new_identity = kind === "lookup";
    const original = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (m, args) => m === "person" ? { ...f.person, code: kind === "lookup" ? null : code, has_new_identity: false } : original(m, args));
  }
  const saved = structuredClone(f.peers.get(peer));
  expect(await f.host.handle(open(newText))).toMatchObject({ ok: false, checkAccount: peer, error: newIdentity });
  expect(f.peers.get(peer)).toEqual(saved);
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "accept_identity"].includes(m))).toBe(false);
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
});

it("checks just after acceptance, after the chat catches up, and later", async () => {
  for (const when of ["early", "active", "settled"] as const) {
    const f = await moved("none");
    expect((await f.host.handle({ action: "acceptIdentity", ...target })).ok).toBe(true);
    f.arc.afterAccept = when;
    const answer = await f.host.handle(check(newText));
    expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toHaveLength(when === "active" ? 2 : 1);
    if (when === "early") {
      expect(answer).toMatchObject({ ok: false, checkAccount: peer });
      expect((await f.host.handle(send)).ok).toBe(false);
      await f.host.handle(show);
      f.call.mockClear();
      await continueWriting(f);
    } else {
      expect(answer).toMatchObject({ inbox: { current: { checked: true } } });
      expect((await f.host.handle(send)).ok).toBe(true);
      expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
    }
  }
});

it("drops the old loaded range and waits only for sync when the number stays the same", async () => {
  const f = await moved("saved");
  const original = f.call.getMockImplementation()!;
  const rows = Array.from({ length: 81 }, (_, id) => ({ ...own, id }));
  f.call.mockImplementation(async (m, args) => {
    if (m !== "messages") return original(m, args);
    const end = Number(args?.before ?? rows.length);
    return rows.slice(Math.max(0, end - Number(args?.limit)), end);
  });
  await f.host.handle(show);
  expect(await f.host.handle({ action: "older", ...target })).toMatchObject({ inbox: { current: { older: expect.any(Array) } } });
  f.arc.syncing = true;
  const answer = await f.host.handle(check(newText));
  expect(answer).toMatchObject({ inbox: { current: { chat: 1, checked: true, checkingDevice: true, earlier: true } } });
  expect(answer).not.toHaveProperty("inbox.current.older");
  expect((await f.host.handle(send)).ok).toBe(false);
  f.chats[0]!.hold = null;
  await f.host.handle(show);
  expect((await f.host.handle(send)).ok).toBe(true);
});

it.each(["error", "unexpected result", "final refusal", "still closed"])(
  "keeps the pause on %s and lets the person try again", async problem => {
    const f = await moved("none");
    const original = f.call.getMockImplementation()!;
    let attempts = 0;
    f.call.mockImplementation(async (m, args) => {
      if (m === "expect_identity") {
        attempts++;
        if (attempts === 2 && problem === "error") throw Error("offline");
        if (attempts === 2 && problem === "unexpected result") return {};
        if (attempts === 3 && problem === "final refusal") throw different;
      }
      if (m === "chat" && attempts && problem === "still closed") return { ...f.chats[0], hold: "identity-differs" };
      return original(m, args);
    });
    expect((await f.host.handle(check(newText))).ok).toBe(false);
    expect(attempts).toBe(problem === "error" || problem === "unexpected result" ? 2 : 3);
    expect(f.peers.get(peer)?.codeMismatch).toBe(true);
    expect((await f.host.handle(send)).ok).toBe(false);
    f.call.mockImplementation(original);
    await f.host.handle(show);
    await continueWriting(f);
  });

it("stops after one repeat if the working chat still refuses a plain check", async () => {
  const f = await moved("none");
  await f.host.handle({ action: "acceptIdentity", ...target });
  f.arc.afterAccept = "active";
  const original = f.call.getMockImplementation()!;
  let checks = 0;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity" && ++checks > 1) throw different;
    return original(m, args);
  });
  expect(await f.host.handle(check(newText))).toMatchObject({ ok: false, checkAccount: peer });
  expect(checks).toBe(2);
  expect(f.peers.get(peer)?.codeMismatch).toBe(true);
  expect((await f.host.handle(send)).ok).toBe(false);
});

it("requires a current directory match again after the question for a rejected person", async () => {
  const f = await moved("saved");
  const original = f.call.getMockImplementation()!;
  let latest = replacement;
  f.call.mockImplementation(async (m, args) => m === "look_up" ? { account: peer, code: latest } : original(m, args));
  f.peers.confirmReplacement.mockImplementationOnce(async () => { latest = "g".repeat(43); return true; });
  expect((await f.host.handle(check(newText))).ok).toBe(false);
  expect(f.peers.confirmReplacement).toHaveBeenCalledOnce();
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity")).toBe(false);
  f.call.mockImplementation(original);
  await continueWriting(f);
});

it.each(["known", "checked before restart", "request"])(
  "checks a corrected paste in New conversation against the existing chat (%s)", async kind => {
    const f = await setup();
    if (kind === "request") f.peers.clear();
    if (kind === "checked before restart") expect((await f.host.handle(open(contact))).ok).toBe(true);
    expect(await f.host.handle(open(newText))).toMatchObject({ ok: false, checkAccount: peer });
    if (kind === "checked before restart") f.host.lock();
    const host = kind === "checked before restart" ? await f.start() : f.host;
    expect((await host.handle(open("river"))).ok).toBe(false);
    expect((await host.handle(open(peer))).ok).toBe(false);
    expect(await host.handle(open(newText))).toMatchObject({
      ok: false, error: "This chat is paused. Paste their contact text in Contact details.",
    });
    expect(f.peers.get(peer)?.codeMismatch).toBe(true);
    f.call.mockClear();
    expect(await host.handle(open(contact))).toMatchObject({ ok: true, inbox: { current: {
      chat: 1, checked: true, contactName: "river", stopped: "", ...(kind === "request" && { request: true }),
    } } });
    expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
    expect(f.call.mock.calls.filter(([m]) => m === "expect_identity")).toEqual([["expect_identity", { account: peer, code }]]);
    expect(f.peers.get(peer)?.codeMismatch).toBeFalsy();
    expect((await host.handle(send)).ok).toBe(kind !== "request");
  });

it("requires fresh proof for the same unblocked identity before lifting a pause in New conversation", async () => {
  const f = await setup();
  expect((await f.host.handle(open(newText))).ok).toBe(false);
  const original = f.call.getMockImplementation()!;
  const saved = f.peers.get(peer)!;
  for (const extra of [{ marketName: "river", contactCode: code }, { pendingMarket: true as const, contactCode: code }, { replacing: replacement },
    { blocked: true }, { contactCode: replacement }]) {
    f.peers.set(peer, { ...saved, ...extra });
    expect((await f.host.handle(open(contact))).ok).toBe(false);
    expect(f.peers.get(peer)).toEqual({ ...saved, ...extra });
  }
  f.peers.set(peer, saved);
  for (const report of [{ account: owner }, { code: replacement }, { code: null }, { is_removed: true },
    { has_new_identity: true }, { nickname: "other" }]) {
    f.call.mockImplementation(async (m, args) => m === "look_up" ? { ...f.person, ...report } : original(m, args));
    expect((await f.host.handle(open(contact))).ok).toBe(false);
    expect(f.peers.get(peer)).toEqual(saved);
  }
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "accept_identity", "open_chat"].includes(m))).toBe(false);
  expect(f.peers.confirmReplacement).not.toHaveBeenCalled();
  f.call.mockImplementation(async (m, args) => m === "look_up" ? { account: peer, code } : original(m, args));
  expect(await f.host.handle(open(contact))).toMatchObject({ inbox: { current: { checked: true } } });
});

const web = "https://agenc.ag/chat#river:";
it.each([web + code, web.slice(0, -1) + "%3A" + code])("checks a link in both contact fields (%s)", async link => {
  const f = await setup();
  expect(await f.host.handle(open(link))).toMatchObject({ ok:true, inbox:{current:{chat:1, checked:true}} });
  expect(await f.host.handle(check(link))).toMatchObject({ ok:true, inbox:{current:{checked:true}} });
  expect(await f.host.handle(open(contact))).toMatchObject({ ok:true, inbox:{current:{checked:true}} });
});

it.each(["own","blocked"])("keeps the %s refusal when finding a linked contact", async kind => {
  const f = await setup();
  if (kind === "own") f.found.account = owner;
  else f.peers.set(peer, {blocked:true});
  expect(await f.host.handle(open(web + code))).toMatchObject(kind === "own"
    ? {ok:false, error:expect.stringMatching(/your own contact/)} : {ok:false, blockedAccount:peer});
  expect(f.call.mock.calls.some(([m]) => ["send","expect_identity","open_chat"].includes(m))).toBe(false);
});

it.each([web, "AGENC:river:", "HTTP://WWW.AGENC.AG/chat#river%3A", "agenc.ag/chat#river%3a", "https://agenc.ag:443/chat#%72iver:",
  "https://agenc.ag./chat#river:", "http://www.agenc.ag/chat#river:"])(
  "blocks a contact link before an agent can ask, and on a person's Send (%s)", async prefix => {
    const f = await setup();
    const text = "Visit (" + prefix + code + ").";
    const review = vi.fn(async () => true);
    expect(await f.host.collaborate({kind:"send", contact:"river", text}, review, () => true, async () => true))
      .toMatchObject({status:"declined"});
    expect(review).not.toHaveBeenCalled();
    await f.host.handle(show);
    expect(await f.host.handle({...send, text})).toMatchObject({ok:false, error:"Share contact text outside Messages."});
    expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
  });
