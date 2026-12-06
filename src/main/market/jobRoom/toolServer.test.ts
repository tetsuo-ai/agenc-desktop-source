import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, vi } from "vitest";
import type { Room } from "./room.js";
import { startRoomToolServer } from "./toolServer.js";

it("lists and calls room tools through an authenticated MCP session", async () => {
  const question = vi.fn(async () => {});
  // The buyer question uses no guest VM.
  const room = await startRoomToolServer({} as Room, { remainingSecs: () => 60, question });
  const client = new Client({ name: "room-test", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(room.endpoint), {
      requestInit: { headers: { Authorization: `Bearer ${room.token}` } },
    }));
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain("ask_buyer");
    const result = await client.callTool({ name: "ask_buyer", arguments: { question: "Which format?" } });
    expect(result.content).toEqual([{ type: "text", text: "Waiting for the buyer." }]);
    expect(question).toHaveBeenCalledWith("Which format?");
    expect(room.commandCount()).toBe(0);
  } finally {
    await client.close();
    await room.close();
  }
});

it("checks room arguments before queueing commands or forwarding supplier requests", async () => {
  const supplier = vi.fn(async () => ({ phase: "approval" }));
  const room = await startRoomToolServer({} as Room, { remainingSecs: () => 60, supplier });
  const request = { listing: "listing", brief: "A sample", outputs: Array<string>(6).fill("text") };
  try {
    expect((await room.call("request_supplier", request)).isError).toBeFalsy();
    for (const invalid of [{...request, outputs: [...request.outputs, "extra"]},
      {...request, outputs: [1]}, {...request, brief: "x".repeat(4001)}, {...request, extra: true}]) {
      expect((await room.call("request_supplier", invalid)).isError).toBe(true);
    }
    expect(supplier).toHaveBeenCalledTimes(1);
    // Each property and each array entry counts. At the limit, the schema still rejects the field.
    for (const length of [9999, 10000]) {
      const result = await room.call("run", { items: Array(length).fill(0) });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text.includes("Too many tool input elements")).toBe(length === 10000);
    }
    for (const extra of [{extra: true}, {timeout_seconds: "60"}, {timeout_seconds: 1.5}, {timeout_seconds: 601}]) {
      expect((await room.call("run", {command: "true", ...extra})).isError).toBe(true);
    }
    expect(room.commandCount()).toBe(0);
  } finally { await room.close(); }
});
