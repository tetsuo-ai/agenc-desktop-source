import { expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { installDesktopSchemaBoundary, MAX_TOOL_INPUT_ELEMENTS } from "./desktopSchemaBoundary.js";

it("receipts only pre-handler schema refusals, preserving exact concurrent identities and SDK validation", async () => {
  const server = new McpServer({name:'test',version:'1'});
  installDesktopSchemaBoundary(server);
  const handler = vi.fn(async () => { throw new Error('Input validation error: handler already ran'); });
  server.registerTool('mutation', {inputSchema:{value:z.string()}}, handler);
  const client = new Client({name:'test',version:'1'});
  const [a,b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    const results = await Promise.all(['a','b'].map(id => client.callTool({name:'mutation',arguments:{value:12},_meta:{'agenccode/toolUseId':id}})));
    results.forEach((result,i) => expect(result).toMatchObject({isError:true,_meta:{'agenc.desktopControl.effect':{toolName:'mutation',toolUseId:['a','b'][i],disposition:'confirmed_no_effect'}}}));
    expect(handler).not.toHaveBeenCalled();
    const unidentified = await client.callTool({name:'mutation',arguments:{value:12}});
    expect(unidentified.isError).toBe(true);expect(unidentified._meta).toBeUndefined();
    const unknown = await client.callTool({name:'missing',arguments:{},_meta:{'agenccode/toolUseId':'missing'}});
    expect(unknown._meta).toBeUndefined();
    const executed = await client.callTool({name:'mutation',arguments:{value:'valid'},_meta:{'agenccode/toolUseId':'ran'}});
    expect(handler).toHaveBeenCalledOnce();expect(executed.isError).toBe(true);expect(executed._meta).toBeUndefined();
  } finally {await client.close();await server.close();}
});

it("validates omitted tool arguments as an empty object before dispatch", async () => {
  const server = new McpServer({ name: "test", version: "1" });
  installDesktopSchemaBoundary(server);
  server.registerTool("status", { inputSchema: { verbose: z.boolean().default(false) } },
    async ({ verbose }) => ({ content: [{ type: "text", text: String(verbose) }] }));
  const client = new Client({ name: "test", version: "1" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = await client.callTool({ name: "status" });
    expect(result.content).toEqual([{ type: "text", text: "false" }]);
  } finally {
    await client.close();
    await server.close();
  }
});

it("checks the element limit before the Desktop schema or handler runs", async () => {
  const server = new McpServer({ name: "test", version: "1" }, { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS });
  installDesktopSchemaBoundary(server);
  const validate = vi.fn(() => true);
  const handler = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ok" }] }));
  server.registerTool("items", { inputSchema: { list: z.array(z.number()).refine(validate) } }, handler);
  const client = new Client({ name: "test", version: "1" });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const list = Array<number>(MAX_TOOL_INPUT_ELEMENTS).fill(1);
    const result = await client.callTool({ name: "items", arguments: { list }, _meta: { "agenccode/toolUseId": "limit" } });
    expect(result).toMatchObject({ isError: true, _meta: { "agenc.desktopControl.effect": { disposition: "confirmed_no_effect" } } });
    expect(validate).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    list.pop();
    const accepted = await client.callTool({ name: "items", arguments: { list } });
    expect(accepted.content).toEqual([{ type: "text", text: "ok" }]);
    expect(handler).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
  }
});
