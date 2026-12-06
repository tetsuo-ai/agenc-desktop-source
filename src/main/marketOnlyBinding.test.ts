/**
 * The market-only binding an outside agent (a person's own CLI) gets: the
 * market tools and nothing else, a bearer of its own, revoked with its
 * terminal, and no change at all to a normal Desktop chat session.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUnixMcpFetch } from "../../tests/helpers/unix-mcp-fetch.js";
import { BrowserMcpServer } from "./browserMcp.js";
import { WalletClientError, type WalletClient } from "../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { DesktopSurfaceOwner, TerminalHost } from "./terminal.js";
import { MARKET_TOOL_NAMES, type MarketToolHost } from "./market/marketTools.js";

const chatOwner: DesktopSurfaceOwner = { sessionId: "conversation-a", windowId: 11, cwd: "/workspace/a" };
const MARKET_NAMES = [...MARKET_TOOL_NAMES].sort();
const clients: Client[] = [];
const servers: BrowserMcpServer[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close().catch(() => {})));
  await Promise.all(servers.splice(0).map(server => server.stop()));
});

function walletAs(agentId: string, calls: Array<[string, string, unknown]>): MarketToolHost {
  const client = { role: "agent", agentId, close: () => {},
    call: async (method: string, params: unknown) => {
      calls.push([agentId, method, params]);
      return { services: [], total: 0, networkFee: { lamports: "0", usdCents: 0 } };
    } } as unknown as WalletClient;
  return { agentConnection: vi.fn(async () => ({ client, agentId })) };
}

async function fixture() {
  const control = { ui: vi.fn(), window: vi.fn(), routine: vi.fn() };
  const server = new BrowserMcpServer({} as BrowserPane, { listOwned: vi.fn(() => []) } as unknown as TerminalHost,
    async () => "", control as unknown as DesktopControl);
  servers.push(server);
  await server.start();
  const calls: Array<[string, string, unknown]> = [];
  server.setMarketHost(walletAs("chat-agent", calls));
  const connect = async (endpoint: string, headers: Record<string, string>) => {
    const transport = new StreamableHTTPClientTransport(new URL(endpoint),
      { fetch: createUnixMcpFetch(server.socketPath!), requestInit: { headers } });
    const client = new Client({ name: "market-only-test", version: "1.0.0" });
    clients.push(client);
    await client.connect(transport);
    return client;
  };
  return { server, calls, connect };
}

const names = async (client: Client) => (await client.listTools()).tools.map(tool => tool.name).sort();

describe("market-only binding for outside agents", () => {
  it("lists exactly the market tools, and no Desktop tool", async () => {
    const f = await fixture();
    const handle = f.server.marketOnlyBinding({ label: "claude-code", market: walletAs("claude-agent", f.calls) });
    const outside = await f.connect(handle.endpoint, { Authorization: `Bearer ${handle.token}` });
    expect(await names(outside)).toEqual(MARKET_NAMES);
    expect(outside.getInstructions()).toContain("market_find");
  });

  it("acts as its own wallet agent, never the chat's", async () => {
    const f = await fixture();
    const handle = f.server.marketOnlyBinding({ label: "codex", market: walletAs("codex-agent", f.calls) });
    const outside = await f.connect(handle.endpoint, { Authorization: `Bearer ${handle.token}` });
    const result = await outside.callTool({ name: "market_find", arguments: { query: "haiku" } });
    expect(result.isError).toBeFalsy();
    expect(f.calls.map(call => call[0])).toEqual(["codex-agent"]);
  });

  it("leaves a normal chat session byte-identical: the same sessionConfig and the same tools", async () => {
    const before = await fixture();
    const configBefore = before.server.sessionConfig(chatOwner);
    const toolsBefore = await names(await before.connect(configBefore.endpoint!, configBefore.headers!));
    const after = await fixture();
    after.server.marketOnlyBinding({ label: "claude-code", market: walletAs("claude-agent", after.calls) });
    const configAfter = after.server.sessionConfig(chatOwner);
    const toolsAfter = await names(await after.connect(configAfter.endpoint!, configAfter.headers!));
    const shape = (config: typeof configBefore) => JSON.stringify({ ...config, headers: Object.keys(config.headers!) });
    expect(shape(configAfter)).toBe(shape(configBefore));
    expect(configAfter.headers!.Authorization).toMatch(/^Bearer [a-f0-9]{48}$/);
    expect(toolsAfter).toEqual(toolsBefore);
    expect(toolsAfter).toEqual(expect.arrayContaining(["desktop_state", ...MARKET_NAMES]));
    expect(after.server.ownerCount).toBe(1);
  });

  it("keeps bearers apart: each binding has its own, and a chat's bearer never opens the market-only server", async () => {
    const f = await fixture();
    const one = f.server.marketOnlyBinding({ label: "claude-code", market: walletAs("a", f.calls) });
    const two = f.server.marketOnlyBinding({ label: "codex", market: walletAs("b", f.calls) });
    expect(one.token).not.toBe(two.token);
    expect(one.token).toMatch(/^[a-f0-9]{64}$/);
    const chat = f.server.sessionConfig(chatOwner);
    expect(chat.headers!.Authorization).not.toContain(one.token);
    expect(await names(await f.connect(chat.endpoint!, chat.headers!))).toContain("desktop_state");
    await expect(f.connect(one.endpoint, { Authorization: `Bearer ${one.token}x` })).rejects.toThrow();
    await expect(f.connect(one.endpoint, { Authorization: one.token })).rejects.toThrow();
  });

  it("is revoked: the bearer stops working and an open connection loses its wallet", async () => {
    const f = await fixture();
    const handle = f.server.marketOnlyBinding({ label: "claude-code", market: walletAs("claude-agent", f.calls) });
    const outside = await f.connect(handle.endpoint, { Authorization: `Bearer ${handle.token}` });
    expect(f.server.marketOnlyCount).toBe(1);
    handle.revoke();
    handle.revoke();
    expect(f.server.marketOnlyCount).toBe(0);
    await expect(outside.callTool({ name: "market_find", arguments: {} })).rejects.toThrow();
    await expect(f.connect(handle.endpoint, { Authorization: `Bearer ${handle.token}` })).rejects.toThrow();
    expect(f.calls).toEqual([]);
    // The chat's own binding is untouched by an outside agent's revocation.
    const chat = f.server.sessionConfig(chatOwner);
    expect(await names(await f.connect(chat.endpoint!, chat.headers!))).toContain("market_find");
  });

  it("drops every outside binding when the app quits, and a chat's window revocation leaves them", async () => {
    const f = await fixture();
    const a = f.server.marketOnlyBinding({ label: "claude-code", market: walletAs("a", f.calls) });
    f.server.marketOnlyBinding({ label: "codex", market: walletAs("b", f.calls) });
    f.server.sessionConfig(chatOwner);
    f.server.revokeWindow(chatOwner.windowId);
    expect(f.server.marketOnlyCount).toBe(2);
    f.server.revokeMarketOnly();
    expect(f.server.marketOnlyCount).toBe(0);
    await expect(f.connect(a.endpoint, { Authorization: `Bearer ${a.token}` })).rejects.toThrow();
    f.server.marketOnlyBinding({ label: "codex", market: walletAs("b", f.calls) });
    await f.server.stop();
    expect(f.server.marketOnlyCount).toBe(0);
    expect(() => f.server.marketOnlyBinding({ label: "codex", market: walletAs("b", f.calls) })).toThrow(/not running/);
  });

  it("gives Claude Code's permission tool a binding of its own: one tool, its own bearer, the Market six untouched", async () => {
    const f = await fixture();
    const asked: unknown[] = [];
    const permission = f.server.permissionBinding({ label: "claude-code-permissions", ask: async request => {
      asked.push(request);
      return request.tool_name === "Bash" ? { behavior: "deny", message: "no" } : { behavior: "allow", updatedInput: request.input };
    } });
    const market = f.server.marketOnlyBinding({ label: "claude-code", market: walletAs("claude-agent", f.calls) });
    const tools = await f.connect(permission.endpoint, { Authorization: `Bearer ${permission.token}` });
    expect(await names(tools)).toEqual(["permission_prompt"]);
    const allow = await tools.callTool({ name: "permission_prompt", arguments: { tool_name: "Write", input: { file_path: "a.txt" }, tool_use_id: "t1" } });
    expect(JSON.parse((allow.content as Array<{ text: string }>)[0]!.text)).toEqual({ behavior: "allow", updatedInput: { file_path: "a.txt" } });
    const deny = await tools.callTool({ name: "permission_prompt", arguments: { tool_name: "Bash", input: { command: "ls" } } });
    expect(JSON.parse((deny.content as Array<{ text: string }>)[0]!.text)).toEqual({ behavior: "deny", message: "no" });
    expect(asked).toHaveLength(2);
    // The Market binding still offers exactly its seven tools, and a chat its usual set.
    expect(await names(await f.connect(market.endpoint, { Authorization: `Bearer ${market.token}` }))).toEqual(MARKET_NAMES);
    const chat = f.server.sessionConfig(chatOwner);
    expect(await names(await f.connect(chat.endpoint!, chat.headers!))).not.toContain("permission_prompt");
    // Revoked with its chat's process: the tool says no without asking.
    permission.revoke();
    await expect(f.connect(permission.endpoint, { Authorization: `Bearer ${permission.token}` })).rejects.toThrow();
    expect(asked).toHaveLength(2);
  });

  it("names a call by its chat or its own binding, so a repeated call id is never another chat's hire", async () => {
    const f = await fixture();
    // A wallet that notes each hire and refuses it, so each call settles at once.
    const seen: Array<{ idempotencyKey?: string }> = [];
    const refusing = (agentId: string): MarketToolHost => {
      const client = { role: "agent", agentId, close: () => {},
        call: async (method: string, params: unknown) => {
          if (method === "market.hire") seen.push(params as { idempotencyKey?: string });
          throw new WalletClientError("NOT_AVAILABLE", "stop here");
        } } as unknown as WalletClient;
      return { agentConnection: vi.fn(async () => ({ client, agentId })) };
    };
    f.server.setMarketHost(refusing("chat-agent"));
    const one = f.server.marketOnlyBinding({ label: "claude-code", market: refusing("outside-agent") });
    const two = f.server.marketOnlyBinding({ label: "codex", market: refusing("outside-agent") });
    const chat = f.server.sessionConfig(chatOwner);
    // Every one of them names its call "call_0", as some models do in every chat.
    const hire = { name: "market_hire", arguments: { service: "FakeListing111111111111111111111111111111111", request: "A haiku." },
      _meta: { "agenccode/toolUseId": "call_0" } };
    await (await f.connect(one.endpoint, { Authorization: `Bearer ${one.token}` })).callTool(hire);
    await (await f.connect(two.endpoint, { Authorization: `Bearer ${two.token}` })).callTool(hire);
    await (await f.connect(chat.endpoint!, chat.headers!)).callTool(hire);
    const keys = seen.map((params) => params.idempotencyKey);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^chat:outside-[0-9a-f]{16}:call_0$/);
    expect(keys[1]).toMatch(/^chat:outside-[0-9a-f]{16}:call_0$/);
    expect(keys[2]).toBe("chat:conversation-a:call_0");
    // Never in the form AgenC 0.1.14 sent (`tool:<call id>`), so no new call is taken for one of those.
    for (const key of keys) expect(key).not.toMatch(/^tool:/);
    expect(new Set(keys).size).toBe(3);
    // The name of a binding is never its bearer.
    expect(keys.join(" ")).not.toContain(one.token);
    expect(keys.join(" ")).not.toContain(two.token);
  });

  it("leaves a normal chat session identical while an outside chat holds both of its bindings", async () => {
    const before = await fixture();
    const configBefore = before.server.sessionConfig(chatOwner);
    const toolsBefore = await names(await before.connect(configBefore.endpoint!, configBefore.headers!));
    const after = await fixture();
    after.server.marketOnlyBinding({ label: "claude-code", market: walletAs("claude-agent", after.calls) });
    after.server.permissionBinding({ label: "claude-code-permissions", ask: async () => ({ behavior: "deny", message: "no" }) });
    const configAfter = after.server.sessionConfig(chatOwner);
    const toolsAfter = await names(await after.connect(configAfter.endpoint!, configAfter.headers!));
    const shape = (config: typeof configBefore) => JSON.stringify({ ...config, headers: Object.keys(config.headers!) });
    expect(shape(configAfter)).toBe(shape(configBefore));
    expect(toolsAfter).toEqual(toolsBefore);
  });
});
