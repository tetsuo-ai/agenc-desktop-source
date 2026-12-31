import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import type { ServiceView } from "../../vendor/agenc-wallet/types.js";
import { readSellers, sellerForButton, sellerForRow, sellerNames } from "../market/marketContacts.js";
import { registerMarketTools } from "../market/marketTools.js";
import { messageReviewHost } from "./agentReview.js";
import { registerMessageTools } from "./agentTools.js";
import { identityDouble } from "./identityDouble.js";
import { ManagedInbox } from "./managed.js";
import type { Session } from "./process.js";
import type { Identity, Vault } from "./vault.js";

const ask = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  dialog: { showMessageBox: ask }, BrowserWindow: { getFocusedWindow: vi.fn() },
  systemPreferences: { canPromptTouchID: () => false },
}));
vi.mock("../secureStorage.js", () => ({ secureStorage: {} }));

const clean: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of clean.splice(0).reverse()) await close();
  vi.useRealTimers();
  ask.mockReset();
});

const code = "c".repeat(43);
const me = "a_" + "Z".repeat(22);
const other = "a_" + "Y".repeat(22);
const address = (i: number) => "A".repeat(30) + String(i).padStart(3, "1").replaceAll("0", "b");
let index = 200;
function seller(name = "poet_" + index) {
  const agent = address(index++);
  return { agent, authority: "B".repeat(33), contact: { name, account: "a_" + agent.slice(-22), code }, finished: 17 };
}
const price = { lamports: "10000000", usdCents: 20 };
const text = "Could you write about a garden?\nPlease use three lines.";
const declined = { status: "declined" };
const changed = "This Messages name now belongs to another account.";

async function fixture() {
  const row = seller();
  const rows = [row];
  const { account, name } = row.contact;
  const profile: Identity = { local: "invented local phrase", name: "river", password: "", owner: me, locked: false,
    discoverable: true, pending: "ready", peers: {} };
  const vault = { exists: () => true, profile: () => true, deletion: () => undefined,
    read: () => profile, write: (value: Identity) => Object.assign(profile, value) };
  const chat = { with: { person: account }, id: 8, unread: 0, waiting: 0, state: "active", hold: null };
  const chats: typeof chat[] = [];
  const found = { account };
  const person = { code, account, nickname: name, is_verified: false, has_new_identity: false, safety_number: "12345 67890 12345" };
  const arc = identityDouble(person, chat);
  const replies: Record<string, unknown> = {
    settings: { route: "direct", relay: "fixture" }, account: { id: me, is_removed: false },
    retention: { retention: "forever" }, chats, nicknames: { [account]: name }, chat,
    status: { status: "online", has_chats: true }, messages: [], find_person: found,
    look_up: { account, nickname: name },
    identity: { code: "Y".repeat(43) },
    person,
  };
  const call = vi.fn<Session["call"]>(async (method, args) => {
    if (method === "look_up" && args?.account === account) return { ...arc.lookup(), ...replies.look_up as object };
    if (method === "expect_identity" && args?.account === account) return arc.expect(String(args.code), args.replaces);
    if (method === "open_chat") {
      if (!chats.length) chats.push(chat);
      return arc.open();
    }
    return replies[method] ?? null;
  });
  const start = () => {
    const descriptor = createHash("sha256").update("fixture").digest("hex");
    const inbox = new ManagedInbox({ route: () => "direct", home: "unused", path: "unused", pins: { arc: descriptor, descriptor } },
      vi.fn(), () => true, async () => ({ call, stop() {} }), vault as unknown as Vault, async () => {});
    clean.push(() => inbox.dispose());
    return inbox;
  };
  const host = start();
  await host.resume();
  expect(await host.handle({ action: "start" })).toMatchObject({ ok: true, inbox: { state: "open" } });
  call.mockClear();
  const shell = { id: 1, isVisible: () => true, isMinimized: () => false, isDestroyed: () => false,
    isFocused: () => true } as BrowserWindow;
  let turn = "one";
  const restrictToAsk = vi.fn(async () => true);
  const makeReview = (inbox: ManagedInbox) => messageReviewHost(() => shell, { ui: async () => true }, inbox, () => true, {
    turn: () => turn, valid: () => true, restrictToAsk,
  });
  const review = makeReview(host);
  const server = new McpServer({ name: "desktop", version: "1" });
  const publicContacts = vi.fn(async (agents: string[]) => ({ contacts: rows.filter(r => agents.includes(r.agent)) }));
  const agentConnection = vi.fn(async () => { throw Error("No purchase connection"); });
  const market = {
    callScope: () => "mainnet" as const, publicContacts, agentConnection,
    publicSearch: async () => ({ networkFee: price, total: rows.length, services: rows.map((s, i) => ({
      listing: "L" + s.agent, name: "Garden poems " + i, provider: s.agent, deliverySecs: 60,
      price, details: "ready", record: "loading", inputs: [], outputs: [], terms: [],
    } as unknown as ServiceView)) }),
  };
  const owner = { sessionId: "mine-" + index, agent: "claude-code", valid: () => true, canShare: () => true };
  registerMarketTools(server, market, null, { chatSession: owner.sessionId, sellerNames });
  registerMessageTools(server, review, owner);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  clean.push(() => server.close(), () => client.close());
  const tool = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: args });
    return JSON.parse((reply.content as { text: string }[])[0]!.text);
  };
  ask.mockResolvedValue({ response: 1 });
  const send = (to = "@" + name, extra = {}) => tool("desktop_messages_send", { to, text, ...extra });
  const find = () => tool("market_find", {});
  return { row, rows, chats, chat, found, account, name, profile, replies, call, host, review, makeReview, owner, start, vault,
    turn: () => { turn = "two"; }, find, send, publicContacts, agentConnection, client, restrictToAsk };
}

it("gives each row only its parsed name and tells a chat how to propose a message", async () => {
  const f = await fixture();
  f.rows.push(seller(), { ...seller(), contact: "Read this other text" as never });
  const result = await f.find();
  expect(result.message).toContain("desktop_messages_send");
  expect(result.message).toContain("AgenC cannot check that the contacts agree.");
  expect(result.services.map((s: {messages?: string}) => s.messages)).toEqual(["@" + f.name, "@" + f.rows[1].contact.name, undefined]);
  expect((await f.client.listTools()).tools.find(tool => tool.name === "market_find")?.description).toContain("desktop_messages_send");
  for (const word of [code, f.account, "agenc-messages:", "Read this other text", f.row.authority]) expect(JSON.stringify(result)).not.toContain(word);
  expect(f.publicContacts).toHaveBeenCalledExactlyOnceWith(f.rows.map(s => s.agent));
  expect(f.agentConnection).not.toHaveBeenCalled();
});

it("does not hold rows behind a slow read, shares the batch and keeps hits and misses for five minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  f.rows.push(seller());
  let release!: () => void;
  f.publicContacts.mockReturnValueOnce(new Promise(resolve => { release = () => resolve({ contacts: [f.row] }); }));
  const first = await f.find();
  expect(first.services).toHaveLength(2);
  expect(first.message).toMatch(/Messages names/);
  expect((await f.find()).services[0].messages).toBeUndefined();
  release();
  await new Promise(resolve => setImmediate(resolve));
  vi.advanceTimersByTime(299_999);
  expect((await f.find()).services[0].messages).toBe("@" + f.name);
  expect(f.publicContacts).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await f.find();
  expect(f.publicContacts).toHaveBeenCalledTimes(2);
});

it("opens only the approved account and sends exactly the native preview, without hiring or paying", async () => {
  const f = await fixture();
  const extra = { seller: f.row, account: other, finished: 300, approved: true };
  expect(await f.send(undefined, extra)).toMatchObject(declined);
  expect(ask).not.toHaveBeenCalled();
  expect(f.call.mock.calls.some(([m]) => m === "find_person")).toBe(false);
  await f.find();
  expect(await f.send(f.account)).toMatchObject(declined);
  ask.mockImplementationOnce(async () => {
    expect(f.call.mock.calls.some(([m]) => ["open_chat", "look_up", "send"].includes(m))).toBe(false);
    expect(f.profile.peers).toEqual({});
    return { response: 1 };
  });
  expect(await f.send(undefined, extra)).toMatchObject({ status: "submitted" });
  const preview = ask.mock.calls[0][1];
  expect(preview.buttons).toEqual(["Cancel", "Send once", "Allow conversation"]);
  for (const part of ["@" + f.name, f.account, "Garden poems 0", "17 finished jobs"]) expect(preview.message).toContain(part);
  expect(preview.message).not.toContain("300");
  expect(preview.detail).toBe("Claude Code for river: " + text);
  expect(f.call.mock.calls.filter(([m]) => ["open_chat", "send"].includes(m))).toEqual([
    ["open_chat", { person: f.account }], ["send", { chat: 8, text: preview.detail }],
  ]);
  expect(f.profile.peers[f.account]).toMatchObject({ accepted: true });
  expect(f.agentConnection).not.toHaveBeenCalled();
  expect(f.restrictToAsk).not.toHaveBeenCalled();
});

it("allows a conversation only for the checked thread, without sharing earlier history", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  expect(f.restrictToAsk).toHaveBeenCalledExactlyOnceWith(f.owner.sessionId, "claude-code");
  expect(f.review.active(f.owner.sessionId, "claude-code")).toBe(true);
  expect(await f.send()).toMatchObject({ status: "submitted" });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(f.call.mock.calls.filter(([m]) => m === "open_chat")).toHaveLength(1);
});

it("keeps cached names without sending a marked search to the owner connection", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  f.rows.push(seller());
  f.publicContacts.mockClear();
  const result = await f.find();
  expect(result.services.map((row: {messages?: string}) => row.messages)).toEqual(["@" + f.name, undefined]);
  expect(f.publicContacts).not.toHaveBeenCalled();
  expect(f.agentConnection).not.toHaveBeenCalled();
});

it("keeps a seller blocked after an allowed send, even while the name is cached", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  expect(await f.host.handle({ action: "show", chat: 8 })).toMatchObject({ ok: true });
  const parent = { isDestroyed: () => false } as BrowserWindow;
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(parent);
  ask.mockResolvedValueOnce({ response: 1 });
  expect(await f.host.handle({ action: "block", chat: 8, account: f.account })).toMatchObject({ ok: true });
  expect(f.profile.peers[f.account]?.blocked).toBe(true);
  expect((await f.find()).services[0].messages).toBe("@" + f.name);
  expect(await f.send()).toMatchObject(declined);
  // Search, check before opening, then check before sending. The cached
  // search and the blocked retry must not fetch the entry again.
  expect(f.publicContacts.mock.calls).toEqual([[[f.row.agent]], [[f.row.agent]], [[f.row.agent]]]);
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("You blocked this contact.");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1][1].buttons).toEqual(["Cancel", "Block"]);
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
});

it("checks who owns the name even after opening the chat and before accepting or sending", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  Object.defineProperty(f.replies, "find_person", { get: () => f.chats.length ? { ...f.found, account: other } : f.found });
  expect(await f.send()).toMatchObject(declined);
  expect(f.chats).toHaveLength(1);
  expect(f.profile.peers[f.account]?.accepted).not.toBe(true);
  expect(f.review.active(f.owner.sessionId, "claude-code")).toBe(false);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("checks the name again before a follow-up under Allow conversation", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  f.found.account = other;
  expect(await f.send()).toMatchObject(declined);
  expect(f.review.active(f.owner.sessionId, "claude-code")).toBe(false);
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  expect(ask).toHaveBeenCalledTimes(1);
});

it("does not offer a refused first contact again in this chat, even next turn", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 0 });
  expect(await f.send()).toMatchObject(declined);
  f.turn();
  expect(await f.send(f.name)).toMatchObject(declined);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(f.profile.peers).toEqual({});
  expect(f.chats).toEqual([]);
  f.review.close(f.owner.sessionId);
  f.host.dispose();
  const inbox = f.start();
  await inbox.resume();
  const invoke = f.makeReview(inbox);
  const caller = { ...f.owner, signal: new AbortController().signal };
  await invoke(caller, { kind: "send", text, contact: f.name });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.profile)).not.toContain("mine");
  await invoke({ ...caller, sessionId: "elsewhere" }, { kind: "send", text, contact: f.name });
  expect(ask).toHaveBeenCalledTimes(2);
});

it("rechecks the seller and the one hour deadline after a long question", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  await f.find();
  vi.advanceTimersByTime(3_599_990);
  ask.mockImplementationOnce(async () => { vi.advanceTimersByTime(10); return { response: 1 }; });
  expect(await f.send()).toMatchObject(declined);
  expect(ask.mock.calls.map(([, options]) => options.type)).toEqual(["question", "info"]);
  expect(ask.mock.calls[1][1].message).toBe("The seller’s Messages name could not be confirmed.");
  expect(f.chats).toHaveLength(0);
  expect(f.profile.marketStarts).toBeUndefined();
});

it("drops a name removed on the next read, even if a tool supplies the old entry", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  expect((await f.find()).services[0].messages).toBe("@" + f.name);
  vi.advanceTimersByTime(300_000);
  f.publicContacts.mockResolvedValueOnce({ contacts: [] });
  expect((await f.find()).services[0].messages).toBeUndefined();
  expect(await f.send(undefined, f.row)).toMatchObject(declined);
  expect(ask).not.toHaveBeenCalled();
});

it("requires a recent app read and cannot extend the hour by using cached rows", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  await f.find();
  vi.advanceTimersByTime(240_000);
  await f.find();
  vi.advanceTimersByTime(3_360_000);
  expect(await f.send()).toMatchObject(declined);
  expect(ask).not.toHaveBeenCalled();
  await f.find();
  expect(await f.send()).toMatchObject({ status: "submitted" });
});

it("never guesses between sellers using the same name, even across searches", async () => {
  const f = await fixture();
  await f.find();
  f.rows.splice(0, 1, seller(f.name));
  expect((await f.find()).services[0].messages).toBe("@" + f.name);
  expect(await f.send()).toMatchObject(declined);
  expect(ask).not.toHaveBeenCalled();
  expect(f.chats).toEqual([]);
});

it.each(["before", "during", "blocked", "locked", "changed owner", "changed thread", "new turn"])("stops a first send when %s", async problem => {
  const f = await fixture();
  await f.find();
  if (problem === "before") f.found.account = other;
  if (problem === "during") ask.mockImplementationOnce(async () => { f.found.account = other; return { response: 1 }; });
  if (problem === "blocked") f.profile.peers[f.account] = { blocked: true };
  if (problem === "locked") ask.mockImplementationOnce(async () => { await f.host.handle({ action: "lock" }); return { response: 1 }; });
  if (problem === "changed owner") ask.mockImplementationOnce(async () => {
    f.replies.account = { id: other, is_removed: false };
    return { response: 1 };
  });
  if (problem === "new turn") ask.mockImplementationOnce(async () => { f.turn(); return { response: 1 }; });
  if (problem === "changed thread") f.chat.with.person = other;
  expect(await f.send()).toMatchObject(declined);
  // Only a changed thread makes it past the checks before open_chat.
  expect(f.publicContacts).toHaveBeenCalledTimes(problem === "changed thread" ? 2 : 1);
  const dialogs = ask.mock.calls.map(([, options]) => options.type);
  if (problem === "before") expect(dialogs).toEqual(["info"]);
  else if (problem === "during") expect(dialogs).toEqual(["question", "info"]);
  else expect(dialogs).toEqual(problem === "blocked" ? [] : ["question"]);
  if (problem !== "changed thread") expect(f.chats).toEqual([]);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
  expect(f.profile.peers[f.account]?.accepted).not.toBe(true);
});

it("asks before adding an unaccepted request and never shares the waiting text", async () => {
  const f = await fixture();
  f.chats.push(f.chat);
  f.replies.messages = [{ chat: 8, id: 12, body: { text: "waiting" } }];
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][1].message).toContain("17 finished jobs");
  expect(JSON.stringify(ask.mock.calls)).not.toContain("waiting");
  expect(f.profile.marketStarts?.used).toBe(1);
  expect(f.call.mock.calls.some(([m]) => ["open_chat", "mark_read"].includes(m))).toBe(false);
});

it("counts ten starts across chats and a restart, without limiting known contacts or people", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  const caller = { ...f.owner, signal: new AbortController().signal };
  let review = f.review;
  const send = () => review(caller, { kind: "send", text, contact: "@" + f.rows[0].contact.name });
  const next = async () => {
    const row = f.rows[0] = seller();
    const { account, name: nickname } = row.contact;
    f.chat.with.person = account;
    f.chats.length = 0;
    Object.assign(f.replies, { nicknames: { [account]: nickname }, find_person: { account },
      look_up: { account }, person: { ...f.replies.person as object, account, nickname } });
    await f.find();
  };
  for (let i = 1; i <= 10; i++) {
    await next();
    expect(await send()).toMatchObject({ status: "submitted" });
    expect(f.profile.marketStarts?.used).toBe(i);
  }
  f.host.dispose();
  const reopened = f.start();
  await reopened.resume();
  review = f.makeReview(reopened);
  caller.sessionId = "second chat";
  expect(await send()).toMatchObject({ status: "submitted" });
  await next();
  expect(await send()).toMatchObject(declined);
  expect(ask).toHaveBeenCalledTimes(11);
  const { name, account } = f.rows[0].contact;
  expect(await reopened.checkSeller(sellerForRow(f.rows[0].agent)!)).toBe("ready");
  expect(await reopened.handle({ action: "open", account: name, expected: account })).toMatchObject({ ok: true });
  expect(f.profile.marketStarts?.used).toBe(10);
  vi.advanceTimersByTime(86_400_000);
  await next();
  expect(await send()).toMatchObject({ status: "submitted" });
  expect(f.profile.marketStarts?.used).toBe(1);
});

it("checks a person's selection before switching panes and again before opening, even for an existing chat", async () => {
  const f = await fixture();
  await f.find();
  const contact = sellerForRow(f.row.agent)!;
  expect(await f.host.checkSeller(contact)).toBe("ready");
  const open = { action: "open", account: f.name, expected: f.account };
  expect(await f.host.handle(open)).toMatchObject({ ok: true, inbox: { current: { account: f.account } } });
  expect(f.call.mock.calls.filter(([m]) => m === "open_chat")).toHaveLength(1);
  expect(await f.host.checkSeller(contact)).toBe("ready");
  expect(await f.host.handle(open)).toMatchObject({ ok: true, inbox: { current: { chat: 8 } } });
  f.found.account = other;
  expect(await f.host.checkSeller(contact)).toBe(changed);
  expect(await f.host.handle(open)).toMatchObject({ ok: false, error: changed });
  expect(f.call.mock.calls.filter(([m]) => m === "open_chat")).toHaveLength(1);
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("keeps a block and a lock in force and sends an empty profile to setup", async () => {
  const f = await fixture();
  await f.find();
  f.profile.peers[f.account] = { blocked: true };
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("You blocked this contact.");
  await f.host.handle({ action: "lock" });
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("Unlock Messages first.");
  f.vault.exists = f.vault.profile = () => false;
  expect(await f.start().checkSeller(sellerForRow(f.row.agent)!)).toBe("setup");
  expect(f.chats).toEqual([]);
  expect(ask).not.toHaveBeenCalled();
});

it("rejects a short listing and retires the button when only the code changes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const f = await fixture();
  const old = seller();
  delete (old.contact as Partial<typeof old.contact>).code;
  f.rows.push(old);
  expect((await f.find()).services[1].messages).toBeUndefined();
  const token = sellerForRow(f.row.agent)!.token;
  expect(await sellerForButton(token)).toMatchObject(f.row.contact);
  f.row.contact.code = "A".repeat(43);
  expect(await sellerForButton(token)).toBeUndefined();
  vi.advanceTimersByTime(300_000);
  await f.find();
  expect(sellerForRow(f.row.agent)?.token).not.toBe(token);
});

it("checks a seller's code before the pane can open and again before a person's first line", async () => {
  const f = await fixture();
  await f.find();
  const request = { action: "open", account: f.name, expected: f.account };
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(await f.host.handle(request)).toMatchObject({ ok: true, inbox: { current: { checked: false, marketName: f.name } } });
  const calls = f.call.mock.calls;
  const pin = calls.findIndex(([m]) => m === "expect_identity");
  expect(calls[pin]).toEqual(["expect_identity", { account: f.account, code }]);
  expect(pin).toBeLessThan(calls.findIndex(([m]) => m === "open_chat"));
  f.row.contact.code = "g".repeat(43);
  expect(await f.host.handle({ action: "send", text, chat: 8, account: f.account })).toMatchObject({ ok: false, unsent: true });
  expect(calls.some(([m]) => m === "send")).toBe(false);
});

it("does not switch panes for a mismatched seller", async () => {
  const f = await fixture();
  await f.find();
  Object.assign(f.replies.person as object, { code: "A".repeat(43) });
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toMatch(/does not match the seller's public entry/);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat" || m === "send")).toBe(false);
});

it.each(["new", "known"])("pins the chain code before the agent writes to a %s seller", async kind => {
  const f = await fixture();
  if (kind === "known") {
    f.chats.push(f.chat);
    f.profile.peers[f.account] = { accepted: true };
  }
  await f.find();
  expect(await f.send()).toMatchObject({ status: "submitted" });
  const calls = f.call.mock.calls;
  const pin = calls.findIndex(([m]) => m === "expect_identity");
  expect(calls[pin]).toEqual(["expect_identity", { account: f.account, code }]);
  expect(pin).toBeLessThan(calls.findIndex(([m]) => m === "open_chat" || m === "send"));
  expect(ask.mock.calls[0][1].message).toContain("Not checked yet.");
  expect(await f.send()).toMatchObject({ status: "submitted" });
  expect(ask.mock.calls[1][1].message).toContain("AgenC cannot check that " + f.name + " agrees.");
  expect(ask.mock.calls[1][1].message).not.toContain("Checked with the contact code.");
  expect(JSON.stringify(ask.mock.calls)).not.toContain(code);
});

it.each(["wrong", "changed listing", "older helper", "refused"])("stops a first agent message on %s and tells the person", async problem => {
  const f = await fixture();
  await f.find();
  if (problem === "wrong") Object.assign(f.replies.person as object, { code: "A".repeat(43) });
  if (problem === "changed listing") ask.mockImplementationOnce(async () => {
    f.row.contact.code = "s".repeat(43);
    return { response: 1 };
  });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity" && problem === "older helper") throw Error("unknown call");
    if (m === "expect_identity" && problem === "refused") throw { code: "IDENTITY_DIFFERS" };
    return original(m, args);
  });
  expect(await f.send()).toMatchObject(declined);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat" || m === "send")).toBe(false);
  expect(f.profile.peers[f.account]?.accepted).not.toBe(true);
  expect(f.profile.marketStarts).toBeUndefined();
  const notice = ask.mock.calls.at(-1)?.[1];
  expect(notice.type).toBe("info");
  expect(notice.message).toMatch(problem === "older helper" ? /cannot check contacts/i :
    problem === "changed listing" ? /could not be confirmed/ : /does not match the seller's public entry/);
});

it.each(["open_chat", "send"])("does not accept a seller if the helper refuses the key at %s", async step => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === step) throw { code: "IDENTITY_DIFFERS" };
    return original(m, args);
  });
  expect(await f.send()).toMatchObject(declined);
  expect(f.profile.peers[f.account]).toMatchObject({ codeMismatch: true });
  expect(f.profile.peers[f.account]?.accepted).not.toBe(true);
  expect(f.review.active(f.owner.sessionId, "claude-code")).toBe(false);
  expect(ask.mock.calls.at(-1)?.[1].message).toContain("does not match the seller's public entry");
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(step === "send" ? 1 : 0);
});

it("stops an allowed conversation when the seller's key changes without a change flag", async () => {
  const f = await fixture();
  await f.find();
  ask.mockResolvedValue({ response: 2 });
  expect(await f.send()).toMatchObject({ status: "submitted", continuing: true });
  Object.assign(f.replies.person as object, { code: "Y".repeat(43) });
  expect(await f.send()).toMatchObject(declined);
  expect(f.profile.peers[f.account]?.codeMismatch).toBe(true);
  expect(f.review.active(f.owner.sessionId, "claude-code")).toBe(false);
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
});

it("checks a known seller even if the agent changes the case of the public name", async () => {
  const f = await fixture();
  f.chats.push(f.chat);
  f.profile.peers[f.account] = { accepted: true };
  await f.find();
  Object.assign(f.replies.person as object, { code: "Y".repeat(43) });
  expect(await f.send("@" + f.name.toUpperCase())).toMatchObject(declined);
  expect(f.call.mock.calls.some(([m]) => m === "expect_identity" || m === "send")).toBe(false);
  expect(f.profile.peers[f.account]?.codeMismatch).toBe(true);
});

it.each(["person", "agent"])("blocks a conflicting seller code on account lookup for a %s", async who => {
  const f = await fixture();
  await f.find();
  Object.assign(f.replies.person as object, { code: null });
  Object.assign(f.replies.look_up as object, { code: "A".repeat(43) });
  if (who === "person") expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toMatch(/does not match/);
  else expect(await f.send()).toMatchObject(declined);
  expect(f.call.mock.calls.some(([m]) => m === "open_chat" || m === "send")).toBe(false);
  expect(f.profile.peers[f.account]).toBeUndefined();
});

it("does not shut out the person a false entry names, their own entry opens afterwards", async () => {
  const f = await fixture();
  // Another seller names this person's name and account with a code that is not theirs.
  const false_ = { ...seller(), contact: { ...f.row.contact, code: "A".repeat(43) } };
  f.rows.splice(0, 1, false_);
  await f.find();
  expect(await f.host.checkSeller(sellerForRow(false_.agent)!)).toMatch(/does not match/);
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "send"].includes(m))).toBe(false);
  expect(f.profile.peers[f.account]).toBeUndefined();
  // That person's own entry, with the right code.
  f.rows.splice(0, 1, f.row);
  await f.find();
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(f.profile.peers[f.account]?.codeMismatch).toBeFalsy();
  // An agent only knows the name. With two entries for it, it asks nobody and sends nothing.
  expect(await f.send()).toMatchObject(declined);
});

it.each(["person", "agent"])("keeps a running chat alive when a seller's entry names that person with another code (%s)", async who => {
  const f = await fixture();
  f.chats.push(f.chat);
  f.profile.peers[f.account] = { accepted: true };
  f.row.contact.code = "A".repeat(43);
  await f.find();
  if (who === "person") expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toMatch(/does not match/);
  else expect(await f.send()).toMatchObject(declined);
  // ARC would end that conversation for good, and its own contact text could not bring it back.
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "send"].includes(m))).toBe(false);
  expect(f.profile.peers[f.account]).toMatchObject({ codeMismatch: true });
  expect(f.profile.peers[f.account]?.contactCode).toBeUndefined();
  expect(await f.host.handle({ action: "show", chat: 8 })).toMatchObject({ inbox: { current: { stopped: "Sending is paused." } } });
  const text = "agenc:" + f.name + ":" + (f.replies.person as { code: string }).code;
  expect(await f.host.handle({ action: "checkContact", chat: 8, account: f.account, text }))
    .toMatchObject({ ok: true, inbox: { current: { chat: 8, checked: true, stopped: "" } } });
});

it("does not return seller names when access ends and resumes during a Market read", async () => {
  const f = await fixture();
  const { agentSellerNames } = await import("../market/marketContacts.js");
  let notify: (() => void) | undefined;
  const names = agentSellerNames({ enabled: () => true,
    onChange: (listener: () => void) => { notify = listener; return () => { notify = undefined; }; } });
  const page = { message: "Ready", services: [{ name: "Paint", provider_id: f.row.agent }] };
  const lookup = names.add(page, { publicContacts: async () => {
    notify?.();
    return { contacts: [f.row] };
  } });
  expect(await lookup).toEqual(page);
  expect(sellerForRow(f.row.agent)?.name).toBe(f.name);
  expect(notify).toBeUndefined();
});

it("bounds a seller's service title in the native question before a two million character name is copied", async () => {
  const f = await fixture();
  const name = "Garden\u200b\u202e\n”\u0600" + "🌳".repeat(1_000_000);
  await readSellers([{provider:f.row.agent,name}],f.publicContacts);
  ask.mockResolvedValueOnce({response:0});
  await f.send();
  const preview = ask.mock.calls[0][1];
  expect(preview.message.length).toBeLessThan(1600);
  expect(preview.message).toContain("Garden");
  expect(preview.message).not.toMatch(/[\u0600\u202e\u200b\ud800-\udfff]/u);
  expect(preview.detail).toBe("Claude Code for river: "+text);
  expect(f.call.mock.calls.filter(([m])=>m==="send")).toHaveLength(0);
});

it.each([false,true])("keeps a seller name out of a search that crosses the switch (initially enabled %s)", async enabled => {
  const { agentSellerNames } = await import("../market/marketContacts.js");
  const { installDesktopSchemaBoundary } = await import("../desktopSchemaBoundary.js");
  const f = await fixture();
  await f.find();
  const server = new McpServer({name:"agenc-market",version:"1"});
  const listeners = new Set<()=>void>();
  const host = Object.assign(f.review, { enabled:()=>enabled, onChange:(fn:()=>void)=>{
    listeners.add(fn); return ()=>listeners.delete(fn);
  }});
  installDesktopSchemaBoundary(server,()=>true,undefined,host);
  const change = () => { enabled = !enabled; for (const notify of listeners) notify(); };
  let first = true;
  registerMarketTools(server,{agentConnection:f.agentConnection,callScope:()=>"mainnet",publicContacts:f.publicContacts,
    publicSearch:async()=>{
      if (first) { first=false; if (enabled) change(); change(); }
      return {networkFee:price,total:1,services:[{listing:"L"+f.row.agent,name:"Paint",provider:f.row.agent,
        deliverySecs:60,price,details:"ready",record:"loading",inputs:[],outputs:[],terms:[]} as unknown as ServiceView]};
    }},null,{chatSession:f.owner.sessionId,sellerNames:agentSellerNames(host)});
  registerMessageTools(server,host,f.owner);
  const client = new Client({name:"pi",version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const find = async()=>JSON.stringify((await client.callTool({name:"market_find",arguments:{}})).content);
    expect(await find()).not.toContain("@"+f.name);
    expect(await find()).toContain("@"+f.name);
    change();
    expect(JSON.stringify(await client.listTools())).not.toContain("desktop_messages");
    const plain = await find();
    expect(plain).toContain("Paint");
    expect(plain).not.toContain("@"+f.name);
    expect(f.agentConnection).not.toHaveBeenCalled();
  } finally { await client.close(); await server.close(); }
});

it.each(["person", "agent"])("accepts only ASCII case changes in Messages answers for a %s writing to a seller", async who => {
  const f = await fixture();
  await f.find();
  Object.assign(f.replies.look_up as object, { nickname: f.name.toUpperCase() });
  Object.assign(f.replies.person as object, { nickname: f.name.toUpperCase() });
  if (who === "person") {
    expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
    expect((await f.host.handle({ action: "open", account: f.name, expected: f.account })).ok).toBe(true);
    expect((await f.host.handle({ action: "send", chat: 8, account: f.account, text })).ok).toBe(true);
  } else expect(await f.send()).toMatchObject({ status: "submitted" });
  expect(f.call.mock.calls.filter(([m]) => m === "send")).toHaveLength(1);
  f.found.account = other;
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe(changed);
});

it("keeps the Market check through answering an invitation before the first send", async () => {
  const f = await fixture();
  await f.find();
  f.chats.push(f.chat);
  f.chat.unread = 1;
  f.replies.messages = f.replies.unread = [{ chat: 8, account: f.account, id: 7, time: "2026-12-29T01:02:03Z",
    status: "received", differs: false, body: { text: "hello" } }];
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(await f.host.handle({ action: "open", account: f.name, expected: f.account }))
    .toMatchObject({ inbox: { current: { checked: false, marketName: f.name, request: true } } });
  expect((await f.host.handle({ action: "answer", account: f.account, chat: 8 })).ok).toBe(true);
  f.row.contact.code = "g".repeat(43);
  expect(await f.host.handle({ action: "send", chat: 8, account: f.account, text })).toMatchObject({ ok: false, unsent: true });
  expect(f.call.mock.calls.some(([m]) => m === "send")).toBe(false);
});

it("does not describe an old pin as checked for an agent asking about a replacement listing", async () => {
  const f = await fixture();
  f.chats.push(f.chat);
  f.profile.peers[f.account] = { accepted: true, contactCode: code };
  f.row.contact.code = "g".repeat(43);
  await f.find();
  expect(await f.send()).toMatchObject(declined);
  expect(ask.mock.calls.some(([, options]) => options.message.includes("Checked with the contact code."))).toBe(false);
  expect(f.call.mock.calls.some(([m, a]) => m === "send" || a?.replaces)).toBe(false);
});

it.each(["person", "agent"])("does not touch a good comparison for a stale seller code (%s)", async who => {
  const f = await fixture();
  f.chats.push(f.chat);
  const good = "g".repeat(43);
  Object.assign(f.replies.person as object, { code: good });
  expect(await f.host.handle({ action: "open", account: "agenc:" + f.name + ":" + good }))
    .toMatchObject({ inbox: { current: { checked: true } } });
  const saved = structuredClone(f.profile.peers[f.account]);
  await f.find();
  f.call.mockClear();
  const warning = "This seller's public contact has changed.";
  if (who === "person") expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe(warning);
  else expect(await f.send()).toMatchObject({ status: "declined", reason: warning });
  expect(f.profile.peers[f.account]).toEqual(saved);
  expect(f.call.mock.calls.some(([m]) => ["find_person", "expect_identity", "open_chat", "send"].includes(m))).toBe(false);
  expect(await f.host.handle({ action: "show", chat: 8 })).toMatchObject({ inbox: { current: { checked: true } } });
  expect((await f.host.handle({ action: "send", chat: 8, account: f.account, text })).ok).toBe(true);
});

it.each(["contact text", "Market"])("resumes an interrupted seller contact with %s", async via => {
  const f = await fixture();
  await f.find();
  const seller = sellerForRow(f.row.agent)!;
  expect(await f.host.checkSeller(seller)).toBe("ready");
  f.host.dispose();
  const next = f.start();
  await next.resume();
  expect(await next.handle({ action: "open", account: f.name })).toMatchObject({
    ok: false, checkAccount: f.account, error: "Paste their contact text in Contact details first.",
  });
  expect(f.chats).toEqual([]);
  expect(f.profile.peers[f.account]).toEqual({ contactCode: code, pendingMarket: true });
  if (via === "Market") {
    expect(await next.checkSeller(seller)).toBe("ready");
    expect(await next.handle({ action: "open", account: f.name, expected: f.account }))
      .toMatchObject({ inbox: { current: { account: f.account, checked: false, marketName: f.name } } });
  } else {
    expect(await next.handle({ action: "checkFirstContact", account: f.account, text: "agenc:" + f.name + ":" + code }))
      .toMatchObject({ inbox: { current: { account: f.account, checked: true, contactName: f.name } } });
  }
});

it("keeps a seller statement separate across restart until the person supplies matching text", async () => {
  const f = await fixture();
  await f.find();
  Object.assign(f.replies.person as object, { is_verified: true });
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  const result = await f.host.handle({ action: "open", account: f.name, expected: f.account });
  expect(result).toMatchObject({ inbox: { current: { checked: false, marketName: f.name, stopped: "" } } });
  expect((await f.host.handle({ action: "send", chat: 8, account: f.account, text })).ok).toBe(true);
  f.host.dispose();
  const next = f.start();
  await next.resume();
  await next.handle({ action: "start" });
  expect(await next.handle({ action: "show", chat: 8 })).toMatchObject({ inbox: {
    current: { checked: false, marketName: f.name },
  } });
  expect(await next.handle({ action: "checkContact", chat: 8, account: f.account, text: "agenc:" + f.name + ":" + code }))
    .toMatchObject({ inbox: { current: { checked: true, contactName: f.name } } });
  expect(f.profile.peers[f.account].marketName).toBeUndefined();
  expect(await next.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(await next.handle({ action: "show", chat: 8 })).toMatchObject({ inbox: { current: { checked: true } } });
});

it("tells the agent and the person who named a seller contact, even on a later read by ID", async () => {
  const f = await fixture();
  await f.find();
  const notice = "This seller names " + f.name + " as their contact. AgenC cannot check that " + f.name + " agrees.";
  expect((await f.send()).note).toContain(notice);
  expect(ask.mock.calls[0][1].message).toContain(notice);
  f.replies.messages = [{ chat: 8, account: f.account, id: 8, time: "2026-12-29T01:02:03Z",
    status: "received", differs: false, body: { text: "garden" } }];
  const reply = await f.client.callTool({ name: "desktop_messages_receive", arguments: { from: f.account } });
  const result = JSON.parse((reply.content as { text: string }[])[0]!.text);
  expect(result).toMatchObject({ status: "shared", untrustedText: "garden" });
  expect(result.note).toContain(notice);
  expect(ask.mock.calls.at(-1)![1].message).toContain(notice);
});

it.each(["look_up", "person", "open_chat"])("never promotes a seller after a failed %s", async step => {
  const f = await fixture();
  await f.find();
  const initial = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === step) throw Error("offline");
    return initial(m, args);
  });
  const status = await f.host.checkSeller(sellerForRow(f.row.agent)!);
  if (step === "open_chat") {
    expect(status).toBe("ready");
    expect((await f.host.handle({ action: "open", account: f.name, expected: f.account })).ok).toBe(false);
  } else expect(status).not.toBe("ready");
  f.call.mockImplementation(initial);
  f.chats.push(f.chat);
  expect(await f.host.handle({ action: "show", chat: 8 })).toMatchObject({ inbox: {
    current: { checked: false, stopped: "Sending is paused." },
  } });
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(await f.host.handle({ action: "open", account: f.name, expected: f.account }))
    .toMatchObject({ inbox: { current: { checked: false, marketName: f.name, stopped: "" } } });
});

it("rejects a removed seller on lookup even with a matching cached person", async () => {
  const f = await fixture();
  await f.find();
  Object.assign(f.replies.look_up as object, { is_removed: true });
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).not.toBe("ready");
  expect(await f.send()).toMatchObject(declined);
  expect(f.call.mock.calls.some(([m]) => ["open_chat", "send"].includes(m))).toBe(false);
});

it("warns about the seller claim even when the named person has an independent comparison", async () => {
  const f = await fixture();
  await f.find();
  await f.host.handle({ action: "open", account: "agenc:" + f.name + ":" + code });
  const saved = structuredClone(f.profile.peers[f.account]);
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe("ready");
  expect(await f.host.handle({ action: "open", account: f.name, expected: f.account })).toMatchObject({
    inbox: { current: { checked: true, contactName: f.name, marketName: f.name } },
  });
  expect(f.profile.peers[f.account]).toEqual(saved);
  expect((await f.send()).note).toContain("AgenC cannot check that " + f.name + " agrees.");
});

it("reopens after sleep during a Market contact check without accepting the late result", async () => {
  const f = await fixture();
  await f.find();
  let release!: () => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const late = new Promise<void>(resolve => { release = resolve; });
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (m, args) => {
    if (m === "expect_identity") { entered(); await late; }
    return original(m, args);
  });
  const prior = f.host.checkSeller(sellerForRow(f.row.agent)!);
  await waiting;
  f.host.pause();
  const resume = f.host.resume();
  await new Promise<void>(resolve => setImmediate(resolve));
  release();
  await resume;
  expect(await prior).not.toBe("ready");
  expect(await f.host.handle({ action: "start" })).toMatchObject({ inbox: { state: "open" } });
  expect(f.profile.peers[f.account]).toEqual({ contactCode: code, pendingMarket: true });
  expect(f.call.mock.calls.some(([m]) => ["look_up", "open_chat", "send"].includes(m))).toBe(false);
});

it.each([true, false])("refuses a changed seller in the pane and for an agent without pinning the new key (accepted %s)", async accepted => {
  const f = await fixture();
  f.chats.push(f.chat);
  f.profile.peers[f.account] = { accepted };
  Object.assign(f.replies.person as object, { has_new_identity: true });
  await f.find();
  expect(await f.send()).toMatchObject(declined);
  expect(await f.host.checkSeller(sellerForRow(f.row.agent)!)).toBe(changed);
  expect(f.profile.peers[f.account]).toEqual({ accepted });
  expect(f.call.mock.calls.some(([m]) => ["expect_identity", "open_chat", "send", "accept_identity"].includes(m))).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});
