import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "node:http";
import { expect, it, vi } from "vitest";
import { BrowserMcpServer } from "./browserMcp.js";
import { createDesktopToolServer } from "./desktopTools.js";
import { chatWallet } from "./chatWallet.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { TerminalHost } from "./terminal.js";
import type { MessageToolHost } from "./messages/agentTools.js";

it("keeps the Messages HTTP listener separate and refuses an inactive, replaced or revoked bearer", async () => {
  const host = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "", {} as DesktopControl);
  host.setMarketHost({agentConnection:vi.fn()});
  host.setMessageHost(vi.fn<MessageToolHost>());
  const owner = {sessionId:"session",windowId:5,cwd:"/work"};
  let active = true;
  let http!: Server;
  const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function(this:Server, ...args:unknown[]) {
    http = this;
    vi.spyOn(http, "address").mockReturnValue({address:"127.0.0.1",family:"IPv4",port:41234});
    queueMicrotask(args.at(-1) as () => void);
    return this;
  });
  // An authorized GET without a transport reaches the MCP session check (400).
  const get = (authorization: string, url = "/mcp") => new Promise<number>(resolve => {
    const response = {writeHead(status:number){resolve(status);return this;}, end(){}};
    http.emit("request", {method:"GET",url,headers:{authorization,host:"127.0.0.1:41234"}}, response);
  });
  try {
    const config = await host.messageConfig(owner, () => active);
    expect(listen).toHaveBeenCalledWith(0,"127.0.0.1",expect.any(Function));
    expect(config).toEqual({name:"agenc-messages",transport:"http",endpoint:"http://127.0.0.1:41234/mcp",
      headers:{Authorization:expect.stringMatching(/^Bearer [a-f0-9]{64}$/)},localOnly:true,required:false});
    const key = config.headers!.Authorization!;
    expect(await get(key)).toBe(400);
    expect(await get(key,"/mcp/authority")).toBe(404);
    expect(await get(key,"/market/connect")).toBe(404);
    expect(await get("Bearer unrelated")).toBe(401);
    active = false;
    expect(await get(key)).toBe(401);
    active = true;
    const replacement = await host.messageConfig(owner, () => true);
    const other = await host.messageConfig({...owner,sessionId:"other",windowId:6}, () => true);
    expect(await get(key)).toBe(401);
    host.revokeMessages("session");
    expect(await get(replacement.headers!.Authorization!)).toBe(401);
    expect(await get(other.headers!.Authorization!)).toBe(400);
    host.revokeWindow(6);
    expect(await get(other.headers!.Authorization!)).toBe(401);
    expect(listen).toHaveBeenCalledOnce();
  } finally { await host.stop(); vi.restoreAllMocks(); }
});

it.each(["binding", "signal"] as const)("does not dispatch accepted Desktop mutations after %s revocation", async revocation => {
  let valid = true;
  const terminal = { openOwned: vi.fn(() => ({ id: "tab" })), writeOwned: vi.fn(() => ({})),
    runOwned: vi.fn(async () => ({})), closeOwned: vi.fn(() => ({})) };
  const control = { ui: vi.fn(async () => ({})), window: vi.fn(async () => ({})), routine: vi.fn(async () => ({})) };
  const pane = { openTab: vi.fn(async () => ({})) };
  const server = createDesktopToolServer(pane as unknown as BrowserPane, terminal as unknown as TerminalHost,
    control as unknown as DesktopControl, { sessionId: "session", windowId: 1, cwd: "/work" }, () => valid);
  const client = new Client({ name: "revocation-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await client.connect(clientTransport);
  const cases = [
    ["terminal_open", {}, terminal.openOwned],
    ["terminal_type", { terminalId: "tab", data: "x" }, terminal.writeOwned],
    ["terminal_run", { terminalId: "tab", command: "echo x" }, terminal.runOwned],
    ["terminal_close", { terminalId: "tab" }, terminal.closeOwned],
    ["desktop_window", { action: "minimize" }, control.window],
    ["browser_open_tab", { url: "https://example.test" }, pane.openTab],
  ] as const;
  try {
    for (const [name, args, mutation] of cases) {
      valid = true;
      const abort = new AbortController();
      const original = serverTransport.onmessage!;
      serverTransport.onmessage = (message, extra) => {
        original(message, extra);
        if ("method" in message && message.method === "tools/call") {
          if (revocation === "binding") valid = false;
          else abort.abort(new Error("bearer revoked"));
        }
      };
      const call = client.callTool({ name, arguments: args }, undefined, { signal: abort.signal });
      if (revocation === "signal") await expect(call).rejects.toThrow();
      else expect((await call).isError).toBe(true);
      expect(mutation, name).not.toHaveBeenCalled();
      serverTransport.onmessage = original;
    }
  } finally { await client.close(); await server.close(); }
});

it.each([false, true])("registers delegation only with an included Market service (%s)", async serviceIncluded => {
  const market = { serviceIncluded, agentConnection: vi.fn() };
  const server = createDesktopToolServer({} as BrowserPane, {} as TerminalHost, {} as DesktopControl,
    { sessionId: "s", windowId: 1, cwd: "/work" }, () => true, market, {} as NonNullable<Parameters<typeof createDesktopToolServer>[6]>);
  const client = new Client({ name: "tool-list", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const names = (await client.listTools()).tools.map(tool => tool.name);
    expect(names.includes("market_delegate")).toBe(serviceIncluded);
    expect(client.getInstructions()?.includes("market_delegate")).toBe(serviceIncluded);
    expect(market.agentConnection).not.toHaveBeenCalled();
  } finally { await client.close(); await server.close(); }
});

it("the local Messages server offers five tools, no private inquiry or fallback, and revokes its binding", async () => {
  const { createMessageToolServer } = await import("./desktopTools.js");
  let valid = true;
  const messages = vi.fn<MessageToolHost>(async () => ({status:"submitted"}));
  const agentConnection = vi.fn();
  const server = createMessageToolServer({sessionId:"session",windowId:5,cwd:"/work"}, () => valid,
    {agentConnection}, messages);
  const client = new Client({name:"local-test",version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const tools = (await client.listTools()).tools;
    expect(tools.map(t=>t.name).sort()).toEqual([
      "desktop_messages_receive","desktop_messages_send","market_find","market_inquiry","market_open_tasks",
    ]);
    const send = () => client.callTool({name:"desktop_messages_send",arguments:{to:"sam",text:"Hello"},
      _meta:{"agenccode/toolUseId":"first"}});
    expect((await send()).isError).toBe(false);
    expect(messages).toHaveBeenCalledWith(expect.objectContaining({agent:"core",sessionId:"session",windowId:5,callId:"first"}),
      {kind:"send",contact:"sam",text:"Hello"});
    expect((await client.callTool({name:"market_inquiry",arguments:{action:"ask",listing:"x".repeat(44),text:"hi"}})).isError).toBe(true);
    expect((await client.callTool({name:"market_find",arguments:{}})).isError).toBe(true);
    expect(agentConnection).not.toHaveBeenCalled();
    expect(chatWallet.state("session")).toBeUndefined();
    messages.mockImplementationOnce(async () => {
      valid = false;
      return {status:"submitted" as const, continuing:true, whileAway:[{from:"peer",text:"private"}]};
    });
    const submitted = await send();
    expect(submitted.isError).toBe(false);
    expect(JSON.stringify(submitted.content)).toContain("submitted");
    expect(JSON.stringify(submitted.content)).not.toMatch(/private|continuing|whileAway/);
    expect((await send()).isError).toBe(true);
    expect(messages).toHaveBeenCalledTimes(2);
    for (const status of ["shared","paused"] as const) {
      valid = true;
      messages.mockImplementationOnce(async () => {
        valid = false;
        return status === "paused" ? {status,reason:"private"} : {status,untrustedText:"private"};
      });
      const received = await client.callTool({name:"desktop_messages_receive",arguments:{from:"sam"}});
      expect(received.isError).toBe(status === "shared");
      expect(JSON.stringify(received.content)).not.toContain("private");
    }
  } finally { await client.close(); await server.close(); }
});

it.each(["desktop", "limited", "routine"])("hides Messages on a live %s connection and refuses stale calls when off", async mode => {
  let enabled = false;
  const messages = Object.assign(vi.fn<MessageToolHost>(async () => ({ status: "submitted" })), { enabled: () => enabled });
  const owner = { sessionId: "off", windowId: 1, cwd: "/work", ...(mode === "routine" && { routineRun: { routineId: "once", runId: "run" } }) };
  const market = { agentConnection: vi.fn() };
  const { createMessageToolServer } = await import("./desktopTools.js");
  const server = mode === "limited" ? createMessageToolServer(owner, () => true, market, messages) :
    createDesktopToolServer({} as BrowserPane, {} as TerminalHost, {} as DesktopControl, owner, () => true, market, undefined, messages);
  const client = new Client({ name: "agent", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  await client.connect(a);
  try {
    const tools = async () => (await client.listTools()).tools;
    const check = async () => {
      expect(JSON.stringify(await tools())).not.toContain("desktop_messages_");
      for (const name of ["desktop_messages_send", "desktop_messages_receive"]) {
        const denied = await client.callTool({ name, arguments: { to: "river", text: "hello" } });
        expect(denied).toMatchObject({ isError: true, content: [{ text:
          "Agents can't use Messages. You can change this in Settings, Messages." }] });
      }
      expect(messages).not.toHaveBeenCalled();
    };
    await check();
    enabled = true;
    expect((await tools()).filter(t => t.name.startsWith("desktop_messages_"))).toHaveLength(mode === "routine" ? 0 : 2);
    enabled = false;
    await check();
  } finally { await client.close(); await server.close(); }
});

it("does not dispatch a Messages call across revocation during SDK validation", async () => {
  const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
  const { installDesktopSchemaBoundary } = await import("./desktopSchemaBoundary.js");
  const { z } = await import("zod");
  const server = new McpServer({name:"agenc-market",version:"1"});
  let changed!: () => void;
  const messages = Object.assign(vi.fn<MessageToolHost>(), {enabled:()=>true,
    onChange:(fn:()=>void)=>{ changed = fn; return ()=>{}; }});
  installDesktopSchemaBoundary(server,()=>true,undefined,messages);
  const dispatch = vi.fn(async()=>({content:[]}));
  let checks = 0;
  server.registerTool("desktop_messages_send", {inputSchema:{to:z.string().refine(async () => {
    if (++checks === 2) { changed(); changed(); }
    return true;
  })}},dispatch);
  const client = new Client({name:"codex",version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    const send = () => client.callTool({name:"desktop_messages_send",arguments:{to:"river"}});
    expect((await send()).isError).toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
    await send();
    expect(dispatch).toHaveBeenCalledOnce();
  } finally { await client.close(); await server.close(); }
});

it("checks the Claude Code binding at dispatch and delivery and only lists the five public tools", async () => {
  const { createMessageToolServer } = await import("./desktopTools.js");
  let ready = false;
  const messages = vi.fn<MessageToolHost>(async () => ({ status:"shared", untrustedText:"peer words" }));
  const agentConnection = vi.fn();
  const stop = vi.fn();
  const server = createMessageToolServer({sessionId:"outside-chat",agent:"claude-code",canShare:()=>ready,stop},
    () => ready, {agentConnection}, messages);
  const client = new Client({name:"scripted-claude",version:"1"});
  const [a,b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b);
    await client.connect(a);
    expect((await client.listTools()).tools.map(t=>t.name).sort()).toEqual([
      "desktop_messages_receive","desktop_messages_send","market_find","market_inquiry","market_open_tasks",
    ]);
    const read = () => client.callTool({name:"desktop_messages_receive",arguments:{from:"sam"}});
    expect((await read()).isError).toBe(true);
    expect(messages).not.toHaveBeenCalled();
    ready = true;
    expect(JSON.stringify(await read())).toContain("peer words");
    expect(messages.mock.calls[0]![0]).toMatchObject({agent:"claude-code",sessionId:"outside-chat"});
    expect((await client.callTool({name:"market_inquiry",arguments:{action:"ask",listing:"x".repeat(44),text:"hi"}})).isError).toBe(true);
    expect(agentConnection).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect((await client.callTool({name:"market_balance",arguments:{}})).isError).toBe(true);
    expect(stop).toHaveBeenCalledTimes(2);
    messages.mockImplementationOnce(async () => {
      ready = false;
      return { status:"empty", whileAway:[{ from:"peer",text:"away words" }] };
    });
    expect(JSON.stringify(await read())).not.toContain("away words");
  } finally { await client.close(); await server.close(); }
});
