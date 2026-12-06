import { expect, it, vi } from "vitest";
import { registerDesktopRoutineTools } from "../src/main/desktopRoutineTools.js";
import type { DesktopSurfaceOwner } from "../src/main/terminal.js";

function catalog(owner: DesktopSurfaceOwner) {
  const tools = new Map<string, (args: object, extra: { signal: AbortSignal }) => Promise<unknown>>();
  const server = { registerTool: (name: string, _definition: unknown, handler: (args: object, extra: { signal: AbortSignal }) => Promise<unknown>) => {
    tools.set(name, handler);
  } };
  const control = { routine: vi.fn(async () => ({})), ui: vi.fn(async () => ({})) };
  registerDesktopRoutineTools(server as never, control as never, owner);
  return { tools, control };
}

it("registers read-only Routine operations for a scheduled run and all operations for a chat", () => {
  const base = { sessionId: "session-1", windowId: 1, cwd: "/workspace" };
  const scheduled = catalog({ ...base, routineRun: { routineId: "routine-1", runId: "run-1" } });
  const chat = catalog(base);
  for (const action of ["list", "get", "runs"]) {
    expect(scheduled.tools.has(`desktop_routine_${action}`)).toBe(true);
    expect(chat.tools.has(`desktop_routine_${action}`)).toBe(true);
  }
  for (const action of ["create", "update", "delete", "run", "cancel"]) {
    expect(scheduled.tools.has(`desktop_routine_${action}`)).toBe(false);
    expect(chat.tools.has(`desktop_routine_${action}`)).toBe(true);
  }
  expect(scheduled.control.routine).not.toHaveBeenCalled();
});
