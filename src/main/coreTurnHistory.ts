import { replaceFile } from "./replaceFile.js";
import { openNoFollow } from "./openNoFollow.js";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { shownWorkTurns, type KeptAsk, type KeptTurnWork, type WorkEvent } from "../shared/coreTurnWork.js";
import { askEndedWithoutAnswer, SKIPPED_IN_DESKTOP } from "../shared/askOutcome.js";
import type { IpcEvent, PendingPermission, PermissionDecisionPayload, TranscriptSnapshot, UiTurnEvent } from "../shared/types.js";
import { fileDiffOf } from "./turn-notification.js";

const limits = {
  turnsPerSession: 100, sessionBytes: 4 * 1024 * 1024,
  totalTurns: 1000, totalBytes: 32 * 1024 * 1024, ageMs: 30 * 86400_000,
};
const TURN_BYTES = 512 * 1024;
const EVENT_BYTES = 96 * 1024;
const hash = (id: string) => createHash("sha256").update(id).digest("hex");
const filename = (session: string, turnId: string) => `${session}-${hash(turnId)}.json`;

type TimedEvent = KeptTurnWork["events"][number];
/** The complete checkpoint patch stays in the main process. */
type StoredWork = KeptTurnWork & { readonly diff?: string };
interface Pending {
  readonly sessionId: string;
  readonly operationId?: string;
  readonly startedAt: number;
  firstDelta?: string;
  diff?: string;
  events: TimedEvent[];
  bytes: number;
  asks?: KeptAsk[];
}

/** Answered asks per turn record, and the bytes they may take of it. */
const TURN_ASKS = 64;
const ASKS_BYTES = 64 * 1024;
const TEXT = 512;
const GRANT_MARKS = new Set(["single_call", "mcp_no_fs_writes"]);
const isText = (v: unknown): v is string => typeof v === "string";
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * What an answered ask's line needs of its request: its ids, the tool, and
 * the input fields its title and its answer's words read. Never a patch, a
 * plan, a file's text or a question.
 */
function keptRequest(p: PendingPermission): PendingPermission | undefined {
  if (p.toolName === "AskUserQuestion" || !isText(p.pendingId) || !isText(p.sessionId) || !isText(p.requestId)) return undefined;
  const input = isRecord(p.input) ? p.input : {};
  const target: Record<string, unknown> = {};
  for (const key of ["file_path", "path", "cmd", "command", "url"]) if (isText(input[key])) target[key] = (input[key] as string).slice(0, TEXT);
  if (Array.isArray(input.paths)) target.paths = input.paths.filter(isText).slice(0, 16).map(path => path.slice(0, TEXT));
  // Its shape says which grant Core keeps for a batch Edit (coreSessionGrant), never its text.
  if (Array.isArray(input.edits)) target.edits = [];
  const text = (value: string | undefined) => value?.slice(0, TEXT);
  // Core's grant for a call-only or no-file-write request reads these marks wherever they are in the list.
  const permissions = (Array.isArray(p.permissions) ? p.permissions : []).filter(isText);
  const delegation = p.delegation;
  return {
    pendingId: p.pendingId, sessionId: p.sessionId, requestId: p.requestId,
    ...(p.kind === "cross_provider_spawn" || p.kind === "market_delegate" ? { kind: p.kind } : {}),
    // The line names the agent a Market job went to; the job's own words are not kept.
    ...(delegation !== undefined && isText(delegation.agent) ? { delegation: { jobId: text(delegation.jobId) ?? "",
      payerName: text(delegation.payerName) ?? "", agent: delegation.agent, text: "",
      capCents: Number.isFinite(delegation.capCents) ? delegation.capCents : 0, reason: text(delegation.reason) ?? "" } } : {}),
    ...(isText(p.callId) ? { callId: text(p.callId)! } : {}),
    ...(isText(p.operationId) ? { operationId: text(p.operationId)! } : {}),
    ...(isText(p.clientMessageId) ? { clientMessageId: text(p.clientMessageId)! } : {}),
    ...(isText(p.turnId) ? { turnId: text(p.turnId)! } : {}),
    ...(isText(p.toolName) ? { toolName: text(p.toolName)! } : {}),
    permissions: [...new Set([...permissions.filter(value => GRANT_MARKS.has(value)), ...permissions.slice(0, 16)])].map(value => value.slice(0, 128)),
    input: target,
    ...(p.subAgent !== undefined && isText(p.subAgent.sessionId) ? { subAgent: { sessionId: text(p.subAgent.sessionId)!,
      ...(isText(p.subAgent.nickname) ? { nickname: text(p.subAgent.nickname)! } : {}),
      ...(isText(p.subAgent.agentPath) ? { agentPath: text(p.subAgent.agentPath)! } : {}) } } : {}),
    ...(p.goalRun !== undefined && isText(p.goalRun.runId) ? { goalRun: { runId: text(p.goalRun.runId)!,
      ...(isText(p.goalRun.step) ? { step: text(p.goalRun.step)! } : {}) } } : {}),
  };
}

/** The person's answer without any words they typed; undefined when the request ended unanswered. */
function keptDecision(d: PermissionDecisionPayload): PermissionDecisionPayload | undefined {
  if (askEndedWithoutAnswer(d)) return undefined;
  if (d.behavior === "deny") return d.reason === SKIPPED_IN_DESKTOP ? { behavior: "deny", reason: SKIPPED_IN_DESKTOP } : { behavior: "deny" };
  // A question's answers are the person's words.
  if (d.askUserQuestionInput !== undefined) return undefined;
  return {
    behavior: "allow",
    ...(d.scope !== undefined ? { scope: d.scope } : {}),
    ...(d.approvalKind !== undefined ? { approvalKind: d.approvalKind } : {}),
    ...(d.exitPlan !== undefined ? { exitPlan: d.exitPlan.action === "approve" ? { action: "approve" as const } : { action: "revise" as const } } : {}),
  };
}

/** A kept ask read back from disk: the shape keptRequest and keptDecision write, or nothing. */
function validAsk(ask: KeptAsk): boolean {
  if (!isRecord(ask) || !isRecord(ask.request) || !isRecord(ask.decision)) return false;
  const r = ask.request;
  const d = ask.decision as Record<string, unknown>;
  return [r.pendingId, r.sessionId, r.requestId].every(isText) &&
    [r.callId, r.operationId, r.clientMessageId, r.turnId, r.toolName].every(v => v === undefined || isText(v)) &&
    (r.kind === undefined || r.kind === "cross_provider_spawn" || r.kind === "market_delegate") &&
    Array.isArray(r.permissions) && r.permissions.every(isText) && isRecord(r.input) &&
    Object.values(r.input).every(v => isText(v) || (Array.isArray(v) && v.every(isText))) &&
    (r.subAgent === undefined || (isRecord(r.subAgent) && isText(r.subAgent.sessionId))) &&
    (r.goalRun === undefined || (isRecord(r.goalRun) && isText(r.goalRun.runId))) &&
    (r.delegation === undefined || (isRecord(r.delegation) && isText(r.delegation.agent) && r.delegation.text === "")) &&
    (d.behavior === "deny" ? d.reason === undefined || d.reason === SKIPPED_IN_DESKTOP
      : d.behavior === "allow" && (d.scope === undefined || ["once", "session", "agent"].includes(d.scope as string)) &&
        (d.exitPlan === undefined || (isRecord(d.exitPlan) && ["approve", "revise"].includes(d.exitPlan.action as string))) &&
        d.askUserQuestionInput === undefined);
}

/** The newest whole asks that fit, one per request. */
function fittedAsks(asks: readonly KeptAsk[]): KeptAsk[] {
  const seen = new Set<string>();
  const unique = [...asks].reverse().filter(ask => {
    if (seen.has(ask.request.pendingId)) return false;
    seen.add(ask.request.pendingId);
    return true;
  }).reverse();
  let bytes = ASKS_BYTES;
  let first = unique.length;
  while (first > 0 && unique.length - first < TURN_ASKS && (bytes -= size(unique[first - 1])) >= 0) first--;
  return unique.slice(first);
}

/** Messages, image bytes and display artifacts already have their own stores. */
function workEvent(event: UiTurnEvent): WorkEvent | undefined {
  switch (event.type) {
    case "text_delta": {
      const { messageId, sequence, runId, historyEpoch } = event;
      return messageId && sequence !== undefined ? { type: "message_start", messageId, sequence, runId, historyEpoch } : undefined;
    }
    case "status": return event.text && event.text.length <= 200 ? event : undefined;
    case "tool_result": {
      const { displayAttachments: _attachments, ...result } = event;
      return result;
    }
    case "tool_call": case "agent_status": case "media": case "reasoning": case "plan_update":
    case "tool_output": case "turn_usage": case "turn_changes": case "turn_advice": case "stream_failed":
    case "context_usage": return event;
    default: return undefined;
  }
}

const optionalText = (v: unknown) => v === undefined || typeof v === "string";
const paths = (v: unknown) => Array.isArray(v) && v.every(p => typeof p === "string");

/** A damaged record must not reach the reducers or prevent the chat from opening. */
function validEvent(e: WorkEvent): boolean {
  if (!e || typeof e !== "object") return false;
  switch (e.type) {
    case "message_start": return typeof e.messageId === "string" && Number.isSafeInteger(e.sequence);
    case "tool_call": return typeof e.requestId === "string" && typeof e.toolName === "string";
    case "tool_result": return typeof e.requestId === "string" && optionalText(e.toolName) && optionalText(e.output)
      && (e.pictures === undefined || paths(e.pictures));
    case "agent_status": return typeof e.requestId === "string" && [e.status, e.terminalReason, e.prompt, e.result, e.nickname, e.roleName, e.model].every(optionalText);
    case "media": return paths(e.paths);
    case "status": return typeof e.text === "string";
    case "reasoning": return optionalText(e.text) && optionalText(e.delta);
    case "plan_update": return typeof e.planItemId === "string" && [e.title, e.finalText, e.delta].every(optionalText);
    case "tool_output": return typeof e.requestId === "string" && typeof e.chunk === "string";
    case "turn_changes": return e.changes?.from === "checkpoint" && Array.isArray(e.changes.files) &&
      e.changes.files.every(file => file && typeof file.path === "string" && ["created", "modified", "deleted"].includes(file.op));
    case "turn_usage": return !!e.usage && typeof e.usage === "object";
    case "turn_advice": return typeof e.retryable === "boolean" && typeof e.sessionUsable === "boolean";
    case "stream_failed": return typeof e.reason === "string";
    case "context_usage": return Number.isFinite(e.promptTokens) && Number.isFinite(e.totalTokens);
    default: return false;
  }
}

function size(value: unknown): number { return Buffer.byteLength(JSON.stringify(value)) + 1; }

/** A large file write can still name the file. A partial patch would misstate what changed. */
function smallEvent(event: WorkEvent): WorkEvent | undefined {
  if (event.type === "tool_call") {
    const { input, ...call } = event;
    const target = Object.fromEntries(Object.entries(input && typeof input === "object" ? input : {})
      .filter(([key, value]) => ["file_path", "path", "target_file", "filename", "command", "cmd"].includes(key) && typeof value === "string")
      .map(([key, value]) => [key, (value as string).slice(0, 2048)]));
    return { ...call, input: target };
  }
  if (event.type === "tool_result") return { ...event, output: event.output?.slice(0, 4096), pictures: event.pictures?.slice(0, 24) };
  if (event.type === "tool_output") return { ...event, chunk: event.chunk.slice(-8192), dropped: true };
  if (event.type === "reasoning") return { ...event, text: event.text?.slice(-8192), delta: event.delta?.slice(-8192) };
  if (event.type === "plan_update") return { ...event, finalText: event.finalText?.slice(0, 8192), delta: event.delta?.slice(0, 8192) };
  return undefined;
}

/** Keep the newest whole events within the limit, including when a second process finishes a resumed turn. */
function fitted(events: readonly TimedEvent[], bytes: number): TimedEvent[] {
  let first = events.length;
  while (first > 0 && (bytes -= size(events[first - 1])) >= 0) first--;
  return events.slice(first);
}

/** One atomic file per finished turn. Writes, eviction and deletion share one queue. */
export class CoreTurnHistory {
  private readonly pending = new Map<string, Pending>();
  private readonly removed = new Set<string>();
  /** Permission asks waiting for an answer, by pendingId: only what keptRequest keeps. */
  private readonly asked = new Map<string, PendingPermission>();
  private writes = Promise.resolve();

  constructor(private readonly directory: string, private readonly bounds = limits, private readonly now = Date.now) {
    this.enqueue(() => this.prune());
  }

  observe(ipc: IpcEvent, checkpointDiff?: string): void {
    if (ipc.kind === "permission-request") return this.ask(ipc.permission);
    if (ipc.kind === "permission-resolved") return this.answer(ipc.pendingId, ipc.decision);
    if (ipc.kind !== "turn-event" && ipc.kind !== "turn-state" && ipc.kind !== "turn-result" && ipc.kind !== "turn-error") return;
    let event = ipc.kind === "turn-event" ? workEvent(ipc.event) : undefined;
    if (ipc.kind === "turn-event" && !event) return;
    const info = ipc.kind === "turn-state" ? ipc.turn : ipc;
    const { sessionId, operationId } = info;
    const turnId = event?.turnId ?? info.turnId;
    if ((!turnId && !operationId) || this.removed.has(sessionId)) return;

    const key = JSON.stringify([sessionId, turnId ?? operationId]);
    const provisional = operationId && JSON.stringify([sessionId, operationId]);
    const at = this.now();
    const batch: Pending = this.pending.get(key) ?? (provisional ? this.pending.get(provisional) : undefined) ?? {
      sessionId, ...(operationId ? { operationId } : {}),
      startedAt: ipc.kind === "turn-state" ? Date.parse(ipc.turn.startedAt) || at : at, events: [], bytes: 0,
    };
    if (provisional && provisional !== key) this.pending.delete(provisional);
    if (ipc.kind === "turn-result" || ipc.kind === "turn-error") {
      this.pending.delete(key);
      if (!turnId) return;
      const work: StoredWork = { turnId, startedAt: batch.startedAt, endedAt: at, events: batch.events, diff: batch.diff,
        stopReason: ipc.kind === "turn-result" ? ipc.result.stopReason : "errored",
        ...(ipc.kind === "turn-error" ? { error: { message: ipc.message.slice(0, 2048), code: ipc.code, retryable: ipc.retryable } } : {}),
        // An ask known only by the turn's operation is placed by the turn's id when it comes back.
        ...(batch.asks?.length ? { asks: batch.asks.map(ask => ask.request.turnId !== undefined ? ask
          : { ...ask, request: { ...ask.request, turnId } }) } : {}),
      };
      this.enqueue(() => this.save(sessionId, work));
      return;
    }
    this.pending.set(key, batch);
    // Only live turns need a buffer. Bound abandoned observers too.
    if (this.pending.size > 64) this.pending.delete(this.pending.keys().next().value!);
    if (!event) return;
    if (event.type === "turn_changes") {
      batch.diff = checkpointDiff && size(checkpointDiff) <= TURN_BYTES / 2 ? checkpointDiff : undefined;
      if (event.changes.hasDiff && !batch.diff) {
        const { hasDiff: _omitted, ...changes } = event.changes;
        event = { ...event, changes: { ...changes, diffTruncated: true } };
      }
    }
    if (event.type === "message_start") {
      if (batch.firstDelta === event.messageId) return;
      batch.firstDelta = event.messageId;
    }
    const timed = { at, event };
    let bytes = size(timed);
    if (bytes > EVENT_BYTES) {
      const compact = smallEvent(event);
      if (!compact) return;
      timed.event = compact;
      bytes = size(timed);
      if (bytes > EVENT_BYTES) return;
    }
    batch.events.push(timed);
    batch.bytes += bytes;
    if (batch.bytes > TURN_BYTES) {
      batch.events = fitted(batch.events, TURN_BYTES * 0.8);
      batch.bytes = batch.events.reduce((n, row) => n + size(row), 0);
    }
  }

  private ask(permission: PendingPermission): void {
    const request = keptRequest(permission);
    if (request === undefined || this.removed.has(request.sessionId)) return;
    this.asked.set(request.pendingId, request);
    // Bound requests no answer ever came for.
    if (this.asked.size > 256) this.asked.delete(this.asked.keys().next().value!);
  }

  /** An answered ask joins its turn's record, which is written when the turn ends. */
  private answer(pendingId: string, resolution: PermissionDecisionPayload): void {
    const request = this.asked.get(pendingId);
    this.asked.delete(pendingId);
    const decision = request && keptDecision(resolution);
    if (request === undefined || decision === undefined || this.removed.has(request.sessionId)) return;
    const { sessionId, turnId, operationId } = request;
    const batch = (turnId !== undefined ? this.pending.get(JSON.stringify([sessionId, turnId])) : undefined) ??
      [...this.pending.values()].find(open => open.sessionId === sessionId && operationId !== undefined && open.operationId === operationId);
    if (batch === undefined) return;
    batch.asks = fittedAsks([...(batch.asks ?? []), { request, decision }]);
  }

  private enqueue(action: () => Promise<void>): void {
    this.writes = this.writes.then(action).catch(() => {
      console.warn("[turn-history] Could not update the local work history.");
    });
  }

  drain(): Promise<void> { return this.writes; }

  private async load(file: string): Promise<StoredWork | undefined> {
    let handle;
    try {
      handle = await openNoFollow(file, constants.O_NONBLOCK ?? 0);
      const info = await handle.stat();
      if (!info.isFile() || info.size > TURN_BYTES || info.mtimeMs < this.now() - this.bounds.ageMs) return;
      const data = JSON.parse(await handle.readFile("utf8"));
      if (data.version === 1 && typeof data.turnId === "string" && Number.isFinite(data.startedAt) && Number.isFinite(data.endedAt)
        && optionalText(data.diff) && (data.error === undefined || typeof data.error?.message === "string")
        && ["completed", "stopped", "errored"].includes(data.stopReason) && Array.isArray(data.events)
        && data.events.every((row: TimedEvent) => row && Number.isFinite(row.at) && validEvent(row.event))) {
        // A damaged ask loses only itself.
        const { asks, ...work } = data;
        const kept = Array.isArray(asks) ? fittedAsks(asks.filter(validAsk)) : [];
        return kept.length > 0 ? { ...work, asks: kept } : work;
      }
    } catch { /* A missing or unreadable record leaves Core's history intact. */ }
    finally { await handle?.close(); }
    return undefined;
  }

  private async save(sessionId: string, work: StoredWork): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = join(this.directory, filename(hash(sessionId), work.turnId));
    const previous = await this.load(file);
    // A restarted daemon can reuse a journal sequence and its event id.
    const seen = new Set<string>();
    const events = [...(previous?.events ?? []), ...work.events].filter(({ event }) => {
      if (!event.eventId) return true;
      const key = JSON.stringify([event.runId, event.historyEpoch, event.eventId, event.type]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const diff = work.events.some(row => row.event.type === "turn_changes") ? work.diff : work.diff ?? previous?.diff;
    // A resumed turn's record keeps the asks answered before the interruption.
    const asks = fittedAsks([...(previous?.asks ?? []), ...(work.asks ?? [])]);
    const record = { version: 1, ...work, ...(asks.length > 0 ? { asks } : {}), diff, startedAt: previous?.startedAt ?? work.startedAt,
      ...(previous && (previous.resumed || work.events.length > 0) ? { resumed: true } : {}), events: [] as TimedEvent[] };
    record.events = fitted(events, TURN_BYTES - size(record));
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      await replaceFile(temp, file);
    } finally { await rm(temp, { force: true }); }
    await this.prune();
  }

  private async files(includeTemps = false) {
    try {
      return (await readdir(this.directory, { withFileTypes: true })).filter(entry => entry.isFile() && (
        /^[a-f0-9]{64}-[a-f0-9]{64}\.json$/.test(entry.name) ||
        (includeTemps && /^[a-f0-9]{64}-[a-f0-9]{64}\.json\.[a-f0-9-]{36}\.tmp$/.test(entry.name))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  private async prune(): Promise<void> {
    const files = await Promise.all((await this.files(true)).map(async entry => {
      const path = join(this.directory, entry.name);
      const { size, mtimeMs } = await stat(path);
      return { path, session: entry.name.slice(0, 64), size, mtimeMs };
    }));
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const sessions = new Map<string, { count: number; bytes: number }>();
    let total = 0;
    let count = 0;
    for (const file of files) {
      const used = sessions.get(file.session) ?? { count: 0, bytes: 0 };
      if (file.path.endsWith(".tmp") || file.mtimeMs < this.now() - this.bounds.ageMs || count >= this.bounds.totalTurns || total + file.size > this.bounds.totalBytes ||
        used.count >= this.bounds.turnsPerSession || used.bytes + file.size > this.bounds.sessionBytes) {
        await rm(file.path, { force: true });
        continue;
      }
      count++;
      total += file.size;
      sessions.set(file.session, { count: used.count + 1, bytes: used.bytes + file.size });
    }
  }

  /**
   * Every turn Core still shows. A turn with a schema 3 row keeps its record too:
   * Core supplies its calls, the record what schema 3 does not carry.
   */
  async restore(snapshot: TranscriptSnapshot): Promise<TranscriptSnapshot> {
    const shown = shownWorkTurns(snapshot);
    if (!shown.size) return snapshot;
    await this.writes;
    try {
      const prefix = hash(snapshot.sessionId);
      const wanted = new Map([...shown].map(id => [filename(prefix, id), id]));
      const files = (await this.files()).filter(f => wanted.has(f.name));
      const rows = await Promise.all(files.map(f => this.load(join(this.directory, f.name))));
      const keptTurnWork = rows.flatMap((row, index) => {
        if (!row || row.turnId !== wanted.get(files[index]!.name)) return [];
        const { turnId, startedAt, endedAt, resumed, stopReason, error, events, asks } = row;
        return [{ turnId, startedAt, endedAt, resumed, stopReason, error, events, ...(asks?.length ? { asks } : {}) }];
      });
      return keptTurnWork.length ? { ...snapshot, keptTurnWork } : snapshot;
    } catch { return snapshot; }
  }

  async fileDiff(sessionId: string, turnId: string, path: string): Promise<string | null> {
    await this.writes;
    const work = await this.load(join(this.directory, filename(hash(sessionId), turnId)));
    return work?.turnId === turnId && work.diff ? fileDiffOf(work.diff, path) : null;
  }

  remove(sessionId: string): Promise<void> {
    this.removed.add(sessionId);
    for (const [key, batch] of this.pending) if (batch.sessionId === sessionId) this.pending.delete(key);
    for (const [pendingId, request] of this.asked) if (request.sessionId === sessionId) this.asked.delete(pendingId);
    this.enqueue(async () => {
      const prefix = hash(sessionId) + "-";
      for (const entry of await this.files(true)) if (entry.name.startsWith(prefix)) await rm(join(this.directory, entry.name), { force: true });
    });
    return this.drain();
  }
}
