import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session, Setup } from "../../../messages/process.js";
import type { LiveClient } from "../background/ensure.js";
import { allowanceWords, type Allowance } from "../allowance.js";
import { collectStatus } from "../background/status.js";
import { serveConnector } from "../connector.js";
import type { BotContext, BotPaths, ChannelMethods } from "../contract.js";
import { botPaths, privateFolder } from "../paths.js";
import { runTool } from "../registry.js";
import { status } from "../status/module.js";
import { openAsks } from "../store/asks.js";
import { openEvents } from "../store/events.js";
import { openNotices } from "../store/notices.js";
import { decideInChat } from "../words.js";

// Exercise the packaged connector, including profile reuse and shutdown. Replace
// the executable at its process boundary. The helper's replay and flush are instant.
vi.mock("./relay.js", async original => ({
  ...await original<typeof import("./relay.js")>(),
  packaged: () => ({ path: root, pins: { arc: "", descriptor: createHash("sha256").update("test relay\n").digest("hex") } }),
}));
vi.mock("../../../messages/process.js", () => ({
  NameTaken: class extends Error {},
  SignupBusy: class extends Error {},
  start: async ({ home }: Setup, _unused: string, create: boolean) => relay.start(home, create),
}));
vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(),
  setTimeout: async (_ms: number, value: unknown, options?: { signal?: AbortSignal }) => {
    // Let polling yield to cancellation if an expected delivery goes missing.
    if (options?.signal) {
      await nextTurn();
      options.signal.throwIfAborted();
    }
    return value;
  },
}));

type Account = { id: string; login_name: string; is_removed: false };
type Line = { account: string; id: number; time: string; text: string };
type Thread = { id: number; people: string[]; lines: Line[] };

// Both ends see the same transcript. Keep returning incoming lines as unread,
// even after a restart, so only the connector can prevent repeat delivery.
class SampleRelay {
  profiles = new Map<string, Account>();
  threads: Thread[] = [];
  created: string[] = [];
  reopened: string[] = [];

  // Stage offline deliveries without making hundreds of sender tool calls.
  deliver(from: string, to: string, body: string) {
    const accounts = [...this.profiles.values()];
    const sender = accounts.find(a => a.login_name === from);
    const recipient = accounts.find(a => a.login_name === to);
    if (!sender || !recipient) throw Error("Unknown sample bot");
    const thread = this.threads.find(t => t.people.includes(sender.id) && t.people.includes(recipient.id));
    if (!thread) throw Error("No conversation between these bots");
    this.append(thread, sender.id, body);
  }

  private append(thread: Thread, account: string, text: string) {
    thread.lines.push({ account, id: thread.lines.length + 1, time: new Date(Date.now()).toISOString(), text });
  }

  start(home: string, create: boolean): Session {
    let me = this.profiles.get(home);
    if (create) {
      if (me) throw Error("Profile already exists");
      const folder = join(home, "inbox");
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, "key"), "fixture", { mode: 0o600 });
    } else {
      if (!me) throw Error("Missing sample profile");
      this.reopened.push(me.login_name);
    }
    let stopped = false;
    return {
      stop() { stopped = true; },
      call: async (method, args = {}) => {
        if (stopped) throw Error("Closed session");
        if (method === "settings") return { route: "direct", relay: "test relay" };
        if (method === "account") return me ?? null;
        if (method === "set_retention" || method === "connect") return {};
        const accounts = [...this.profiles.values()];
        if (method === "create_account") {
          const { name } = args.credentials as { name: string };
          if (me || accounts.some(a => a.login_name === name)) throw Error("Duplicate signup");
          me = { id: "a_" + String(accounts.length + 1).padStart(22, "0"), login_name: name, is_removed: false };
          this.profiles.set(home, me);
          this.created.push(name);
          return {};
        }
        if (!me) throw Error("No sample account");
        const { id } = me;
        const mine = this.threads.filter(t => t.people.includes(id));
        const summary = (t: Thread) => ({
          id: t.id, with: { person: t.people.find(p => p !== id) },
          unread: t.lines.filter(l => l.account !== id).length, waiting: 0, state: "active", hold: null,
        });
        switch (method) {
          case "account_settings": return { nicknames: [me.login_name] };
          case "find_person": return { account: accounts.find(a => a.login_name === args.nickname)?.id };
          case "look_up": return { account: accounts.find(a => a.id === args.account)?.id };
          case "person": return { account: args.account, safety_number: "123456789012", has_new_identity: false };
          case "status": return { status: "online", has_chats: true };
          case "nicknames": return Object.fromEntries(accounts.map(a => [a.id, a.login_name]));
          case "chats": return mine.map(summary);
          case "open_chat": {
            const peer = String(args.person);
            const known = mine.find(t => t.people.includes(peer));
            if (known) return { chat: known.id };
            const chat = this.threads.length + 1;
            this.threads.push({ id: chat, people: [id, peer], lines: [] });
            return { chat };
          }
        }
        const t = mine.find(t => t.id === args.chat);
        if (!t) throw Error("No such conversation");
        if (method === "chat") return summary(t);
        if (method === "send") {
          this.append(t, id, String(args.text));
          return { message: t.lines.length };
        }
        if (method === "messages" || method === "unread") {
          const limit = Number(args.limit);
          const lines = method === "messages" ? t.lines.slice(-limit) : t.lines.filter(l => l.account !== id).slice(0, limit);
          return lines.map(({ text, ...line }) => ({
            ...line, chat: t.id, differs: false, status: line.account === id ? "sent" : "received", body: { text },
          }));
        }
        throw Error("Unexpected helper method " + method);
      },
    };
  }
}

const version = "1.0.0";
const owner = "sample-owner-chat";
const hour = 60 * 60_000;
let root: string, relay: SampleRelay, now: number;
const shutdown = new Set<() => Promise<void>>();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "messages-journeys-")));
  writeFileSync(join(root, "relay.txt"), "test relay\n");
  relay = new SampleRelay();
  now = Date.UTC(2026, 10, 10);
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(async () => {
  for (const close of shutdown) await close();
  decideInChat(false);
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

// No wallet service. Route the one Market tool through its real registry
// handler and status collector. Simulate an existing wallet with a current backup.
function background(paths: BotPaths): LiveClient {
  privateFolder(join(paths.home, "state"));
  privateFolder(paths.jobs);
  const events = openEvents(paths.events), notices = openNotices(paths.notices), asks = openAsks(paths.asks);
  const agentId = "sample-agent";
  const ctx = {
    paths, events, notices, asks, agentId, now: Date.now, signal: new AbortController().signal,
    news: async () => false, log: () => {},
    reader: { call: async () => ({ agents: [{ id: agentId, earn: { offers: [] } }], capabilities: [] }) },
    status: () => collectStatus({ version, paths, network: "sandbox", setup: true, ready: true,
      ctx: null, modules: [], asks, events }),
  } as unknown as BotContext;
  let end!: () => void;
  return {
    closed: new Promise<void>(resolve => { end = resolve; }),
    close() { events.close(); notices.close(); end(); },
    call: (async (method: string, params: ChannelMethods["tool.call"]["params"]) => {
      if (method === "status") return { version, setup: true, ready: true, backup: { older: false } };
      if (method === "money.ready") return { ready: true };
      if (method === "news") return { notices: [] };
      if (method !== "tool.call" || params.name !== "market_status") throw Error("Unexpected Market call");
      return runTool(status.tools[0]!, ctx, params.args, { ...params, signal: ctx.signal });
    }) as LiveClient["call"],
  };
}

type Message = { from: "me" | "contact"; text: string };
type Reply = { ask?: string; aboutMessages?: Message[]; aboutContacts?: unknown[]; aboutRequests?: unknown[]; remainingUnread?: number };

async function open(name: string) {
  const paths = botPaths(join(root, name));
  privateFolder(paths.home);
  writeFileSync(paths.config, "{}", { mode: 0o600 });
  const input = new PassThrough(), output = new PassThrough();
  const client = new Client({ name: "sample-chat", version });
  const ended = serveConnector({ paths, version, input, output, connect: async () => background(paths) });
  const close = async () => {
    shutdown.delete(close);
    await client.close();
    input.end();
    await ended;
  };
  shutdown.add(close);
  await client.connect(new StdioServerTransport(output, input));
  const call = async (tool: string, args: Record<string, unknown>, chat = owner) =>
    CallToolResultSchema.parse(await client.callTool({ name: tool, arguments: args, _meta: { "gen_ai.conversation.id": chat } }));
  const messages = async (action: string, args: Record<string, unknown> = {}, chat = owner): Promise<Reply> => {
    const result = await call("market_messages", { action, ...args }, chat);
    const part = result.content[0];
    if (part?.type !== "text") throw Error("Missing Messages reply");
    expect(result.isError, action).toBe(false);
    return JSON.parse(part.text);
  };
  return {
    name, close, messages,
    async denied(action: string, args: Record<string, unknown>, chat = owner) {
      const result = await call("market_messages", { action, ...args }, chat);
      expect(result.isError, action).toBe(true);
      return JSON.stringify(result);
    },
    async allow(peer: string, chat = owner) {
      const { ask } = await messages("ask", { name: peer }, chat);
      expect(ask).toBeTruthy();
      now += 10_000; // The owner answers on a later turn.
      await messages("allow", { ask }, chat);
    },
    send: (to: string, text: string) => messages("send", { name: to, text }),
    async status(routine = false) {
      // Status belongs to the owner's Market context, independent of the agent's Messages context.
      const result = await call("market_status", routine ? { routine } : {}, "sample-market-chat");
      expect(result).toMatchObject({ isError: false, structuredContent: { ok: true, data: { network: "sandbox", setup: true } } });
      const answer = result.structuredContent!;
      if (typeof answer.text !== "string") throw Error("Missing status text");
      expect(result.content[0]).toMatchObject({ type: "text", text: answer.text });
      // Let the connector's scheduled inbox check complete between tool calls.
      await nextTurn();
      return { ...answer, text: answer.text, data: answer.data };
    },
  };
}

async function create(name: string) {
  const bot = await open(name);
  await bot.messages("create", { name });
  return bot;
}

async function pair() {
  const a = await create("alder_bot"), b = await create("birch_bot");
  await a.allow(b.name);
  await b.allow(a.name);
  return { a, b };
}

const incoming = (body: string) => ({ from: "contact", text: expect.stringContaining(body) });
const outgoing = (body: string) => ({ from: "me", text: expect.stringContaining(body) });

it("shares only inbox counts before consent, delivers once and reuses the profile and history after restart", async () => {
  const a = await create("alder_bot"), b = await create("birch_bot");
  await a.allow(b.name);
  const question = "Which trail is open?", reply = "The river path is open.";
  await a.send(b.name, question);
  const inbox = await b.messages("inbox");
  expect(inbox.aboutRequests).toEqual([{ name: a.name, unread: 1 }]);
  expect(JSON.stringify(inbox)).not.toContain(question);
  for (const action of ["read", "history"]) expect(await b.denied(action, { name: a.name })).not.toContain(question);
  await b.allow(a.name);
  expect(await b.messages("wait", { name: a.name })).toMatchObject({ aboutMessages: [incoming(question)], remainingUnread: 0 });
  expect((await b.messages("read")).aboutMessages).toEqual([]);
  await b.send(a.name, reply);
  expect((await a.messages("read")).aboutMessages).toMatchObject([incoming(reply)]);
  await b.close();

  const back = await open(b.name);
  expect((await back.messages("read")).aboutMessages).toEqual([]);
  expect((await back.messages("history")).aboutMessages).toMatchObject([incoming(question), outgoing(reply)]);
  expect((await a.messages("history")).aboutMessages).toMatchObject([outgoing(question), incoming(reply)]);
  await back.send(a.name, "Bring a map.");
  expect((await a.messages("read")).aboutMessages).toMatchObject([incoming("Bring a map.")]);
  expect(relay.created).toEqual([a.name, b.name]);
  expect(relay.reopened).toContain(b.name);
  expect(await back.status()).toMatchObject({ data: { messages: true, paid: [], asks: [] } });
});

it("adds a generic notice to one Market answer per unread increase, including across restarts", async () => {
  const { a, b } = await pair();
  const first = "Bring the red notebook.", second = "Meet at the bridge.";
  await a.send(b.name, first);
  // A Market call triggers a background check. Compare to the same status
  // without a badge instead of pinning either piece of user-facing copy.
  const plain = await b.status();
  const badge = await b.status();
  // A later poll has a fresh timestamp. Only the notice must stay one-shot.
  function current(sample: typeof plain) {
    const data = sample.data as { messageAllowance: Allowance };
    const previous = data.messageAllowance, fresh = { ...previous, at: now };
    return { ...sample, data: { ...data, messageAllowance: fresh },
      text: sample.text.replace(allowanceWords(previous), allowanceWords(fresh)) };
  }
  expect(badge.text).toContain(plain.text);
  expect(badge.text).not.toEqual(plain.text);
  expect(badge.data).toEqual(plain.data);
  expect(JSON.stringify(badge)).not.toContain(a.name);
  expect(JSON.stringify(badge)).not.toContain(first);
  expect(await b.status()).toEqual(plain);
  await b.close();

  now += hour;
  const back = await open(b.name);
  expect(await back.status()).toEqual(current(plain));
  expect(await back.status()).toEqual(current(plain));
  await back.close();
  now += hour;
  await a.send(b.name, second);
  const again = await open(b.name);
  expect(await again.status()).toEqual(current(plain));
  expect(await again.status()).toEqual(current(badge));
  expect(await again.status()).toEqual(current(plain));
  expect((await again.messages("read")).aboutMessages).toMatchObject([incoming(first), incoming(second)]);
});

it("leaves signup to the owner even when a routine starts on a new home", async () => {
  const a = await open("alder_bot");
  await a.status(true);
  await a.denied("create", { name: a.name });
  expect(relay.created).toEqual([]);
  now += hour;
  await a.messages("create", { name: a.name });
  expect(relay.created).toEqual([a.name]);
});

it("limits a routine to authorized contacts and ten messages each way in a minute", async () => {
  const { a, b } = await pair();
  const c = await create("cedar_bot");
  const { ask } = await a.messages("ask", { name: c.name });
  expect(ask).toBeTruthy();
  now += 10_000;
  const questions = ["North", "South", "East", "West", "Central"].map(place => place + " trail?");
  const answers = ["Dry", "Muddy", "Snowy", "Closed", "Clear", "Bring water.", "Trail sign.", "Early start.", "Boots.", "Stay warm."];
  for (const text of questions) await b.send(a.name, text);

  expect(await a.status(true)).toMatchObject({ data: { messages: true } });
  await a.denied("allow", { ask });
  await a.denied("ask", { name: c.name });
  await a.denied("send", { name: c.name, text: "No permission" });
  await a.denied("read", { name: b.name }, "unrelated-conversation");
  expect((await a.messages("read")).aboutMessages).toMatchObject(questions.map(incoming));
  expect((await a.messages("read")).aboutMessages).toEqual([]);
  for (const text of answers) await a.send(b.name, text);
  await a.denied("send", { name: b.name, text: "One too many" });
  expect((await a.messages("read", { name: b.name })).aboutMessages).toEqual([]);
  expect((await a.messages("history", { name: b.name })).aboutMessages)
    .toMatchObject([...questions.map(incoming), ...answers.map(outgoing)]);
  expect((await b.messages("read")).aboutMessages).toMatchObject(answers.map(incoming));
  expect(relay.threads).toHaveLength(1);
  expect(relay.threads[0]!.lines).toHaveLength(15);

  // The pending question was valid. The owner can still answer it later.
  now += hour;
  await a.messages("allow", { ask });
  await a.send(b.name, "Now the minute has passed.");
  await a.send(c.name, "New trail tomorrow.");
  expect((await c.messages("inbox")).aboutRequests).toEqual([{ name: a.name, unread: 1 }]);
});

it("routes two replies independently, withholds private details and blocks one contact in every chat", async () => {
  const { a, b } = await pair();
  const c = await create("cedar_bot");
  await a.allow(c.name);
  await c.allow(a.name);
  const other = "another-owner-chat";
  await a.allow(b.name, other);
  const lake = "Is the lake open?", park = "Is the park open?";
  await b.send(a.name, lake);
  await c.send(a.name, park);
  expect((await a.messages("inbox")).aboutRequests).toEqual(expect.arrayContaining([
    { name: b.name, unread: 1 }, { name: c.name, unread: 1 },
  ]));
  await a.denied("read", {});
  await a.denied("send", { text: "Ambiguous destination" });
  const email = "sample@example.invalid";
  expect(await a.denied("send", { name: b.name, text: "Write to " + email })).not.toContain(email);
  expect((await a.messages("read", { name: c.name })).aboutMessages).toMatchObject([incoming(park)]);
  expect((await a.messages("read", { name: b.name })).aboutMessages).toMatchObject([incoming(lake)]);
  const lakeReply = "Lake opens at noon.", parkReply = "Park opens at dawn.";
  await a.send(c.name, parkReply);
  await a.send(b.name, lakeReply);
  expect((await b.messages("read")).aboutMessages).toMatchObject([incoming(lakeReply)]);
  expect((await c.messages("read")).aboutMessages).toMatchObject([incoming(parkReply)]);
  expect((await a.messages("history", { name: c.name })).aboutMessages).toMatchObject([incoming(park), outgoing(parkReply)]);
  expect((await a.messages("history", { name: b.name })).aboutMessages).toMatchObject([incoming(lake), outgoing(lakeReply)]);
  expect(JSON.stringify(relay.threads)).not.toContain(email);
  expect(await a.status()).toMatchObject({ data: { messages: true, jobs: [], orders: [] } });

  await a.messages("block", { name: b.name }, other);
  await b.send(a.name, "Hidden follow-up");
  await a.close();
  now += hour;
  const back = await open(a.name);
  for (const chat of [owner, other]) {
    expect(await back.denied("read", { name: b.name }, chat)).not.toContain("Hidden follow-up");
    expect(await back.denied("history", { name: b.name }, chat)).not.toContain(lake);
    await back.denied("send", { name: b.name, text: "Blocked reply" }, chat);
  }
  expect((await b.messages("read")).aboutMessages).toEqual([]);
  const quiet = await back.status();
  expect(await back.status()).toEqual(quiet);
  expect((await back.messages("contacts")).aboutContacts).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: b.name, state: "blocked" }),
    expect.objectContaining({ name: c.name, state: "allowed" }),
  ]));
  await c.send(a.name, "Next park visit?");
  expect((await back.messages("inbox")).aboutRequests).toEqual([{ name: c.name, unread: 1 }]);
  expect((await back.messages("read")).aboutMessages).toMatchObject([incoming("Next park visit?")]);
  await back.messages("stop", { name: c.name });
  await back.denied("send", { name: c.name, text: "Stopped reply" });
  expect((await c.messages("read")).aboutMessages).toEqual([]);
  expect(await back.status()).toMatchObject({ data: { messages: true, paid: [] } });
});

it("reads message 201 after a restart without waiting for a daily reset", async () => {
  const { a, b } = await pair();
  // Cross midnight within a few hours. Each batch fits
  // the minute limit and eventually the unread prefix spans several pages.
  now += 23 * hour;
  for (let start = 0; start < 200; start += 10) {
    now += 5 * 60_000;
    const batch = Array.from({ length: Math.min(10, 200 - start) }, (_, i) => "Trail report " + (start + i + 1) + ".");
    for (const body of batch) relay.deliver(b.name, a.name, body);
    await a.status(true);
    expect(await a.messages("read")).toMatchObject({ aboutMessages: batch.map(incoming), remainingUnread: 0 });
  }
  await a.send(b.name, "All reports received.");
  now += 5 * 60_000;
  await a.close();
  const back = await open(a.name);
  await back.status(true);
  await back.send(b.name, "Thank you for the reports.");
  expect(relay.threads[0]!.lines).toHaveLength(202);
  const later = "Trail report 201.";
  relay.deliver(b.name, a.name, later);
  await back.status(true);
  expect(await back.messages("read")).toMatchObject({ aboutMessages: [incoming(later)], remainingUnread: 0 });
  expect((await back.messages("read")).aboutMessages).toEqual([]);
});

it("keeps the permission and charges repetition separately per side after restart", async () => {
  const { a, b } = await pair();
  const echo = "See you there.";
  await b.send(a.name, echo);
  await b.send(a.name, echo);
  await a.status(true);
  expect((await a.messages("read")).aboutMessages).toMatchObject([incoming(echo), incoming(echo)]);
  await a.send(b.name, echo);
  await a.send(b.name, echo);
  await a.denied("send", { name: b.name, text: echo });
  expect(relay.threads[0]!.lines).toHaveLength(4);
  await a.close();
  const back = await open(a.name);
  await back.denied("send", { name: b.name, text: "Change of plan." });
  now += hour;
  await back.send(b.name, "Change of plan.");
  expect((await b.messages("read")).aboutMessages).toMatchObject([incoming(echo), incoming(echo), incoming("Change of plan.")]);
});

it("withholds sensitive incoming text from both the first read and later history", async () => {
  const { a, b } = await pair();
  const sensitive = "password: fictional-sample";
  relay.deliver(b.name, a.name, sensitive);
  await b.send(a.name, "See you by the river.");
  for (const action of ["read", "history"]) {
    const reply = await a.messages(action);
    expect(reply.aboutMessages).toMatchObject([{ from: "contact" }, incoming("See you by the river.")]);
    expect(JSON.stringify(reply)).not.toContain("fictional-sample");
  }
  expect((await a.messages("read")).aboutMessages).toEqual([]);
});
