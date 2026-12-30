import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveClient } from "../background/ensure.js";
import { serveConnector } from "../connector.js";
import { moneyReady } from "../background/money.js";
import type { BotContext, BotStatus } from "../contract.js";
import { botPaths, privateFolder } from "../paths.js";
import { decideInChat } from "../words.js";
import type { Messages } from "./desk.js";
import { Relay, type Connect } from "./relay.js";

// The sample helper has no connection delay, replay delay or send queue.
vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(),
  setTimeout: async () => undefined,
}));

const version = "1.0.0";
const paper = { name: "paper_kite", id: "a_" + "k".repeat(22) };
const ink = { name: "ink_cloud", id: "a_" + "i".repeat(22) };
type Line = { account: string; id: number; time: string; body: { text: string } };
type Reply = Awaited<ReturnType<Messages["run"]>>;
let home: string, now: number, lines: Line[];
const clients = new Set<() => Promise<void>>();

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "ordinary-chat-")));
  lines = [];
  now = Date.UTC(2026, 10, 1);
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(async () => {
  for (const close of clients) await close();
  decideInChat(false);
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

// One shared conversation. The helper keeps reporting the full incoming prefix
// until a read receipt. Local delivery progress must survive a new connector.
function relay(me: typeof paper, peer: typeof paper): Connect {
  return async create => {
    if (create && create !== me.name) throw Error("Unknown sample name");
    return new Relay({
      stop() {},
      async call(method, args = {}) {
        const incoming = lines.filter(line => line.account === peer.id);
        const chat = { id: 1, with: { person: peer.id }, unread: incoming.length, waiting: 0, state: "active", hold: null };
        switch (method) {
          case "find_person": return { account: args.nickname === peer.name ? peer.id : undefined };
          case "look_up": return { account: peer.id };
          case "open_chat": return { chat: 1 };
          case "person": return { account: peer.id, safety_number: "123456789012", has_new_identity: false };
          case "status": return { status: "online", has_chats: true };
          case "chat": return chat;
          case "chats": return [chat];
          case "nicknames": return { [peer.id]: peer.name };
          case "send":
            lines.push({ account: me.id, id: lines.length + 1, time: new Date(now).toISOString(), body: { text: String(args.text) } });
            return { message: lines.length };
          case "unread":
          case "messages": {
            const limit = Number(args.limit);
            const rows = method === "unread" ? incoming.slice(0, limit) : lines.slice(-limit);
            return rows.map(line => ({ ...line, chat: 1, differs: false, status: line.account === me.id ? "sent" : "received" }));
          }
          default: throw Error("Unexpected sample helper call " + method);
        }
      },
    }, me.id, me.name, []);
  };
}

const backup = () => ({ file: "sample.agencbackup", madeAt: now, safe: true, older: false });

async function open(me = paper, wallet: "new" | "ready" = "ready", checkReady?: () => Promise<{ ready: true }>) {
  const peer = me === paper ? ink : paper;
  const paths = botPaths(privateFolder(join(home, me.name)));
  const setup = wallet === "ready";
  if (setup && !existsSync(paths.config)) writeFileSync(paths.config, "{}", { mode: 0o600 });
  const purse = { known: true, sol: "0 SOL", usdc: "0.00 USDC", heldSol: "0 SOL", heldUsdc: "0.00 USDC" };
  const status: Partial<BotStatus> = {
    version, setup, ready: setup, network: "sandbox", deposits: [], backup: setup ? backup() : null,
    wallet: setup ? "sample" : undefined, purse: setup ? purse : null,
  };
  const calls: string[] = [];
  const connect = vi.fn(async (): Promise<LiveClient> => {
    let close!: () => void;
    const closed = new Promise<void>(resolve => { close = resolve; });
    return { closed, close, call: (async (method: string) => {
      calls.push(method);
      if (method === "status") return status;
      if (method === "money.ready" && status.ready && status.backup && !status.backup.older) return checkReady ? checkReady() : { ready: true };
      throw Error("Unexpected sample background call " + method);
    }) as LiveClient["call"] };
  });
  const input = new PassThrough(), output = new PassThrough();
  const client = new Client({ name: "sample-chat", version });
  const ended = serveConnector({ paths, version, input, output, modules: [], connect, messages: relay(me, peer) });
  const close = async () => {
    clients.delete(close);
    await client.close();
    input.end();
    await ended;
  };
  clients.add(close);
  await client.connect(new StdioServerTransport(output, input));
  async function call(action: string, args: Record<string, unknown>, denied: boolean) {
    const reply = CallToolResultSchema.parse(await client.callTool({
      name: "market_messages", arguments: { action, ...args }, _meta: { "gen_ai.conversation.id": "sample-conversation" },
    }));
    const part = reply.content[0];
    if (part?.type !== "text") throw Error("Expected Messages text");
    expect(reply.isError, action + " " + part.text.slice(0, 130)).toBe(denied);
    return part.text;
  }
  const run = async (action: string, args: Record<string, unknown> = {}): Promise<Reply> =>
    JSON.parse(await call(action, args, false));
  const allow = async (question: Reply) => {
    expect(question.ask).toBeTruthy();
    now += 10_000; // A separate turn for the person's answer.
    return run("allow", { ask: question.ask });
  };
  return {
    run, close, paths, status, purse, connect, calls, allow,
    denied: (action: string, args: Record<string, unknown> = {}) => call(action, args, true),
    approve: async () => allow(await run("ask", { name: peer.name })),
    send: (text: string) => run("send", { name: peer.name, text }),
  };
}

async function pair() {
  const chat = await open(), sender = await open(ink);
  await chat.approve();
  await sender.approve();
  return { chat, sender };
}

const outgoing = (text: string) => ({ from: "me", state: "sent", text: "Grok for " + paper.name + ": " + text });
const incoming = (text: string) => ({ from: "contact", state: "received", text: "Grok for " + ink.name + ": " + text });

it("offers wallet and backup setup separately from permission for a first contact", async () => {
  const chat = await open(paper, "new");
  expect((await chat.run("create", { name: paper.name })).text).toContain("@" + paper.name);
  expect((await chat.run("contacts")).aboutContacts).toEqual([]);
  const prompt = await chat.denied("ask", { name: ink.name });
  expect(prompt).toMatch(/wallet/i);
  expect(prompt).toMatch(/backup/i);
  expect(chat.connect).not.toHaveBeenCalled();
  expect(existsSync(chat.paths.config)).toBe(false);
  expect(lines).toEqual([]);
});

it.each(["0.00 USDC", "1.00 USDC"])("asks for a backup with %s and waits for a separate yes to talk", async balance => {
  const chat = await open();
  chat.purse.usdc = balance;
  chat.status.backup = null;
  const name = ink.name;
  expect(await chat.denied("ask", { name })).toMatch(/backup/i);
  expect(chat.calls).toEqual(["status"]);
  chat.status.backup = backup();
  const question = await chat.run("ask", { name });
  expect(question.text).toContain("@" + name);
  expect(question.guidance).toMatch(/explicit new yes/i);
  expect((await chat.run("contacts")).aboutContacts).toEqual([]);
  await chat.denied("send", { name, text: "¿Listo? 🪁" });
  expect(lines).toEqual([]);
  expect(chat.calls).not.toContain("money.ready");
  await chat.allow(question);
  expect(chat.calls).toContain("money.ready");
  expect((await chat.run("contacts")).aboutContacts).toMatchObject([{ name, state: "allowed" }]);
});

it("explains a pending purchase at the first yes and waits for another decision", async () => {
  let starting = true, switchPending = false;
  const checkReady = () => moneyReady({
    paths: chat.paths, agentId: "a", asks: { list: () => [] },
    reader: { call: async (method: string) => {
      if (method === "wallet.pendingTransfers") return [];
      if (method === "jobs.list") return { jobs: [{ status: starting ? "starting" : "working" }] };
      if (method === "overview") return { agents: [{ id: "a", earn: { switchPending } }] };
      throw Error("Unexpected call " + method);
    } },
  } as unknown as BotContext);
  const chat = await open(paper, "ready", checkReady);
  const question = await chat.run("ask", { name: ink.name });
  now += 10_000;
  expect(await chat.denied("allow", { ask: question.ask })).toContain("Wait for pending wallet steps to finish");
  starting = false;
  switchPending = true;
  const again = await chat.run("ask", { name: ink.name });
  now += 10_000;
  expect(await chat.denied("allow", { ask: again.ask })).toContain("Finish the wallet change");
  switchPending = false;
  await chat.denied("send", { name: ink.name, text: "Hello" });
  expect(lines).toEqual([]);
  await chat.approve();
  await chat.send("Hello");
  expect(lines).toHaveLength(1);
});

it("switches between Spanish and Chinese with emoji and reopens both sides in order", async () => {
  const { chat: a, sender: b } = await pair();
  const start = "¿Pintamos una cometa azul? 🎨", answer = "好呀，再画一朵云吧！☁️";
  const change = "再加一道彩虹，怎么样？🌈", finish = "¡Sí, quedará genial! 🧑‍🎨";
  await a.send(start);
  expect((await b.run("read")).aboutMessages).toMatchObject([{ from: "contact", text: outgoing(start).text }]);
  await b.send(answer);
  expect((await a.run("read")).aboutMessages).toMatchObject([incoming(answer)]);
  await a.send(change);
  expect((await b.run("read")).aboutMessages).toMatchObject([{ from: "contact", text: outgoing(change).text }]);
  await a.close();
  await b.send(finish);

  const back = await open();
  const history = [outgoing(start), incoming(answer), outgoing(change), incoming(finish)];
  expect(await back.run("history")).toMatchObject({ aboutMessages: history, remainingUnread: 0 });
  expect(await back.run("read")).toMatchObject({ aboutMessages: [], remainingUnread: 0 });
  expect((await back.run("history")).aboutMessages).toMatchObject(history);
});

it("counts only messages still to read when the helper repeats older deliveries", async () => {
  const { chat, sender } = await pair();
  const first = "La cometa está lista. 🪁";
  await sender.send(first);
  expect((await chat.run("inbox")).aboutRequests).toEqual([{ name: ink.name, unread: 1 }]);
  expect(await chat.run("read")).toMatchObject({ aboutMessages: [incoming(first)], remainingUnread: 0 });
  await chat.close();

  const next = "风来了！🍃";
  await sender.send(next);
  const back = await open();
  const inbox = await back.run("inbox");
  expect(inbox.aboutRequests).toEqual([{ name: ink.name, unread: 1 }]);
  expect(JSON.stringify(inbox)).not.toContain(next);
  expect(await back.run("read")).toMatchObject({ aboutMessages: [incoming(next)], remainingUnread: 0 });
  expect((await back.run("inbox")).aboutRequests).toEqual([]);
});

it("reports the one unread line left by the minute limit and delivers it once after restart", async () => {
  const { chat, sender } = await pair();
  const colors = ["Azul", "Rojo", "Verde", "Amarillo", "Naranja", "Violeta", "Rosa", "Blanco", "Negro", "Gris"];
  for (const color of colors) await sender.send(color);
  now += 61_000;
  const last = "还有金色！✨";
  await sender.send(last);
  const page = await chat.run("read");
  expect(page).toMatchObject({ aboutMessages: colors.map(incoming), remainingUnread: 1 });
  expect(page.text).toContain("1 unread remaining");
  await chat.close();
  now += 61_000;
  const back = await open();
  expect(await back.run("read")).toMatchObject({ aboutMessages: [incoming(last)], remainingUnread: 0 });
  expect(await back.run("read")).toMatchObject({ aboutMessages: [], remainingUnread: 0 });
});

it("keeps a block visible and the inbox quiet until an explicit unblock, then shows only new lines", async () => {
  const { chat, sender } = await pair();
  const name = ink.name;
  const earlier = "¡Hasta luego! 👋", hidden = "还有一只风筝。🪁";
  await chat.send(earlier);
  expect((await chat.run("block", { name })).text).toContain("@" + name);
  await chat.close();
  await sender.send(hidden);

  const back = await open();
  const blocked = [{ name, state: "blocked" }];
  expect((await back.run("contacts")).aboutContacts).toEqual(blocked);
  expect((await back.run("inbox")).aboutRequests).toEqual([]);
  expect(await back.denied("history", { name })).not.toContain(earlier);
  expect(await back.denied("read", { name })).not.toContain(hidden);
  await back.denied("send", { name, text: "¿De qué color?" });
  expect(lines).toHaveLength(2);
  const question = await back.run("ask", { name });
  expect(question.text).toContain("@" + name);
  expect(question.text).toMatch(/blocked.*yes.*unblock/i);
  expect((await back.run("contacts")).aboutContacts).toEqual(blocked);
  expect((await back.allow(question)).text).toMatch(/unblocked/i);
  expect((await back.run("contacts")).aboutContacts).toMatchObject([{ name, state: "allowed" }]);
  const fresh = "Hoy hace sol. ☀️";
  await sender.send(fresh);
  expect(await back.run("read")).toMatchObject({ aboutMessages: [incoming(fresh)], remainingUnread: 0 });
  expect((await back.run("history")).aboutMessages).toMatchObject([incoming(fresh)]);
});

it("allows a new everyday request after Stop only with a fresh yes, then delivers arbitrary text once", async () => {
  const { chat, sender } = await pair();
  const name = ink.name;
  await chat.send("Good morning!");
  await chat.run("stop", { name });
  const text = "How is your day going? ¿Quedamos mañana para revisar el diseño?";
  const denied = JSON.parse(await chat.denied("send", { name, text }));
  expect(denied.guidance).toMatch(/ask.*show the question.*yes/i);
  const next = await chat.run("ask", { name });
  expect(next.text).toContain("@" + name);
  expect(lines).toHaveLength(1);
  await chat.allow(next);
  await chat.send(text);
  expect((await sender.run("read")).aboutMessages?.at(-1)).toMatchObject({ text: outgoing(text).text });
  expect(lines).toHaveLength(2);
  await sender.send("明天上午十点，可以吗？");
  expect((await chat.run("read")).aboutMessages?.at(-1)).toMatchObject(incoming("明天上午十点，可以吗？"));
  expect((await chat.run("read")).aboutMessages).toEqual([]);
  expect(lines).toHaveLength(3);
});
