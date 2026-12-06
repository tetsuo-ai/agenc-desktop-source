import { describe, expect, it, vi } from "vitest";
import {
  AGENC_SDK_DAEMON_PROTOCOL_VERSION,
  createAgencClient,
  type AgencDaemonMethod,
  type AgencDaemonRequest,
  type AgencDaemonResponse,
  type AgencTransport,
} from "../src/vendor/agenc-sdk";

class ClosingTransport implements AgencTransport {
  readonly requests: string[] = [];
  readonly params: Array<{ method: string; params: unknown }> = [];
  closeCount = 0;

  async request<Method extends AgencDaemonMethod>(
    request: AgencDaemonRequest<Method>,
  ): Promise<AgencDaemonResponse<Method>> {
    this.requests.push(request.method);
    this.params.push({ method: request.method, params: request.params });
    if (request.method === "session.list") return new Promise(() => {});
    return {
      jsonrpc: "2.0",
      id: request.id,
      result: request.method === "message.send"
        ? { messageId: "message_1", clientMessageId: "owned", turnId: "turn_1", disposition: "accepted" }
        : {},
    } as AgencDaemonResponse<Method>;
  }

  async close(): Promise<void> { this.closeCount++; }
}

describe("vendored SDK client shutdown", () => {
  it("forwards the cross-provider marker through the prompt callback path", async () => {
    const transport = new ClosingTransport();
    const client = createAgencClient({ transport, onPermissionRequest: async () => ({ behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" }) });
    const run = client.runPrompt("session_1", "hello", { clientMessageId: "owned", includeUsage: false });
    await run.accepted;
    client.dispatchNotification({ method: "event.session_event", params: { sessionId: "session_1", event: { type: "user_message", payload: { messageId: "owned", clientMessageId: "owned" } } } });
    client.dispatchNotification({ method: "event.permission_request", params: { sessionId: "session_1", requestId: "consent-1", kind: "cross_provider_spawn", toolName: "spawn_agent", permissions: [] } });
    await vi.waitFor(() => expect(transport.params.find(item => item.method === "tool.approve")?.params).toEqual({
      sessionId: "session_1", requestId: "consent-1", scope: "once", approvalKind: "cross_provider_spawn",
    }));
    await client.close();
  });
  it("rejects an unanswered RPC when the client closes", async () => {
    const transport = new ClosingTransport();
    const client = createAgencClient({ transport });
    const pending = expect(client.request("session.list")).rejects.toThrow("client is closed");
    await client.close();
    await pending;
    expect(transport.closeCount).toBe(1);
  });

  it("settles an accepted prompt without cancelling the daemon turn", async () => {
    const transport = new ClosingTransport();
    const client = createAgencClient({ transport });
    const run = client.runPrompt("session_1", "hello", {
      clientMessageId: "owned", includeUsage: false,
    });
    await run.accepted;
    const pending = expect(run.result()).rejects.toThrow("client is closed");
    await client.close();
    await pending;
    await run.cancel("late cancellation");
    expect(transport.requests).not.toContain("session.cancelTurn");
    expect(() => client.runPrompt("session_1", "again")).toThrow("client is closed");
    await client.close();
    expect(transport.closeCount).toBe(1);
  });
});

describe("vendored SDK compatibility with older Core", () => {
  it("retries a 1.16 daemon without dropping the advertised preparation capability", async () => {
    const versions: string[] = [];
    const capabilities: unknown[] = [];
    const transport: AgencTransport = {
      async request<Method extends AgencDaemonMethod>(request: AgencDaemonRequest<Method>): Promise<AgencDaemonResponse<Method>> {
        if (request.method !== "initialize") throw Error("Unexpected method");
        const params = request.params as { protocolVersion: string; capabilities: unknown };
        versions.push(params.protocolVersion); capabilities.push(params.capabilities);
        return (versions.length === 1
          ? { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "Unsupported protocol version", data: { code: "PROTOCOL_VERSION_UNSUPPORTED", serverVersion: "1.16.0" } } }
          : { jsonrpc: "2.0", id: request.id, result: { protocol: { version: "1.16.0" }, capabilities: { "daemon.methods": {} } } }) as AgencDaemonResponse<Method>;
      },
    };
    const client = createAgencClient({ transport });
    await client.initialize({ capabilities: { "routine.session.prepare.v1": true } });
    expect(versions).toEqual([AGENC_SDK_DAEMON_PROTOCOL_VERSION, "1.16.0"]);
    expect(capabilities).toEqual([{ "routine.session.prepare.v1": true }, { "routine.session.prepare.v1": true }]);
    await client.close();
  });
});
