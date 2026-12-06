import { describe, expect, it } from "vitest";
import { DesktopToolBindings } from "./desktopToolBinding.js";
import { coreNoFsWriteReason, isDesktopMarketAttestation } from "./market/marketToolAttestation.js";

const server = "agenc-desktop-control";
const config = { name: server, transport: "http", url: "http://127.0.0.1:1/mcp" } as never;

async function attached(routine = false) {
  const bindings = new DesktopToolBindings();
  bindings.setProvider(() => config);
  await bindings.attach("conv-mwwft0tt", "session_206a1047", "/work", async () =>
    ({ success: true, sessionId: "session_206a1047", serverName: server, toolCount: 9 }),
    routine ? { routineId: "r1", runId: "run1" } : undefined);
  return bindings;
}

describe("the server Desktop attached, as Core's permission requests name the chat", () => {
  it("is found by the chat's durable session id as well as the live id", async () => {
    const bindings = await attached();
    expect(bindings.attachedServerName("session_206a1047")).toBe(server);
    expect(bindings.attachedServerName("conv-mwwft0tt")).toBe(server);
    expect(bindings.attachedServerName("conv-other")).toBeUndefined();
    bindings.reset();
    expect(bindings.attachedServerName("conv-mwwft0tt")).toBeUndefined();
  });

  it("is not recorded for a routine run", async () => {
    const bindings = await attached(true);
    expect(bindings.attachedServerName("conv-mwwft0tt")).toBeUndefined();
  });

  it("lets the real request from the built app (Linux, Core f011653fd, Ask mode) match the Market rule", async () => {
    const bindings = await attached();
    // Recorded from the built app: DIAG-PERMREQ in shots/before (requestId, ids trimmed).
    const request = {
      type: "permission_request", requestId: "event:34", callId: "call_1795630112796",
      permissions: ["tool.use", "mcp_no_fs_writes"], sessionId: "conv-mwwft0tt",
      toolName: "mcp.agenc-desktop-control.market_post",
      reason: "Approve only if you trust this tool to perform no filesystem writes. AgenC cannot determine write targets for MCP tool \"market_post\" on server \"agenc-desktop-control\". Allow once approves this call; allow for session approves this tool's calls for this session. The current filesystem and network sandbox stays enabled.",
    };
    expect(request.reason).toBe(coreNoFsWriteReason(server, "market_post"));
    expect(isDesktopMarketAttestation(request, { attachedServerName: bindings.attachedServerName(request.sessionId),
      permissionMode: "default", subAgent: false, routine: false })).toBe(true);
  });
});
