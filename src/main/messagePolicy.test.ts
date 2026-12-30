import { afterEach, describe, it, vi, expect } from "vitest";
import { checkMessageTools, confirmed, fixedMessagePolicy, messageToolPolicy } from "./messagePolicy.js";

const sessionId = "session_fixture";
const server = "agenc-messages";
const allowed = ["desktop_messages_send", "desktop_messages_receive", "market_find", "market_inquiry", "market_open_tasks"];
const names = allowed.map(name => "mcp." + server + "." + name);

function fixture(problem = "") {
  const request = vi.fn(async (method: string, fields: Record<string, unknown>) => {
    expect(fields.sessionId).toBe(sessionId);
    if (method === "permission.list") {
      const mode = problem === "plan" ? "plan" : problem === "wide" ? "acceptEdits" : "default";
      return { permissions: [{ subject:"permission-mode", permissionId:"mode", scope:"session", action:mode }] };
    }
    if (method !== "session.mcp.status") throw new Error("MCP error -32000: Connection closed");
    if (problem === "missing") return new Promise<never>(() => {});
    if (problem === "late") await new Promise(resolve => setTimeout(resolve, 20_000));
    const catalog = [...names];
    if (problem === "extra tool") catalog.push("mcp." + server + ".future_tool");
    if (problem === "missing search") catalog.splice(2, 1);
    return {
      sessionId: problem === "wrong session" ? "session_other" : sessionId,
      servers: [
        { name:server, transport:problem === "wrong transport" ? "stdio" : "http", state:"connected", enabled:true, toolCount:catalog.length + Number(problem === "short catalog") },
        { name:"another", state:"connected", enabled:true, toolCount:1 },
      ],
      tools: [...catalog.map(name => ({serverName:server, name})), {serverName:"another", name:names[2]}],
    };
  });
  return { request, run: () => confirmed(signal => checkMessageTools(request, sessionId, server, signal)) };
}

describe("Core Messages wire", () => {
  afterEach(() => vi.useRealTimers());
  it("uses an exact allowlist with no builtins and refuses a future name even with saved access", () => {
    const policy = messageToolPolicy();
    expect(policy.enabledTools.sort()).toEqual([...names].sort());
    expect(policy).toMatchObject({ frozenPermissionMode:true, deferMcpTools:false });
    expect(fixedMessagePolicy(policy)).toBe(true);
    for (const extra of ["FileRead","write_stdin","new_builtin","mcp.another.desktop_messages_receive","mcp." + server + ".future_tool"]) {
      expect(fixedMessagePolicy({ ...policy, enabledTools:[...policy.enabledTools,extra] })).toBe(false);
    }
  });
  it.each(["default","plan"])("only reads mode and the attached catalog in %s", async mode => {
    const wire = fixture(mode);
    await wire.run();
    expect(wire.request.mock.calls.map(([method]) => method)).toEqual(["permission.list","session.mcp.status"]);
  });
  it.each(["wrong session","short catalog","missing search","wide","extra tool","wrong transport"])("rejects %s without changing Core", async problem => {
    const wire = fixture(problem);
    await expect(wire.run()).rejects.toThrow(/could not limit/);
    expect(wire.request.mock.calls.every(([method]) => ["permission.list","session.mcp.status"].includes(method))).toBe(true);
  });
  it.each(["missing","late"])("bounds a %s read", async problem => {
    vi.useFakeTimers();
    const wire = fixture(problem);
    const rejected = vi.fn();
    void wire.run().catch(rejected);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(rejected).toHaveBeenCalledOnce();
    expect(wire.request.mock.calls.map(([method]) => method)).toEqual(["permission.list","session.mcp.status"]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(wire.request).toHaveBeenCalledTimes(2);
  });
});
