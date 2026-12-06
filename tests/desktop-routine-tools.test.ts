import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import type { DesktopControl } from "../src/main/desktopControl.js";
import { registerDesktopRoutineTools } from "../src/main/desktopRoutineTools.js";
import { desktopRoutineInputSchemas } from "../src/main/desktopRoutines.js";

describe("Desktop Routine MCP ingress", () => {
  it("passes the request metadata id for create and update, never a model field", async () => {
    const server = new McpServer({ name: "routine-tool-test", version: "1" });
    const routine = vi.fn(async (_owner: unknown, _command: unknown, _signal: unknown, _toolCallId: unknown) => ({ routine: { id: "routine_one" } }));
    const control = { routine } as unknown as DesktopControl;
    const owner = { sessionId: "chat_one", windowId: 1, cwd: "/tmp" };
    registerDesktopRoutineTools(server, control, owner);
    const client = new Client({ name: "routine-tool-client", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport); await client.connect(clientTransport);
    try {
      const create = { name: "Review", instructions: "Review", schedule: { kind: "manual" } };
      const update = { id: "routine_one", expectedUpdatedAt: "2026-09-09T10:00:00.000Z", patch: { enabled: false } };
      await client.callTool({ name: "desktop_routine_create", arguments: create, _meta: { "agenccode/toolUseId": "call-create" } });
      await client.callTool({ name: "desktop_routine_update", arguments: update, _meta: { "agenccode/toolUseId": "call-update" } });
      expect(routine).toHaveBeenNthCalledWith(1, owner, { ...create, action: "create" }, expect.any(AbortSignal), "call-create");
      expect(routine).toHaveBeenNthCalledWith(2, owner, { ...update, action: "update" }, expect.any(AbortSignal), "call-update");
      routine.mockClear();
      for (const request of [
        { name: "desktop_routine_create", arguments: { ...create, toolCallId: "model-chosen" } },
        { name: "desktop_routine_update", arguments: { ...update, toolCallId: "model-chosen" } },
      ]) {
        const result = await client.callTool({ ...request, _meta: { "agenccode/toolUseId": "real-call" } });
        if (!result.isError) expect((routine.mock.lastCall?.[1] as object)).not.toHaveProperty("toolCallId");
      }
      for (const call of routine.mock.calls) expect(call[3]).toBe("real-call");
      expect(desktopRoutineInputSchemas.create.safeParse({ ...create, toolCallId: "model-chosen" }).success).toBe(false);
      expect(desktopRoutineInputSchemas.update.safeParse({ ...update, toolCallId: "model-chosen" }).success).toBe(false);
      expect(desktopRoutineInputSchemas.create.safeParse({ ...create, permissionAuthority: { kind: "session", sessionId: "forged", toolCallId: "model-chosen" } }).success).toBe(false);
    } finally { await client.close(); await server.close(); }
  });
});
