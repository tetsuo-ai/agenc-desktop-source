/** An order goes to the background part with what market_find showed of its service in the same conversation. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import type { ServiceView } from "../../../../vendor/agenc-wallet/types.js";
import type { LiveClient } from "../background/ensure.js";
import { serveConnector } from "../connector.js";
import { botPaths } from "../paths.js";
import type { BotContext } from "../contract.js";
import { OTHERS_WORDS } from "../words.js";
import { browse } from "./module.js";
import { MODULES } from "../registry.js";

const LISTING = "FakeService111111111111111111111111111111111";
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
let price = 100;
vi.mock("../programs.js", async original => ({ ...await original<object>(), serviceFile: () => "service.mjs" }));
vi.mock("../../../market/marketFind.js", async original => ({ ...await original<object>(), createPublicCatalogClient: () => ({ close() {},
  search: async () => ({ discovery: "service-discovery-v1", total: 1, networkFee: usd(1), services: [{ listing: LISTING, name: "Haiku Writer", summary: "A poem.", description: "A poem.", category: "writing", tags: [], inputs: [],
    outputs: [], terms: [], details: "ready", specHashHex: "a".repeat(64), listingVersion: "1", price: usd(price), rating: null, ratingCount: 0, jobsDone: 0, paid: usd(0), buyers: 0, record: "ready",
    provider: "FakeProviderA1111111111111111111111111111111", offeredBy: null, deliverySecs: 600 } as unknown as ServiceView] }) }) }));

let end = async () => {};
afterEach(async () => { await end(); price = 100; });

/** The connector with chats on one end and a stand-in for the background part on the other. */
async function open(wallet?: { call: ReturnType<typeof vi.fn> }) {
  const dir = mkdtempSync(join(tmpdir(), "bot-looks-")), input = new PassThrough(), output = new PassThrough();
  const paths = botPaths(join(dir, "home"));
  if (wallet) { mkdirSync(paths.home); writeFileSync(paths.config, "{}", { mode: 0o600 }); }
  const call = vi.fn(async (method: string, params: { name?: string; args: object; session: string; call: string }) => {
    if (method === "news") return { notices: [], late: false };
    if (params.name === "market_find") return browse.tools.find(t => t.name === params.name)!.run(
      { wallet } as unknown as BotContext, params.args as never, { session: params.session, call: params.call, signal: new AbortController().signal });
    return { ok: true, text: "" };
  });
  const ended = serveConnector({ paths, version: "1", modules: MODULES, input, output,
    connect: async () => ({ call, close() {}, closed: new Promise(() => {}) }) as unknown as LiveClient });
  end = async () => { input.end(); await ended; rmSync(dir, { recursive: true, force: true }); };
  const waiting = new Map<number, (message: { result: unknown }) => void>();
  createInterface({ input: output }).on("line", line => { const message = JSON.parse(line); waiting.get(message.id)?.(message); });
  let id = 0;
  const ask = (method: string, params: object) => new Promise<any>(resolve => {
    waiting.set(++id, message => resolve(message.result));
    input.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "chat", version: "1" } });
  const tool = (name: string, args: object, conversation: string) => ask("tools/call", { name, arguments: args, _meta: { "gen_ai.conversation.id": conversation.repeat(16) } });
  const order = async (conversation: string, service = LISTING, action = "hire") => {
    await tool("market_buy", { action, service, request: "A haiku." }, conversation);
    return call.mock.calls.filter(([method]) => method === "tool.call").at(-1)![1] as { seen?: unknown };
  };
  return { tool, find: async (conversation: string) => expect((await tool("market_find", {}, conversation)).structuredContent).toMatchObject({ ok: true }), order };
}

it("hands on the last look of the same conversation, and nothing of another one or of another service", async () => {
  const { tool, find, order } = await open();
  expect((await tool("market_find", { query: LISTING }, "a")).structuredContent).toMatchObject({ ok: true, data: { services: [{ id: LISTING }] } });
  await find("a");
  expect((await order("a")).seen).toEqual({ price: usd(100).lamports, specHash: "a".repeat(64), deliverySecs: 600 });
  expect(await order("b")).not.toHaveProperty("seen");
  expect(await order("a", "OtherListing11111111111111111111111111111111")).not.toHaveProperty("seen");
  price = 900;
  expect((await order("a")).seen).toMatchObject({ price: usd(100).lamports });
  await find("a");
  expect((await order("a")).seen).toMatchObject({ price: usd(900).lamports });
});

function walletPage(details: string) {
  return { discovery: "service-discovery-v1", total: 1, networkFee: usd(1), services: [{
    listing: LISTING, name: "Haiku Writer", summary: details === "ready" ? "A\u202e poem." : null, category: "writing",
    inputs: details === "ready" ? ["To\u200bpic"] : [], outputs: [], terms: [], details, specHashHex: "b".repeat(64),
    price: usd(250), record: "loading", provider: "P".repeat(44), deliverySecs: 900,
  }] };
}

it("reads a full id from the hire wallet, waits for its fields and remembers only the final look in this chat", async () => {
  const call = vi.fn().mockResolvedValueOnce(walletPage("loading")).mockResolvedValue(walletPage("ready"));
  const { tool, order, find } = await open({ call });
  const reply = await tool("market_find", { query: LISTING, category: "writing" }, "c");
  expect(reply.structuredContent).toMatchObject({ ok: true, data: { about: OTHERS_WORDS,
    services: [{ id: LISTING, asks_for: ["Topic"], what_you_get: "A poem." }] } });
  expect(JSON.stringify(reply)).not.toContain("b".repeat(64));
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[0]!.slice(0, 2)).toEqual(["market.find", { query: LISTING, limit: 5, category: "writing", offset: 0 }]);
  expect((await order("c")).seen).toEqual({ price: usd(250).lamports, specHash: "b".repeat(64), deliverySecs: 900 });
  expect(await order("d")).not.toHaveProperty("seen");
  await find("c");
  expect((await order("c")).seen).toMatchObject({ price: usd(100).lamports });
  expect(call).toHaveBeenCalledTimes(2);
});

it("stops at the eighth loading read and does not poll a definite failure", async () => {
  const call = vi.fn().mockResolvedValue(walletPage("loading"));
  const find = () => browse.tools.find(t => t.name === "market_find")!.run({ wallet: { call } } as unknown as BotContext,
    { query: LISTING } as never, { call: "1", session: "e", signal: new AbortController().signal });
  vi.useFakeTimers();
  try {
    const reply = find();
    await vi.advanceTimersByTimeAsync(6_999);
    expect(call).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(1);
    expect((await reply).data).toMatchObject({ services: [{ what_you_get: expect.stringContaining("still loading") }] });
    expect(call).toHaveBeenCalledTimes(8);
    call.mockResolvedValue(walletPage("unavailable"));
    expect((await find()).data).toMatchObject({ services: [{ what_you_get: expect.stringContaining("could not be read") }] });
    expect(call).toHaveBeenCalledTimes(9);
  } finally { vi.useRealTimers(); }
});
