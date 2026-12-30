import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopToolBindings } from "./desktopToolBinding.js";

const config = { name: "agenc-desktop-control", transport: "http" as const, endpoint: "http://127.0.0.1:43118/mcp",
  headers: { Authorization: "Bearer test" }, localOnly: true, required: true };
const ack = (liveId: string) => async () => ({ success: true, sessionId: liveId, serverName: config.name, toolCount: 34 });

afterEach(() => { vi.restoreAllMocks(); });

describe("DesktopToolBindings reload of a chat's loaded tools", () => {
  it("logs Core's refusal on one line and keeps the header out of the log and UI", async () => {
    const warn = vi.spyOn(console,"warn").mockImplementation(() => {});
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    const reply = {...await ack("session")(),success:false,error:"MCP startup failed\nBearer test for test"};
    await expect(bindings.attach("chat","session","/work",async () => reply)).rejects.toThrow(/^Desktop tools could not connect/);
    expect(warn).toHaveBeenCalledOnce();
    const line = warn.mock.calls[0]?.[0];
    expect(line).toContain("MCP startup failed");
    expect(line).not.toMatch(/test|[\r\n]/);
  });

  it("cannot restore a forgotten binding with a delayed acknowledgement", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    const attaching = bindings.attach("chat","session","/work",async () => {
      bindings.forget("chat","session");
      return ack("session")();
    });
    await expect(attaching).rejects.toThrow();
    expect(bindings.attachedServerName("chat")).toBeUndefined();
  });

  it("asks for one after a live session's first attachment on a connection, until that message is delivered", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    expect(bindings.reloadPending("conv-a")).toBeUndefined();
    await bindings.attach("conv-a", "session-a", "/project", ack("session-a"));
    const first = bindings.reloadPending("conv-a");
    expect(first).toBeDefined();
    // A message made before a later attachment does not clear that one.
    await bindings.attach("conv-a", "session-b", "/project", ack("session-b"));
    const second = bindings.reloadPending("conv-a");
    expect(second).not.toBe(first);
    bindings.reloadDelivered("conv-a", first);
    bindings.reloadDelivered("conv-a", undefined);
    expect(bindings.reloadPending("conv-a")).toBe(second);
    bindings.reloadDelivered("conv-a", second);
    expect(bindings.reloadPending("conv-a")).toBeUndefined();
  });

  it("asks for none on a renewal of the same live session, and again after a reset", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    await bindings.attach("conv-a", "session-a", "/project", ack("session-a"));
    bindings.reloadDelivered("conv-a", bindings.reloadPending("conv-a"));
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 61 * 60_000);
    const renew = vi.fn(ack("session-a"));
    await bindings.attach("conv-a", "session-a", "/project", renew);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(bindings.reloadPending("conv-a")).toBeUndefined();
    bindings.reset();
    await bindings.attach("conv-a", "session-a", "/project", ack("session-a"));
    expect(bindings.reloadPending("conv-a")).toBeDefined();
  });

  it("asks for one when a revived chat's live id is its durable id, which the first attachment also kept", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    await bindings.attach("conv-a", "session-a", "/project", ack("session-a"));
    bindings.reloadDelivered("conv-a", bindings.reloadPending("conv-a"));
    expect(bindings.attachedServerName("conv-a")).toBe(config.name);
    await bindings.attach("conv-a", "conv-a", "/project", ack("conv-a"));
    expect(bindings.reloadPending("conv-a")).toBeDefined();
  });

  it("asks for none for a scheduled run", async () => {
    const bindings = new DesktopToolBindings();
    bindings.setProvider(() => config);
    await bindings.attach("conv-r", "session-r", "/project", ack("session-r"), { routineId: "routine", runId: "run" });
    expect(bindings.reloadPending("conv-r")).toBeUndefined();
  });
});
