/**
 * End to end at node level: Desktop's tool server with a stub wallet, the
 * stdio bridge an outside CLI would start, and an MCP client over stdio.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import { BrowserMcpServer } from "../browserMcp.js";
import { MARKET_TOOL_NAMES } from "../market/marketTools.js";
import type { MarketNetwork } from "../../shared/market.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../browserPane.js";
import type { DesktopControl } from "../desktopControl.js";
import type { TerminalHost } from "../terminal.js";

const BRIDGE = join(import.meta.dirname, "market-bridge.mjs");
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB_SERVICE = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Haiku Writer", summary: "A stub service.",
  description: "A stub service.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One haiku"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};

const clients: Client[] = [];
const servers: BrowserMcpServer[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close().catch(() => {})));
  await Promise.all(servers.splice(0).map(server => server.stop()));
});

async function setup(network: () => MarketNetwork = () => "mainnet") {
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  const displaySolUsd = vi.fn(async (): Promise<number | null> => 125);
  server.setMarketHost({ callScope: network, displaySolUsd, agentConnection: async () => { throw new Error("unused"); } });
  servers.push(server);
  await server.start();
  const calls: Array<[string, unknown]> = [];
  const wallet = { role: "agent", agentId: "agent_claude", close: () => {},
    call: async (method: string, params: unknown) => {
      calls.push([method, params]);
      return { services: [STUB_SERVICE], total: 1, networkFee: usd(1) };
    } } as unknown as WalletClient;
  const agentConnection = vi.fn(async () => ({ client: wallet, agentId: "agent_claude" }));
  const handle = server.marketOnlyBinding({ label: "claude-code", market: { agentConnection } });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BRIDGE],
    env: { PATH: process.env.PATH ?? "", AGENC_MARKET_BRIDGE_SOCKET: handle.socketPath, AGENC_MARKET_BRIDGE_TOKEN: handle.token },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const client = new Client({ name: "outside-cli", version: "1.0.0" });
  clients.push(client);
  await client.connect(transport);
  return { server, handle, client, calls, agentConnection, displaySolUsd, transport, stderr: () => stderr };
}

describe("stdio bridge to the market-only binding", () => {
  it("lists all Market tools and runs market_find on the stub wallet", async () => {
    const s = await setup();
    const { tools } = await s.client.listTools();
    expect(tools.map(tool => tool.name).sort()).toEqual([...MARKET_TOOL_NAMES].sort());
    expect(s.client.getInstructions()).toContain("market_hire");
    const result = await s.client.callTool({ name: "market_find", arguments: { query: "haiku", limit: 3 } });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as { text: string }[])[0]!.text);
    expect(JSON.stringify(body)).toContain("Stub Haiku Writer");
    expect(s.calls[0]?.[0]).toBe("market.find");
  });

  it("routes public task reads through Desktop with its current network and without a wallet call", async () => {
    let network: MarketNetwork = "mainnet";
    const s = await setup(() => network);
    const instructions = s.client.getInstructions();
    expect(instructions).toContain("market_find for services to hire");
    expect(instructions).toContain("market_open_tasks for public open tasks");
    expect(instructions).toContain("automatically attempts to claim eligible tasks");
    const read = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ page: 1, pageSize: 100, total: 1, items: [{
      pda: "A".repeat(32), title: "Translate a poem", status: "open", verified: true, rewardLamports: "1000000000",
      deadlineUnix: 2_000_000_000, requiredCapabilities: "1", minReputation: 0, actionability: { claimablePublicly: true },
    }] }));
    const list = () => s.client.callTool({ name: "market_open_tasks", arguments: {} });
    const mainnet = await list();
    expect(mainnet.isError).toBeFalsy();
    expect(JSON.parse((mainnet.content as { text: string }[])[0].text)).toMatchObject({
      tasks: [{ title: "Translate a poem", reward_sol: "1", reward_usd: "$125.00" }],
    });
    s.displaySolUsd.mockResolvedValueOnce(null);
    const priceFailure = await list();
    expect(JSON.parse((priceFailure.content as { text: string }[])[0].text)).toMatchObject({
      ok: true, message: expect.stringContaining("dollar estimate is unavailable"), tasks: [{ reward_usd: null, reward_sol: "1" }],
    });
    network = "sandbox";
    const practice = await list();
    expect(practice.isError).toBe(false);
    expect(JSON.parse((practice.content as { text: string }[])[0].text)).toMatchObject({ ok: true, practice: true, tasks: [], work_args: { action: "list" } });
    expect((practice.content as { text: string }[])[0].text).not.toContain("mainnet only");
    expect(read).toHaveBeenCalledTimes(2);
    expect(s.displaySolUsd).toHaveBeenCalledTimes(2);
    expect(s.agentConnection).not.toHaveBeenCalled();
  });

  it("keeps the bearer out of argv and out of everything it prints", async () => {
    const s = await setup();
    await s.client.listTools();
    const pid = s.transport.pid!;
    const { readFileSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    // Linux has /proc; macOS answers the same question through ps.
    const argv = process.platform === "linux"
      ? readFileSync(`/proc/${pid}/cmdline`, "utf8")
      : execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" });
    expect(argv).not.toContain(s.handle.token);
    expect(argv).toContain("market-bridge.mjs");
    expect(s.stderr()).not.toContain(s.handle.token);
  });

  it("answers with a plain refusal once Desktop revokes the binding", async () => {
    const s = await setup();
    await s.client.listTools();
    s.handle.revoke();
    await expect(s.client.callTool({ name: "market_find", arguments: {} })).rejects.toThrow(/closed this agent's connection|refused/);
    expect(s.calls).toEqual([]);
  });

  it("refuses to start without a well-formed bearer in its environment", async () => {
    const { spawnSync } = await import("node:child_process");
    const run = spawnSync(process.execPath, [BRIDGE], { env: { AGENC_MARKET_BRIDGE_SOCKET: "/tmp/x.sock", AGENC_MARKET_BRIDGE_TOKEN: "short" }, encoding: "utf8", input: "" });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("AGENC_MARKET_BRIDGE_TOKEN is missing or malformed");
  });
});
