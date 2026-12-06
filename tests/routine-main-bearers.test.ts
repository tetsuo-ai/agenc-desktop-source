import { expect, it } from "vitest";
import { BrowserMcpServer } from "../src/main/browserMcp.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { DesktopControl } from "../src/main/desktopControl.js";
import type { DesktopSurfaceOwner, TerminalHost } from "../src/main/terminal.js";

it("releases 1,000 finished scheduled run bearers while retaining an active binding", () => {
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "", {} as DesktopControl);
  Object.defineProperty(server, "url", { get: () => "http://127.0.0.1:43117/mcp" });
  const active: DesktopSurfaceOwner = { sessionId: "active", windowId: 11, cwd: "/workspace", routineRun: { routineId: "routine", runId: "active" } };
  const activeConfig = server.sessionConfig(active);
  for (let n = 0; n < 1_000; n += 1) {
    const owner: DesktopSurfaceOwner = { ...active, sessionId: `conv_${n}`, routineRun: { routineId: "routine", runId: `run_${n}` } };
    const old = server.sessionConfig(owner);
    server.revokeRoutineRun("routine", `run_${n}`, owner.sessionId);
    const reissued = server.sessionConfig(owner);
    expect(reissued.headers?.Authorization).not.toBe(old.headers?.Authorization);
    server.revokeRoutineRun("routine", `run_${n}`, owner.sessionId);
  }
  expect(server.ownerCount).toBe(1);
  expect(server.sessionConfig(active).headers?.Authorization).toBe(activeConfig.headers?.Authorization);
});
