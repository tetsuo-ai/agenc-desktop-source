import type { PermissionMode } from "../shared/types.js";
import { permissionModeFromCore } from "../shared/sessionPermission.js";

/**
 * Ask before shell commands in an AgenC chat in Ask and Edits.
 *
 * The pinned Core lets exec_command run without a card whenever the OS
 * sandbox contains it (`sandbox.autoAllowBashIfSandboxed`, on by default, in
 * default and acceptEdits mode: runtime/src/tools/system/exec-command.ts,
 * sandboxAutoAllow). agent.create takes no approval policy, so the one thing a
 * client can set per chat is a session ask rule, through the internal
 * `session.permissions.mutateRule`. A whole-tool ask rule asks before the
 * tool's own check runs (permissions/evaluator.ts step 1b), and the rule lives
 * only in the daemon's session bucket, so Desktop sets it again whenever the
 * live session or its mode changes.
 *
 * Bypass keeps running commands without asking (an ask rule would ask there
 * too, so it is removed). Plan keeps Core's own plan behavior (removed too).
 */
export const SHELL_ASK_RULES = ["exec_command", "system.bash"] as const;

export const SESSION_PERMISSION_MUTATE_RULE = "session.permissions.mutateRule";

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
type JsonObject = { readonly [key: string]: JsonValue };
export type ShellAskRequest = (method: string, params: JsonObject) => Promise<unknown>;

/** True: shell commands must ask. False: no rule. Undefined: mode unknown, change nothing. */
export function shellAskForMode(mode: PermissionMode | undefined): boolean | undefined {
  if (mode === undefined) return undefined;
  return mode === "default" || mode === "acceptEdits";
}

/** Core's session mode as `permission.list` reports it, or undefined. */
export function sessionModeFromPermissionList(result: unknown): PermissionMode | undefined {
  const permissions = (result as { permissions?: unknown } | null)?.permissions;
  if (!Array.isArray(permissions)) return undefined;
  const modes = permissions.filter((entry: { subject?: unknown; scope?: unknown }) =>
    entry?.subject === "permission-mode" && entry?.scope === "session");
  return modes.length === 1 ? permissionModeFromCore((modes[0] as { action?: unknown }).action) : undefined;
}

function unsupportedMethod(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /method not found|not implemented|unknown (daemon )?method/i.test(message);
}

/**
 * Keeps each live Core session's shell ask rule in step with its mode. One
 * record per daemon connection object, so a new daemon (whose sessions carry
 * no rules) starts clean, and one queue per session, so a quick run of mode
 * changes lands in order.
 */
export class ShellAskRuleSync {
  readonly #applied = new WeakMap<object, Map<string, boolean>>();
  readonly #unsupported = new WeakSet<object>();
  readonly #queues = new Map<string, Promise<void>>();
  readonly #log: (line: string) => void;

  constructor(log: (line: string) => void = line => console.warn(`[shell-ask] ${line}`)) {
    this.#log = log;
  }

  /** Forget a session (closed, replaced); the next sync sets its rule again. */
  forget(connection: object, sessionId: string): void {
    this.#applied.get(connection)?.delete(sessionId);
  }

  /**
   * Make the session's rule match `mode`, or Core's own mode when `mode` is
   * undefined. Never throws: a failed change is logged and tried again at the
   * next sync, since nothing is recorded for it.
   */
  sync(connection: object, request: ShellAskRequest, sessionId: string, mode?: PermissionMode): Promise<void> {
    const key = sessionId;
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const next = previous.then(() => this.#syncNow(connection, request, sessionId, mode));
    const settled = next.catch(() => undefined);
    this.#queues.set(key, settled);
    void settled.then(() => { if (this.#queues.get(key) === settled) this.#queues.delete(key); });
    return settled;
  }

  async #syncNow(connection: object, request: ShellAskRequest, sessionId: string, mode?: PermissionMode): Promise<void> {
    if (this.#unsupported.has(connection)) return;
    let resolved = mode;
    if (resolved === undefined) {
      try { resolved = sessionModeFromPermissionList(await request("permission.list", { sessionId })); }
      catch (error) {
        this.#log(`could not read the mode of ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    const ask = shellAskForMode(resolved);
    if (ask === undefined) return;
    let applied = this.#applied.get(connection);
    if (applied === undefined) { applied = new Map(); this.#applied.set(connection, applied); }
    if (applied.get(sessionId) === ask) return;
    applied.delete(sessionId);
    try {
      for (const rule of SHELL_ASK_RULES) {
        await request(SESSION_PERMISSION_MUTATE_RULE, {
          sessionId, operation: ask ? "add" : "remove", behavior: "ask", rule,
        });
      }
      applied.set(sessionId, ask);
    } catch (error) {
      if (unsupportedMethod(error)) { this.#unsupported.add(connection); return; }
      this.#log(`could not ${ask ? "add" : "remove"} the shell ask rule on ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
