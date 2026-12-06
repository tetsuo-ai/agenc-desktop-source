import { describe, expect, it, vi } from "vitest";
import { startDesktopRuntime } from "../src/main/runtimeStartup.js";

describe("runtime startup after a quit began", () => {
  it("does not start the daemon when the app began quitting while the browser endpoint bound", async () => {
    let quitting = false;
    const bridge = { start: vi.fn(async () => {}) };
    const browserMcp = {
      start: vi.fn(async () => { quitting = true; return "http://127.0.0.1:1/mcp"; }),
      registerWithDaemon: vi.fn(async () => {}),
    };
    await startDesktopRuntime({ browserMcp, bridge, report: () => {}, stillWanted: () => !quitting });
    expect(bridge.start).not.toHaveBeenCalled();
  });

  it("starts the daemon as before when nothing asked it to stop", async () => {
    const bridge = { start: vi.fn(async () => {}) };
    const browserMcp = { start: vi.fn(async () => "http://127.0.0.1:1/mcp"), registerWithDaemon: vi.fn(async () => {}) };
    await startDesktopRuntime({ browserMcp, bridge, report: () => {}, stillWanted: () => true });
    expect(bridge.start).toHaveBeenCalledOnce();
  });
});
