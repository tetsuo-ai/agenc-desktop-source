import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it, vi } from "vitest";
import { createDesktopToolServer } from "./desktopTools.js";
import type { BrowserPane } from "./browserPane.js";
import type { DesktopControl } from "./desktopControl.js";
import type { TerminalHost } from "./terminal.js";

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
