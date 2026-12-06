import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mkdtemp, mkdir, copyFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { load as loadYaml } from "js-yaml";
import { expect, it } from "vitest";
import { MarketConnections } from "../src/main/outsideAgents/connect/marketConnections.js";
import { BrowserMcpServer } from "../src/main/browserMcp.js";
import { findPublicServices } from "../src/main/market/marketFind.js";
import { registerMarketTools } from "../src/main/market/marketTools.js";
import type { WalletClient } from "../src/vendor/agenc-wallet/socket-client.js";
import type { DiscoveryPage, DiscoveryQuery } from "../src/vendor/agenc-wallet/discovery.js";
import { changingCatalog, checkCatalogPages } from "./fixtures/discovery-paging.js";

function readOnlyHost() {
  const money = { usdCents: 20, lamports: "2000000" };
  const catalog = changingCatalog({ listing: "first", name: "Poem", details: "ready", summary: "One poem", tags: [],
    inputs: [], outputs: [], terms: [], price: money, deliverySecs: 600 });
  const client = { role: "agent", agentId: "reader", close() {}, async call(method: string, query: DiscoveryQuery) {
    expect(method).toBe("market.find");
    return catalog.read(query);
  } } as unknown as WalletClient;
  return { callScope: () => "mainnet" as const, agentConnection: async () => ({ client, agentId: "reader" }),
    publicSearch: async (query: DiscoveryQuery) => catalog.read(query) as DiscoveryPage };
}

it("returns the full public snapshot when the chat omits its limit", async () => {
  const result = await findPublicServices({ search: readOnlyHost().publicSearch }, {
    query: "poem", max_price_usd: 0.2, tag: "verse", category: "writing", state: "active", sort: "price_low",
  }, new AbortController().signal);
  expect(result).toMatchObject({ total: 301, next_offset: null, next_cursor: null, pending: true, records_unavailable: true });
  expect(result.services).toHaveLength(301);
});

it("pages a changing 301-service catalog through native chat", async () => {
  const server = new McpServer({ name: "native", version: "1.0" });
  const client = new Client({ name: "chat", version: "1.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  registerMarketTools(server, readOnlyHost(), null);
  try {
    await Promise.all([server.connect(a), client.connect(b)]);
    await checkCatalogPages(client);
  } finally { await client.close(); await server.close(); }
});

it("pages all 301 services through the installed stdio bridge", async () => {
  const profile = await mkdtemp(join(tmpdir(), "public-market-"));
  const server = new BrowserMcpServer({} as never, {} as never, async () => "", {} as never);
  const client = new Client({ name: "outside-app", version: "1.0" });
  const host = readOnlyHost();
  server.setMarketHost(host);
  try {
    const installed = join(profile, "resources", "outside-agents");
    await mkdir(installed, { recursive: true });
    const script = join(installed, "market-bridge.mjs");
    const repo = resolve(import.meta.dirname, "..");
    const manifest = loadYaml(await readFile(join(repo, "electron-builder.yml"), "utf8")) as {
      extraResources: { from: string; to: string; filter?: string[] }[];
    };
    const bridgeAssets = manifest.extraResources.find(asset => asset.to === "outside-agents");
    if (!bridgeAssets?.filter?.includes("market-bridge.mjs")) throw new Error("Missing packaged Market bridge.");
    for (const name of bridgeAssets.filter) {
      await copyFile(join(repo, bridgeAssets.from, name), join(installed, name));
    }
    let launch: string[] = [];
    const connections = new MarketConnections({
      userDataPath: profile,
      detect: async id => ({ id, installed: true, path: "/test/codex", version: "1" }),
      bridge: () => ({ command: process.execPath, args: [script], env: {} }),
      baseEnv: () => ({}),
      marketOnlyBinding: options => server.marketOnlyBinding(options),
      agentConnection: () => host.agentConnection,
      run: async command => {
        const index = command.args.indexOf(script);
        if (index < 0) throw new Error("The registration command omitted the staged bridge.");
        launch = command.args.slice(index);
        return { ok: true, output: "" };
      },
    });
    server.setMarketConnect(connections);
    server.onSocket(path => path ? connections.publishSocket(path) : connections.unpublishSocket());
    await server.start();
    expect((await connections.connect("codex")).ok).toBe(true);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: launch,
      env: { PATH: process.env.PATH ?? "" }, stderr: "pipe" }));
    await checkCatalogPages(client);
  } finally {
    await client.close(); await server.stop(); await rm(profile, { recursive: true, force: true });
  }
});
