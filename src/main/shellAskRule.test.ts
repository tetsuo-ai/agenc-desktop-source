import { describe, expect, it } from "vitest";
import { SESSION_PERMISSION_MUTATE_RULE, SHELL_ASK_RULES, ShellAskRuleSync, sessionModeFromPermissionList, shellAskForMode } from "./shellAskRule.js";

function recorder(mode?: string, fail?: (method: string) => Error | undefined) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const request = async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    const error = fail?.(method);
    if (error) throw error;
    if (method === "permission.list") {
      return { permissions: mode === undefined ? [] : [{ subject: "permission-mode", scope: "session", action: mode }] };
    }
    return { applied: true };
  };
  return { calls, request };
}

const mutations = (calls: { method: string; params: Record<string, unknown> }[]) =>
  calls.filter(call => call.method === SESSION_PERMISSION_MUTATE_RULE).map(call => call.params);

describe("shell ask rule", () => {
  it("asks in Ask and Edits, not in Bypass or Plan", () => {
    expect(shellAskForMode("default")).toBe(true);
    expect(shellAskForMode("acceptEdits")).toBe(true);
    expect(shellAskForMode("bypassPermissions")).toBe(false);
    expect(shellAskForMode("plan")).toBe(false);
    expect(shellAskForMode(undefined)).toBeUndefined();
  });

  it("adds a session ask rule for every shell tool in Ask", async () => {
    const sync = new ShellAskRuleSync(() => {});
    const { calls, request } = recorder();
    await sync.sync({}, request, "session_1", "default");
    expect(mutations(calls)).toEqual(SHELL_ASK_RULES.map(rule => ({
      sessionId: "session_1", operation: "add", behavior: "ask", rule,
    })));
    expect(SHELL_ASK_RULES).toContain("exec_command");
  });

  it("sends nothing again for the same mode, and removes the rule for Bypass", async () => {
    const sync = new ShellAskRuleSync(() => {});
    const connection = {};
    const { calls, request } = recorder();
    await sync.sync(connection, request, "s", "acceptEdits");
    await sync.sync(connection, request, "s", "default");
    expect(mutations(calls)).toHaveLength(SHELL_ASK_RULES.length);
    await sync.sync(connection, request, "s", "bypassPermissions");
    expect(mutations(calls).slice(SHELL_ASK_RULES.length).map(params => params.operation))
      .toEqual(SHELL_ASK_RULES.map(() => "remove"));
    await sync.sync(connection, request, "s", "plan");
    expect(mutations(calls)).toHaveLength(SHELL_ASK_RULES.length * 2);
  });

  it("reads Core's mode when the app knows none, and sets the rule again on a new daemon", async () => {
    const sync = new ShellAskRuleSync(() => {});
    const { calls, request } = recorder("unattended");
    await sync.sync({}, request, "s");
    expect(calls[0]).toEqual({ method: "permission.list", params: { sessionId: "s" } });
    expect(mutations(calls).map(params => params.operation)).toEqual(SHELL_ASK_RULES.map(() => "add"));
    await sync.sync({}, request, "s", "default");
    expect(mutations(calls)).toHaveLength(SHELL_ASK_RULES.length * 2);
  });

  it("changes nothing when the mode cannot be read", async () => {
    const sync = new ShellAskRuleSync(() => {});
    const { calls, request } = recorder(undefined);
    await sync.sync({}, request, "s");
    expect(mutations(calls)).toEqual([]);
  });

  it("tries again after a failure, and stops asking a daemon without the method", async () => {
    const lines: string[] = [];
    const sync = new ShellAskRuleSync(line => lines.push(line));
    let failing = true;
    const { calls, request } = recorder(undefined, method => failing && method === SESSION_PERMISSION_MUTATE_RULE ? new Error("busy") : undefined);
    const connection = {};
    await sync.sync(connection, request, "s", "default");
    expect(lines).toHaveLength(1);
    failing = false;
    await sync.sync(connection, request, "s", "default");
    expect(mutations(calls)).toHaveLength(1 + SHELL_ASK_RULES.length);

    const old = recorder(undefined, () => new Error("unknown daemon method: session.permissions.mutateRule"));
    const oldDaemon = {};
    await sync.sync(oldDaemon, old.request, "s", "default");
    await sync.sync(oldDaemon, old.request, "s", "default");
    expect(old.calls).toHaveLength(1);
  });

  it("applies mode changes in order", async () => {
    const sync = new ShellAskRuleSync(() => {});
    const { calls, request } = recorder();
    const connection = {};
    await Promise.all([
      sync.sync(connection, request, "s", "default"),
      sync.sync(connection, request, "s", "bypassPermissions"),
      sync.sync(connection, request, "s", "acceptEdits"),
    ]);
    expect(mutations(calls).map(params => params.operation)).toEqual([
      ...SHELL_ASK_RULES.map(() => "add"), ...SHELL_ASK_RULES.map(() => "remove"), ...SHELL_ASK_RULES.map(() => "add"),
    ]);
  });

  it("reads one session mode from permission.list", () => {
    expect(sessionModeFromPermissionList({ permissions: [{ subject: "permission-mode", scope: "session", action: "acceptEdits" }] })).toBe("acceptEdits");
    expect(sessionModeFromPermissionList({ permissions: [] })).toBeUndefined();
    expect(sessionModeFromPermissionList(null)).toBeUndefined();
  });
});
