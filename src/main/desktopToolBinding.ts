import type { SessionMcpServerConfig } from "../vendor/agenc-sdk/protocol.js";
import { routineRunIsActive } from "../shared/routines.js";
import { cleanFailureLine, redactForLog } from "./logRedaction.js";
import { MESSAGE_SERVER } from "./messageToolNames.js";

export type DesktopToolConfigProvider = (sessionId: string, cwd: string,
  routineRun?: { readonly routineId: string; readonly runId: string }) => SessionMcpServerConfig | Promise<SessionMcpServerConfig>;
const REATTACH_AFTER_MS = 60 * 60 * 1000;

/**
 * Carries the Core failure as `cause` so the prompt path can tell a cold session
 * from a broken endpoint. The message stays fixed: attachment failures can quote
 * a credential. Only the redacted reason belongs in the log.
 */
export class DesktopToolAttachError extends Error {
  constructor(message: string, override readonly cause: unknown) { super(message); this.name = "DesktopToolAttachError"; }
}

/** No secrets in the identity/cache key; config lives only in the main process. */
export class DesktopToolBindings {
  #provider: DesktopToolConfigProvider | null = null;
  #generation = 0;
  readonly #bound = new Map<string, number>();
  readonly #pending = new Map<string, Promise<void>>();
  readonly #routineBindings = new Map<string, { sessionId: string; routineId: string; runId: string }>();
  /** The server name Core acknowledged for each live session this generation attached. */
  readonly #attachedServers = new Map<string, string>();
  /**
   * Chats whose live session got its first attachment on this connection since their
   * last message went to Core, with the attachment's number. Core may have made the
   * chat's runtime again (desktopToolLoads.ts), so their next message names the
   * Desktop tools they had loaded.
   */
  readonly #reloads = new Map<string, number>();
  #attachments = 0;
  /** The live sessions (not routine runs) this generation attached. */
  readonly #attachedLive = new Set<string>();
  #expiryTimer: ReturnType<typeof setTimeout> | undefined;
  get retainedCount(): number { return this.#bound.size + this.#pending.size; }
  get routineBindingCount(): number { return this.#routineBindings.size; }
  get available(): boolean { return this.#provider !== null; }
  setProvider(provider: DesktopToolConfigProvider): void { this.#provider = provider; this.reset(); }
  reset(clearRoutineBindings = false): void {
    this.#generation += 1;
    this.#bound.clear(); this.#pending.clear();
    this.#attachedServers.clear();
    this.#reloads.clear(); this.#attachedLive.clear();
    // A daemon reconnect invalidates attachment cache entries, but the MCP
    // server still owns these bearers until Core reports their runs ended.
    if (clearRoutineBindings) this.#routineBindings.clear();
    if (this.#expiryTimer !== undefined) clearTimeout(this.#expiryTimer);
    this.#expiryTimer = undefined;
  }
  /** Snapshot identities before a Core read; later attachments are outside its authority. */
  captureRoutineBindings(routineId: string) {
    return new Map([...this.#routineBindings].filter(([, binding]) => binding.routineId === routineId));
  }
  #scheduleExpiry(): void {
    if (this.#expiryTimer !== undefined) clearTimeout(this.#expiryTimer);
    this.#expiryTimer = undefined;
    const now = Date.now();
    for (const [key, at] of this.#bound) if (now - at >= REATTACH_AFTER_MS) this.#bound.delete(key);
    const next = Math.min(...[...this.#bound.values()].map(at => at + REATTACH_AFTER_MS));
    if (Number.isFinite(next)) {
      this.#expiryTimer = setTimeout(() => this.#scheduleExpiry(), Math.max(0, next - now));
      this.#expiryTimer.unref?.();
    }
  }
  /** Core's status read is the authority for ending or pruning a scheduled run. */
  releaseRoutineRuns(routineId: string, runs: readonly { id: string; status: string }[],
    candidates = this.captureRoutineBindings(routineId)): Array<{ sessionId: string; runId: string }> {
    const known = new Map(runs.map(run => [run.id, run.status]));
    const released: Array<{ sessionId: string; runId: string }> = [];
    for (const [key, binding] of candidates) {
      if (this.#routineBindings.get(key) !== binding) continue;
      const status = known.get(binding.runId);
      if (status !== undefined && routineRunIsActive(status)) continue;
      this.#routineBindings.delete(key);
      this.#bound.delete(key);
      released.push({ sessionId: binding.sessionId, runId: binding.runId });
    }
    this.#scheduleExpiry();
    return released;
  }
  releaseRoutineRun(routineId: string, runId: string, sessionId: string): void {
    for (const [key, binding] of this.#routineBindings) {
      if (binding.routineId !== routineId || binding.runId !== runId || binding.sessionId !== sessionId) continue;
      this.#routineBindings.delete(key);
      this.#bound.delete(key);
    }
    this.#scheduleExpiry();
  }
  forget(sessionId: string, liveId: string) {
    const key = JSON.stringify([sessionId, liveId, undefined]);
    this.#bound.delete(key);
    this.#pending.delete(key);
    this.#attachedServers.delete(liveId);
    this.#attachedServers.delete(sessionId);
    this.#attachedLive.delete(liveId);
  }
  /**
   * The name of the server this app attached to a live chat (not a routine
   * run) on the current daemon connection, or undefined when it attached none.
   * Takes the live id or the chat's durable session id.
   */
  attachedServerName(liveId: string): string | undefined { return this.#attachedServers.get(liveId); }
  /**
   * The number of the attachment made to this chat since its last message, if any:
   * the next message names the tools the chat had loaded.
   */
  reloadPending(sessionId: string): number | undefined { return this.#reloads.get(sessionId); }
  /** Core has the chat's message, made when `attachment` was the pending one; a later attachment stays pending. */
  reloadDelivered(sessionId: string, attachment: number | undefined): void {
    if (attachment !== undefined && this.#reloads.get(sessionId) === attachment) this.#reloads.delete(sessionId);
  }
  async attach(sessionId: string, liveId: string, cwd: string | null,
    attach: (config: SessionMcpServerConfig) => Promise<unknown>,
    routineRun?: { readonly routineId: string; readonly runId: string }, messageCount = 5): Promise<void> {
    if (!this.#provider) return;
    const key = JSON.stringify([sessionId, liveId, routineRun]);
    this.#scheduleExpiry();
    const attachedAt = this.#bound.get(key);
    if (attachedAt !== undefined && Date.now() - attachedAt < REATTACH_AFTER_MS) return;
    const existing = this.#pending.get(key);
    if (existing) return existing;
    if (!cwd) throw new Error("Cannot attach Desktop controls without the session's working directory.");
    const generation = this.#generation;
    const provider = this.#provider;
    const routineBinding = routineRun ? { sessionId, routineId: routineRun.routineId, runId: routineRun.runId } : undefined;
    if (routineBinding) this.#routineBindings.set(key, routineBinding);
    const current = (): boolean => generation === this.#generation && this.#pending.get(key) === pending;
    const pending: Promise<void> = (async () => {
      let config: SessionMcpServerConfig | undefined;
      try {
        config = await (routineRun ? provider(sessionId, cwd, routineRun) : provider(sessionId, cwd));
        if (!current()) throw new Error("Desktop window changed during setup.");
        if (routineBinding && this.#routineBindings.get(key) !== routineBinding) throw new Error("Routine run ended during setup.");
        const result = await attach(config) as { success?: unknown; sessionId?: unknown; serverName?: unknown; toolCount?: unknown; error?: unknown } | null;
        if (!result || result.success !== true || result.sessionId !== liveId || result.serverName !== config.name ||
          typeof result.toolCount !== "number" || result.toolCount < 1 ||
          (config.name === MESSAGE_SERVER && result.toolCount !== messageCount))
          throw new Error(typeof result?.error === "string" && result.error ? result.error : "Attachment was not acknowledged.");
      }
      catch (cause) {
        if (routineBinding && this.#routineBindings.get(key) === routineBinding) this.#routineBindings.delete(key);
        let detail = cause instanceof Error ? cause.message : String(cause);
        for (const value of Object.values(config?.headers ?? {})) {
          const secret = value.replace(/^Bearer\s+/i, "");
          if (secret) detail = detail.replaceAll(secret, "[redacted]");
        }
        console.warn(cleanFailureLine(redactForLog(`[desktop-tools] Could not attach ${config?.name ?? "tools"}. ${detail}`)));
        throw new DesktopToolAttachError("Desktop tools could not connect to this session. This feature requires Core with authenticated session-local MCP support. No message was sent.", cause);
      }
      if (!current()) throw new Error("Desktop tool connection changed during setup. No message was sent.");
      if (routineBinding && this.#routineBindings.get(key) !== routineBinding) throw new Error("Routine run ended during setup. No message was sent.");
      this.#bound.set(key, Date.now());
      if (!routineRun) {
        // Core's permission requests name the chat by its durable session id,
        // not the live id the attachment answered for: keep the server under both.
        this.#attachedServers.set(liveId, config.name); this.#attachedServers.set(sessionId, config.name);
        // A renewal (REATTACH_AFTER_MS) of a live session attached on this connection finds the same runtime.
        if (!this.#attachedLive.has(liveId)) this.#reloads.set(sessionId, ++this.#attachments);
        this.#attachedLive.add(liveId);
      }
      this.#scheduleExpiry();
    })();
    this.#pending.set(key, pending);
    try { await pending; } finally { if (this.#pending.get(key) === pending) this.#pending.delete(key); }
  }
}
