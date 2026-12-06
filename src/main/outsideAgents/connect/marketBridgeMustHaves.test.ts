/**
 * The owner's must-haves, through the real outside-agent path: any connected harness
 * finds services, offers one with ONE approval card, and reads and asks for work.
 * Real wallet service (practice money), real MarketHost and its MarketOffers, Desktop's
 * tool server, "Connect your agent" store, and market-bridge.mjs started the way a
 * harness's own app starts it (stdio MCP client). Skipped without a built agenc-protocol
 * checkout (AGENC_PROTOCOL_DIR, or the sibling folder).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BrowserMcpServer } from "../../browserMcp.js";
import type { BrowserPane } from "../../browserPane.js";
import type { DesktopControl } from "../../desktopControl.js";
import type { TerminalHost } from "../../terminal.js";
import { findOnPath } from "../../../shared/commandLaunch.js";
import { MarketHost } from "../../market/marketHost.js";
import { earnReadiness } from "../../market/earnReadiness.js";
import type { EarnExecutorConfig } from "../../market/marketHost.js";
import { CONNECT_AGENTS, type ConnectAgentDetection, type ConnectAgentId } from "./agentRegistry.js";
import { MarketConnections, RECONNECT_MESSAGE } from "./marketConnections.js";

const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const checkout = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(import.meta.dirname, "..", "..", "..", "..", "..", "agenc-protocol"),
  "packages", "agenc-wallet", "dist", "cli.js");
const node = findOnPath("node", process.env);
const live = existsSync(checkout) && node !== null;
const NODE_BRIDGE = { command: "/opt/AgenC/agenc", args: ["/opt/AgenC/resources/outside-agents/market-bridge.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } };

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

function standInExecutor(answer: string): EarnExecutorConfig {
  const readiness = earnReadiness({ node: node!, roomsDir: mkdtempSync(join(tmpdir(), "agenc-mh-jobs-")), room: null, agencCommand: node! });
  return { argv: [node!, "-e", `process.stdout.write(${JSON.stringify(answer)})`, "{prompt}"], mode: "sandboxed", envAllowlist: [], timeoutMs: 30_000,
    ...(readiness === null ? {} : { readiness }) };
}

async function desktop() {
  const userData = mkdtempSync(join(tmpdir(), "agenc-mh-"));
  cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
  const host = new MarketHost({
    userDataPath: userData,
    resolveService: () => ({ file: checkout, kind: "checkout" }),
    resolveNode: () => node!,
    serviceEnv: () => ({ PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }),
    unlockSecret: () => randomBytes(32),
    earnExecutor: () => standInExecutor("Proofread copy."),
    onState: () => {}, onEvent: () => {}, log: () => {},
  });
  cleanup.push(() => host.stop());
  await host.setNetwork("sandbox");
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  server.setMarketHost(host);
  const detect = async (id: ConnectAgentId): Promise<ConnectAgentDetection> =>
    ({ id, installed: true, path: `/usr/bin/${CONNECT_AGENTS[id].binaries[0]}`, version: "9.9.9" });
  const connections = new MarketConnections({
    userDataPath: userData, detect, bridge: () => NODE_BRIDGE, baseEnv: () => ({ PATH: "/bin" }),
    marketOnlyBinding: opts => server.marketOnlyBinding(opts),
    agentConnection: (id, place) => () => host.outsideAgentConnection({ scope: CONNECT_AGENTS[id].scope, name: CONNECT_AGENTS[id].label }, place),
    run: async () => ({ ok: true, output: "" }),
  });
  server.setMarketConnect(connections);
  server.onSocket(path => { if (path === null) connections.unpublishSocket(); else connections.publishSocket(path); });
  await server.start();
  cleanup.push(() => server.stop());
  return { host, server, connections, userData };
}

async function bridgeClient(agent: string, userData: string) {
  const installation = JSON.parse(readFileSync(join(userData, "market-connect", "agents.json"), "utf8")).agents[agent]?.installation ?? "missing";
  const transport = new StdioClientTransport({
    command: process.execPath, args: [BRIDGE, "--agent", agent, "--desktop-data", userData,
      "--credential", join(userData, "market-installations", installation + ".json")],
    env: { PATH: process.env.PATH ?? "" }, stderr: "pipe",
  });
  const client = new Client({ name: "agents-own-app", version: "1.0.0" });
  await client.connect(transport);
  cleanup.push(() => client.close().catch(() => {}));
  return client;
}

const textOf = (result: unknown): string => ((result as { content: { text: string }[] }).content[0]!.text);
const json = (result: unknown) => JSON.parse(textOf(result)) as Record<string, unknown> & { services?: Array<Record<string, unknown>> };
const SERVICE = { name: "Proofread", description: "Send a paragraph for a corrected copy.", price_usd: 1 };

describe.skipIf(!live)("must-haves through the real bridge, wallet on (practice money)", () => {
  it.each(["codex", "claude-code", "opencode"] as const)("%s: finds services, offers one with ONE card, and can read work", async agent => {
    const { host, connections, userData } = await desktop();
    expect(await connections.connect(agent)).toMatchObject({ ok: true });
    const client = await bridgeClient(agent, userData);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    for (const name of ["market_offer", "market_find", "market_open_tasks", "market_work"]) expect(names).toContain(name);

    // (b) every practice service, to the end.
    const found = json(await client.callTool({ name: "market_find", arguments: {} }));
    expect(found.ok).toBe(true);
    expect(found.services!.length).toBe(found.total);
    expect(found.next_cursor).toBeNull();
    // Paging with a limit reaches the same end.
    const paged: unknown[] = [];
    let page = json(await client.callTool({ name: "market_find", arguments: { limit: 1 } }));
    for (let guard = 0; guard < 50; guard += 1) {
      paged.push(...page.services!.map(row => row.id));
      if (page.next_cursor === null) break;
      page = json(await client.callTool({ name: "market_find", arguments: { limit: 1, cursor: page.next_cursor, offset: page.next_offset } }));
    }
    expect(paged).toEqual(found.services!.map(row => row.id));

    // Practice money has its own tasks through market_work list: said plainly, never a fake list, never "switch to mainnet".
    const tasks = await client.callTool({ name: "market_open_tasks", arguments: {} });
    expect(tasks.isError).toBe(false);
    expect(textOf(tasks)).toContain("market_work with action list");
    expect(textOf(tasks)).not.toContain("mainnet only");

    // (a) first-time seller, no Earns, nothing registered: one call, one card.
    const asked = await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE } });
    const waiting = json(asked);
    expect(waiting).toMatchObject({ ok: true, outcome: "waiting" });
    // The card's own total, in the person's words (rt12-a, rt13-a bug 4).
    // Cents only in an answer to an agent: it repeated "(0.05780428 SOL)" to the person (rt5 item 5).
    // The card's open lines follow the total: "Its card says: Moves $5.78 from your main balance. Its lines: ...".
    expect(String(waiting.message)).toMatch(/Its card says: Moves \$[\d,]+\.\d\d from your main balance\. Its lines: /);
    expect(String(waiting.message)).not.toContain("Nothing has been sent");
    expect(String(waiting.message)).not.toMatch(/SOL/);
    const asks = host.offers.asks();
    expect(asks).toHaveLength(1);
    const [card] = asks;
    expect(card).toMatchObject({ kind: "new", name: SERVICE.name, enableEarns: true });
    expect(card!.funding).toMatchObject({ needsApproval: true });
    expect(card!.funding!.fromMainCents).toBeGreaterThan(0);
    // One yes.
    expect(await host.offers.decide(card!.id, true, host.offers.asks()[0]!.quote!.quoteId)).toEqual({ ok: true });
    expect(host.offers.asks()).toHaveLength(0);
    const listed = json(await client.callTool({ name: "market_offer", arguments: { action: "list" } }));
    expect(listed).toMatchObject({ ok: true, takes_jobs: true });
    expect(listed.services).toHaveLength(1);
    expect(listed.services![0]).toMatchObject({ name: SERVICE.name });
    expect(["on_offer", "getting_ready", "being_checked"]).toContain(listed.services![0]!.status);

    // (c) with Earns on the agent can read work; no fake success.
    const work = await client.callTool({ name: "market_work", arguments: { action: "list" } });
    const workText = json(work);
    if (work.isError) expect(typeof workText.message).toBe("string");
    else expect(Array.isArray(workText.jobs)).toBe(true);
  }, 180_000);

  it("a connected agent that sends no operation_id can ask again after the person said no", async () => {
    const { host, connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    const create = () => client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE } });
    expect(json(await create())).toMatchObject({ outcome: "waiting" });
    const [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, false, card!.quote!.quoteId)).toEqual({ ok: true });
    expect(host.offers.asks()).toHaveLength(0);
    // The person changes their mind and tells the agent "ask me again": the same words, a later call.
    const again = json(await create());
    expect(again, JSON.stringify(again)).toMatchObject({ outcome: "waiting" });
    expect(host.offers.asks()).toHaveLength(1);
    // Asked once more while that card waits: the same operation, still one card.
    const waiting = json(await create());
    expect(waiting).toMatchObject({ outcome: "waiting", operation_id: again.operation_id });
    expect(host.offers.asks()).toHaveLength(1);
    // One yes lists it once. Asked again after that, the kept answer comes back and no card.
    const [second] = host.offers.asks();
    expect(await host.offers.decide(second!.id, true, second!.quote!.quoteId)).toEqual({ ok: true });
    const done = json(await create());
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, outcome: "done", operation_id: again.operation_id, note: expect.stringContaining("operation_id") });
    expect(host.offers.asks()).toHaveLength(0);
    expect(json(await client.callTool({ name: "market_offer", arguments: { action: "list" } })).services).toHaveLength(1);
  }, 120_000);

  it("a connected agent that sends no operation_id can make a second, different service change", async () => {
    const { host, connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    expect(json(await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE } }))).toMatchObject({ outcome: "waiting" });
    const [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, true, host.offers.asks()[0]!.quote!.quoteId)).toEqual({ ok: true });
    const second = await client.callTool({ name: "market_offer", arguments: { action: "create", name: "Summaries", description: "Send a text for a short summary.", price_usd: 2 } });
    expect(second.isError, textOf(second)).toBeFalsy();
    expect(json(second)).toMatchObject({ outcome: "waiting" });
    // The first service can be paused too: a third change, its own card.
    const listed = json(await client.callTool({ name: "market_offer", arguments: { action: "list" } }));
    const service = listed.services!.find(row => row.name === SERVICE.name)!.id;
    const pause = client.callTool({ name: "market_offer", arguments: { action: "pause", service } });
    await vi.waitFor(() => expect(host.offers.asks()).toHaveLength(2), { timeout: 20_000 });
    const pauseCard = host.offers.asks().find(ask => ask.kind === "pause")!;
    expect(await host.offers.decide(pauseCard.id, true, pauseCard.quote?.quoteId)).toEqual({ ok: true });
    const paused = await pause;
    expect(paused.isError, textOf(paused)).toBeFalsy();
    expect(["done", "pending"]).toContain(json(paused).outcome);
  }, 120_000);
  it("with a fresh operation_id per change the same agent can decline-and-retry and add a second service", async () => {
    const { host, connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    const id = () => { const hex = randomBytes(16).toString("hex"); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`; };
    expect(json(await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE, operation_id: id() } }))).toMatchObject({ outcome: "waiting" });
    let [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, false, card!.quote!.quoteId)).toEqual({ ok: true });
    // The declined service stays as a private draft: creating it again asks the person again, and so does resume by its id.
    const repeat = json(await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE, operation_id: id() } }));
    expect(repeat, JSON.stringify(repeat)).toMatchObject({ outcome: "waiting" });
    [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, false, card!.quote!.quoteId)).toEqual({ ok: true });
    const drafts = json(await client.callTool({ name: "market_offer", arguments: { action: "list" } })).services!;
    expect(drafts).toMatchObject([{ name: SERVICE.name, status: "draft" }]);
    const resumed = json(await client.callTool({ name: "market_offer", arguments: { action: "resume", service: drafts[0]!.id, operation_id: id() } }));
    expect(resumed, JSON.stringify(resumed)).toMatchObject({ outcome: "waiting" });
    expect(host.offers.asks()).toHaveLength(1);
    [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, true, host.offers.asks()[0]!.quote!.quoteId)).toEqual({ ok: true });
    const second = await client.callTool({ name: "market_offer", arguments: { action: "create", name: "Summaries", description: "Send a text for a short summary.", price_usd: 2, operation_id: id() } });
    expect(json(second)).toMatchObject({ outcome: "waiting" });
    // The second service's card needs no Earns setup any more: still one card.
    expect(host.offers.asks()).toHaveLength(1);
    expect(host.offers.asks()[0]!.enableEarns).toBeUndefined();
  }, 120_000);

  it.each([["uppercase v4", "3F2504E0-4F89-41D3-9A0C-0305E82C3301"], ["version 7", "01932c07-209c-7401-9658-4e8a9d8f2d0e"]])(
    "an operation_id the advertised schema accepts (%s) is taken", async (_label, operation_id) => {
      const { connections, userData } = await desktop();
      await connections.connect("codex");
      const client = await bridgeClient("codex", userData);
      const answer = await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE, operation_id } });
      expect(answer.isError, textOf(answer)).toBeFalsy();
      expect(json(answer)).toMatchObject({ outcome: "waiting", operation_id: operation_id.toLowerCase() });
    }, 120_000);

  it("refuses an operation_id that already names another change as a tool answer about service changes", async () => {
    const { host, connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    const operation_id = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE, operation_id } });
    const reused = await client.callTool({ name: "market_offer", arguments: { action: "create", name: "Summaries", description: "Send a text for a short summary.", price_usd: 2, operation_id } });
    expect(json(reused)).toMatchObject({ ok: false, outcome: "refused", message: expect.stringContaining("operation_id") });
    expect(host.offers.asks()).toHaveLength(1);
  }, 120_000);
});

describe.skipIf(!live)("market_work from a connected agent (practice money)", () => {
  it("first-time worker: list refuses clearly; after one service card the agent lists, looks up and asks to claim a task by the listed id", async () => {
    const { host, connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    const call = async (args: Record<string, unknown>) => {
      const reply = await client.callTool({ name: "market_work", arguments: args });
      let body: ReturnType<typeof json>;
      try { body = json(reply); } catch { body = { thrown: textOf(reply) }; }
      return { isError: reply.isError === true, body };
    };
    const fresh = await call({ action: "list" });
    expect(fresh.isError).toBe(true);
    // The refusal names the way on, and the tool's description names the action.
    expect(String(fresh.body.message)).toContain("action setup");
    const described = (await client.listTools()).tools.find(tool => tool.name === "market_work")!.description;
    expect(described).toContain("action setup");
    // Why no setup card can be made here is an answer in words, never a bare thrown line.
    const setup = await call({ action: "setup" });
    expect(setup.body.thrown).toBeUndefined();
    if (setup.body.ok !== true) expect(setup.body).toMatchObject({ ok: false, message: expect.any(String) });
    // Earns on through the one service card.
    await client.callTool({ name: "market_offer", arguments: { action: "create", ...SERVICE } });
    const [card] = host.offers.asks();
    expect(await host.offers.decide(card!.id, true, host.offers.asks()[0]!.quote!.quoteId)).toEqual({ ok: true });
    let listed = await call({ action: "list" });
    for (let attempt = 0; attempt < 40 && !(listed.body.jobs as unknown[] | undefined)?.length; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
      listed = await call({ action: "list" });
    }
    const jobs = (listed.body.jobs ?? []) as Array<{ task: string }>;
    if (jobs.length === 0) return; // the practice town has no open public job right now
    const task = jobs[0]!.task;
    const looked = await call({ action: "list", task });
    expect(looked.body).toMatchObject({ ok: true, eligibility: { code: "available" } });
    const claim = await call({ action: "claim", task });
    expect(claim.body).toMatchObject({ ok: true, message: "Waiting for the person's approval in Market." });
    expect(claim.body.allowance_charge).toBeTruthy();
    // Nothing is claimed until the person approves: the wallet holds one pending request.
    expect(await host.call("work.pending", {})).toMatchObject({ ok: true });
    // A task id that is not a task is refused in words.
    const bogus = await call({ action: "claim", task: "11111111111111111111111111111111" });
    expect(bogus.isError).toBe(true);
  }, 180_000);
});

describe.skipIf(!live)("an unlimited market_find answer", () => {
  it("lists every practice service", async () => {
    const { connections, userData } = await desktop();
    await connections.connect("codex");
    const client = await bridgeClient("codex", userData);
    const raw = textOf(await client.callTool({ name: "market_find", arguments: {} }));
    const count = (JSON.parse(raw) as { services: unknown[] }).services.length;
    expect(count).toBeGreaterThan(0);
  }, 120_000);
});

describe("the bridge with Desktop closed", () => {
  it.each([
    ["market_offer", { action: "create", ...SERVICE }], ["market_offer", { action: "list" }], ["market_find", {}],
    ["market_open_tasks", {}], ["market_work", { action: "list" }], ["market_work", { action: "claim", task: "1".repeat(32) }],
  ] as const)("%s %j says to open Desktop and reports an error, never a fake success", async (name, args) => {
    const closed = mkdtempSync(join(tmpdir(), "agenc-mh-closed-"));
    cleanup.push(() => rmSync(closed, { recursive: true, force: true }));
    const transport = new StdioClientTransport({ command: process.execPath, args: [BRIDGE, "--agent", "codex", "--desktop-data", closed, "--credential", join(closed, "none.json")],
      env: { PATH: process.env.PATH ?? "" }, stderr: "pipe" });
    const client = new Client({ name: "agents-own-app", version: "1.0.0" });
    await client.connect(transport);
    cleanup.push(() => client.close().catch(() => {}));
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names).toEqual(expect.arrayContaining(["market_offer", "market_find", "market_open_tasks", "market_work"]));
    const answer = await client.callTool({ name, arguments: args });
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toBe("Open AgenC Desktop to use Market.");
  });
});

describe("a 0.1.15 connection after the update, through the real bridge", () => {
  it("the agent hears Connect again, not a bare connect first", async () => {
    const userData = mkdtempSync(join(tmpdir(), "agenc-mh-015-"));
    cleanup.push(() => rmSync(userData, { recursive: true, force: true }));
    mkdirSync(join(userData, "market-connect"), { recursive: true, mode: 0o700 });
    writeFileSync(join(userData, "market-connect", "agents.json"), JSON.stringify({ version: 1,
      agents: { codex: { connectedAt: 1_700_000_000_000, lastUsedAt: 1_700_000_100_000 } } }), { mode: 0o600 });
    const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
      { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
    const connections = new MarketConnections({
      userDataPath: userData, detect: async id => ({ id, installed: true, path: "/usr/bin/x", version: "9.9.9" }), bridge: () => NODE_BRIDGE, baseEnv: () => ({ PATH: "/bin" }),
      marketOnlyBinding: opts => server.marketOnlyBinding(opts),
      agentConnection: () => async () => { throw new Error("unused"); },
      run: async () => ({ ok: true, output: "" }),
    });
    server.setMarketConnect(connections);
    server.onSocket(path => { if (path === null) connections.unpublishSocket(); else connections.publishSocket(path); });
    await server.start();
    cleanup.push(() => server.stop());
    // Exactly what 0.1.15 wrote into the CLI's settings: no --credential.
    const transport = new StdioClientTransport({ command: process.execPath, args: [BRIDGE, "--agent", "codex", "--desktop-data", userData],
      env: { PATH: process.env.PATH ?? "" }, stderr: "pipe" });
    const client = new Client({ name: "agents-own-app", version: "1.0.0" });
    await client.connect(transport);
    cleanup.push(() => client.close().catch(() => {}));
    const answer = await client.callTool({ name: "market_offer", arguments: { action: "list" } });
    expect(answer.isError).toBe(true);
    expect(textOf(answer)).toBe(RECONNECT_MESSAGE);
  });
});
