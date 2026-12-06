/** Bounded routine control traffic. No polling, credentials or execution settings. */
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { AgencClient } from "../../vendor/agenc-sdk/client.js";
import type { AgencDaemonMethod, AgencParamsByMethod } from "../../vendor/agenc-sdk/protocol.js";
import type {
  RoutineCapabilities, RoutineCreateParams, RoutineUpdateParams, RoutineDeleteParams,
  RoutineIdParams, RoutineRunParams, RoutineRunsParams, RoutineCancelParams, RoutineResult,
  RoutineRunResult, RoutineListResult, RoutineRunsResult, RoutineDeleteResult,
  RoutineUpdatedEvent,
  RoutineOpenSessionParams, RoutineSessionPrepareEvent,
} from "../../shared/routines.js";

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u);
const timestamp = z.string().datetime({ offset: true });
const fieldText = (max: number) => z.string().max(max).refine(value => !/[\u0000-\u001f\u007f]/u.test(value));
const byteText = (max: number) => z.string().refine(value => Buffer.byteLength(value, "utf8") <= max && !value.includes("\0"));
const schedule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }).strict(),
  z.object({ kind: z.literal("cron"), expression: fieldText(256).trim().min(1) }).strict(),
]);
/** Every mode a routine can store. A scheduled run has nobody to approve anything. */
export const ROUTINE_PERMISSION_MODES = ["default", "plan", "acceptEdits", "bypassPermissions"] as const;
const permissionMode = z.enum(ROUTINE_PERMISSION_MODES);
const createSchema = z.object({
  name: byteText(128).refine(value => value.trim().length > 0), description: byteText(2_048),
  instructions: byteText(16_384).refine(value => value.trim().length > 0),
  cwd: fieldText(4_096).refine(isAbsolute), schedule,
  provider: byteText(256).refine(value => value.trim().length > 0).optional(), model: byteText(256).refine(value => value.trim().length > 0).optional(),
  permissionMode: permissionMode.optional(),
  enabled: z.boolean().optional(), notifyOnCompletion: z.boolean().optional(),
}).strict();
/**
 * Who a create or update speaks for (request-only; Core never stores it).
 * Main adds it: `operator` for the Routines screen, `session` for the chat
 * behind a model's routine tool call. Neither the renderer nor a model can
 * supply it, and it cannot carry a mode: Core reads the session's own.
 */
/** Core's contract for a tool call id: opaque, non-empty, at most 4,096 UTF-8 bytes. */
export const MAX_TOOL_CALL_ID_UTF8_BYTES = 4_096;
export function validToolCallId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && Buffer.byteLength(value, "utf8") <= MAX_TOOL_CALL_ID_UTF8_BYTES;
}
const permissionAuthority = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session"), sessionId: z.string().regex(/^[\x21-\x7e]{1,256}$/u),
    toolCallId: z.string().refine(validToolCallId) }).strict(),
  z.object({ kind: z.literal("operator") }).strict(),
]);
const createInputSchema = createSchema.extend({ description: createSchema.shape.description.optional() });
const idSchema = z.object({ id: identifier }).strict();
const updateSchema = idSchema.extend({
  patch: createInputSchema.partial().extend({ provider: byteText(256).optional(), model: byteText(256).optional() }).refine(value => Object.keys(value).length > 0),
  expectedUpdatedAt: timestamp.optional(),
}).strict();
const deleteSchema = idSchema.extend({ expectedUpdatedAt: timestamp.optional() }).strict();
const runInputSchema = idSchema.extend({ expectedUpdatedAt: timestamp.optional() }).strict();
const runsSchema = idSchema.extend({ limit: z.number().int().min(1).max(50).optional() }).strict();
const cancelSchema = idSchema.extend({ runId: identifier.optional() }).strict();
const workspaceExpectation = z.object({
  cwd: fieldText(4_096).refine(isAbsolute),
  dev: z.string().regex(/^\d{1,32}$/u), ino: z.string().regex(/^\d{1,32}$/u),
}).strict();
// Main supplies this assertion after project authorization. It is not exposed
// in the model-facing schemas or stored as routine configuration.
const guardedCreateSchema = createInputSchema.extend({ expectedWorkspace: workspaceExpectation.optional() });
const guardedUpdateBaseSchema = updateSchema.extend({ expectedWorkspace: workspaceExpectation.optional() });
const guardedUpdateSchema = guardedUpdateBaseSchema
  .refine(value => value.expectedWorkspace === undefined || value.patch.cwd !== undefined);
// What main sends Core: the guarded request plus the authority main vouches for.
const authorizedCreateSchema = guardedCreateSchema.extend({ permissionAuthority: permissionAuthority.optional() });
const authorizedUpdateSchema = guardedUpdateBaseSchema.extend({ permissionAuthority: permissionAuthority.optional() })
  .refine(value => value.expectedWorkspace === undefined || value.patch.cwd !== undefined);
/** Shared ingress contracts for UI IPC and the session-local Desktop tools. */
export const routineInputSchemas = {
  create: createInputSchema, id: idSchema, update: updateSchema,
  delete: deleteSchema, run: runInputSchema, runs: runsSchema, cancel: cancelSchema,
} as const;
const runSchema = z.object({
  id: identifier, routineId: identifier,
  status: z.enum(["starting", "running", "waiting_permission", "completed", "failed", "cancelled", "interrupted"]),
  trigger: z.enum(["manual", "schedule"]), startedAt: timestamp,
  finishedAt: timestamp.nullable(), agentId: identifier.nullable(), sessionId: identifier.nullable(),
  coreRunId: identifier.nullable(), error: z.string().max(2_000).nullable(),
  desktopTools: z.object({ status: z.enum(["attached", "declined", "unavailable"]), reason: z.string().max(200).nullable() }).strict().optional(),
});
const routineSchema = createSchema.omit({ schedule: true }).strip().extend({
  id: identifier, schedule,
  permissionMode, enabled: z.boolean(), notifyOnCompletion: z.boolean(),
  createdAt: timestamp, updatedAt: timestamp, nextRunAt: timestamp.nullable(), lastRun: runSchema.nullable(),
});
const capabilitiesSchema = z.object({
  version: z.literal(1), available: z.literal(true),
  scheduleKinds: z.tuple([z.literal("manual"), z.literal("cron")]),
  // An older Core runs routines read-only and offers only these two.
  permissionModes: z.union([
    z.tuple([z.literal("default"), z.literal("plan"), z.literal("acceptEdits"), z.literal("bypassPermissions")]),
    z.tuple([z.literal("default"), z.literal("plan")]),
  ]),
  timezone: z.string().min(1).max(120), executionMode: z.literal("local"),
  maxRoutines: z.number().int().positive(), maxRunsPerRoutine: z.number().int().positive(),
});
const updatedSchema = z.object({ id: identifier, reason: z.enum(["created", "updated", "deleted", "run"]) });

function ingress<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid routine request. Check the fields and try again.");
  return parsed.data;
}
/** Main to Core: may carry the authority main vouches for. */
export const parseRoutineCreate = (value: unknown): RoutineCreateParams => ingress(authorizedCreateSchema, value);
export const parseRoutineId = (value: unknown): RoutineIdParams => ingress(idSchema, value);
export const parseRoutineUpdate = (value: unknown): RoutineUpdateParams => ingress(authorizedUpdateSchema, value);
/** Renderer to main: never an authority; main adds the operator's own. */
export const parseRendererRoutineCreate = (value: unknown): RoutineCreateParams => ingress(guardedCreateSchema, value);
export const parseRendererRoutineUpdate = (value: unknown): RoutineUpdateParams => ingress(guardedUpdateSchema, value);
export const parseRoutineDelete = (value: unknown): RoutineDeleteParams => ingress(deleteSchema, value);
export const parseRoutineRun = (value: unknown): RoutineRunParams => ingress(runInputSchema, value);
export const parseRoutineRuns = (value: unknown): RoutineRunsParams => ingress(runsSchema, value);
export const parseRoutineCancel = (value: unknown): RoutineCancelParams => ingress(cancelSchema, value);
export const parseRoutineOpenSession = (value: unknown): RoutineOpenSessionParams => ingress(idSchema.extend({ runId: identifier, sessionId: identifier.optional() }).strict(), value);

export function parseRoutineSessionPrepare(message: unknown): RoutineSessionPrepareEvent | null {
  const envelope = z.object({ method: z.literal("routine.session.prepare"), params: z.object({
    requestId: identifier, sessionId: identifier, routineId: identifier, runId: identifier,
    cwd: fieldText(4_096).refine(isAbsolute),
  }).strict() }).safeParse(message);
  return envelope.success ? envelope.data.params : null;
}

export function parseRoutineNotification(message: unknown): RoutineUpdatedEvent | null {
  const envelope = z.object({ method: z.literal("routine.updated"), params: updatedSchema }).safeParse(message);
  return envelope.success ? envelope.data.params : null;
}

/** Only known public failure categories cross IPC; RPC details may contain secrets. */
export function publicRoutineError(error: unknown): Error {
  const value = error as { code?: unknown; message?: unknown } | null;
  const message = typeof value?.message === "string" ? value.message : "";
  if (value?.code === -32601 || /unknown.*method|method.*not found|unsupported.*routine/iu.test(message)) {
    return new Error("Routines are not supported by this Core version. Update Core to use routines.");
  }
  if (/changed|conflict|stale/iu.test(message)) return new Error("This routine changed. Refresh it before saving again.");
  if (/not found|does not exist/iu.test(message)) return new Error("This routine or run no longer exists. Refresh the list.");
  if (/active|already running|in.progress/iu.test(message)) return new Error("This routine already has an active run.");
  if (/invalid.*cron|cron.*invalid|schedule/iu.test(message)) return new Error("The schedule is invalid. Use a five-field cron expression.");
  if (/directory|workspace|cwd/iu.test(message)) return new Error("Choose an existing workspace folder.");
  if (/not connected|disconnect|socket|closed/iu.test(message)) return new Error("Core is disconnected. Reconnect to use routines.");
  if (/in-flight|rate limit|overload/iu.test(message)) return new Error("Core is busy. Try again in a moment.");
  if (/invalid routine request/iu.test(message)) return new Error("Invalid routine request. Check the fields and try again.");
  if (/limit|maximum/iu.test(message)) return new Error("The routine or run limit has been reached.");
  return new Error("Core could not complete the routine request. Try again.");
}

/** Core's exact precommit rejection codes, never a guess based on error text. */
export class RoutineRejectedError extends Error {
  constructor(message: string) { super(message); this.name = "RoutineRejectedError"; }
}
const routineRejections = new Set([
  "ROUTINE_INVALID_ARGUMENT", "ROUTINE_NOT_FOUND", "ROUTINE_CONFLICT", "ROUTINE_BUSY",
  "ROUTINE_LIMIT", "ROUTINE_RUN_NOT_FOUND", "ROUTINE_UNAVAILABLE", "ROUTINE_PERMISSION_DENIED",
]);
/**
 * Fixed text for Core's permission refusals, chosen by what Core refused. A
 * model reads it as a tool result, so it says what to do instead.
 */
function permissionRefusal(message: string): Error {
  if (/not active|not attached/iu.test(message)) return new Error("Core could not confirm this chat's permission mode. Try again.");
  if (/operator authority/iu.test(message)) return new Error("Core did not accept this change from Routines. Reconnect and try again.");
  if (/wider than/iu.test(message)) {
    return new Error("This routine has wider permissions than this chat. Change its instructions, workspace, model or permission mode in Routines, or from a chat with at least its mode. Pausing, renaming or rescheduling it still works.");
  }
  return new Error("A routine cannot get a wider permission mode than the chat that creates or changes it. Use this chat's mode or a narrower one, or ask the user to choose the mode in Routines.");
}
function requestError(error: unknown): Error {
  const value = error as { code?: unknown; message?: unknown; data?: { code?: unknown } } | null;
  const rejected = value?.code === -32602 && typeof value.data?.code === "string" && routineRejections.has(value.data.code);
  if (rejected && value?.data?.code === "ROUTINE_PERMISSION_DENIED") {
    return new RoutineRejectedError(permissionRefusal(typeof value.message === "string" ? value.message : "").message);
  }
  const publicError = publicRoutineError(error);
  return rejected ? new RoutineRejectedError(publicError.message) : publicError;
}

async function workspace(cwd: string): Promise<string> {
  try {
    const path = await realpath(cwd);
    if (!(await stat(path)).isDirectory()) throw new Error();
    return path;
  } catch { throw new Error("Choose an existing workspace folder."); }
}

/** The owner supplies a dedicated connection, separate from health and chat. */
/** The daemon connection that holds a chat's session: the one it is attached to. */
export type RoutineSessionConnection = () => AgencClient;

/**
 * Initialize capabilities of the bridge's own Routines connection: the wider
 * routine contract, and the operator role. It never attaches a session.
 */
export const ROUTINE_CONNECTION_CAPABILITIES = Object.freeze({
  "routine.permissionModes.v2": true,
  "routine.operator.v1": true,
});

export class RoutineBridge {
  #client: AgencClient | null = null;
  #connecting: Promise<AgencClient> | null = null;
  #generation = 0;
  constructor(private readonly connect: (onDisconnect: () => void) => Promise<AgencClient>) {}

  async disconnect(): Promise<void> {
    this.#generation += 1;
    const client = this.#client;
    this.#client = null;
    this.#connecting = null;
    await client?.close().catch(() => {});
  }

  async #connection(): Promise<AgencClient> {
    if (this.#client) return this.#client;
    if (this.#connecting) return this.#connecting;
    const generation = this.#generation;
    const pending = this.connect(() => {
      if (generation === this.#generation) void this.disconnect();
    }).then(async client => {
      if (generation !== this.#generation) {
        await client.close().catch(() => {});
        throw new Error("Core disconnected.");
      }
      this.#client = client;
      return client;
    }).finally(() => { if (this.#connecting === pending) this.#connecting = null; });
    this.#connecting = pending;
    return pending;
  }

  async #request<M extends Extract<AgencDaemonMethod, `routine.${string}`>, T>(method: M, params: AgencParamsByMethod[M], schema: z.ZodType<T>, beforeDispatch?: () => void, via?: RoutineSessionConnection): Promise<T> {
    let client: AgencClient;
    try { client = via === undefined ? await this.#connection() : via(); }
    catch (error) { throw error instanceof RoutineRejectedError ? error : publicRoutineError(error); }
    // Connection and workspace resolution can yield. Check cancellation/owner
    // again immediately before send; preserve the caller's typed local failure.
    beforeDispatch?.();
    try {
      const value = await client.request(method, params);
      const parsed = schema.safeParse(value);
      if (!parsed.success) throw new Error("Invalid routine response.");
      return parsed.data;
    } catch (error) { throw requestError(error); }
  }

  capabilities(beforeDispatch?: () => void): Promise<RoutineCapabilities> { return this.#request("routine.capabilities", {}, capabilitiesSchema, beforeDispatch); }
  list(beforeDispatch?: () => void): Promise<RoutineListResult> { return this.#request("routine.list", {}, z.object({ routines: z.array(routineSchema).max(100) }), beforeDispatch); }
  get(input: RoutineIdParams, beforeDispatch?: () => void): Promise<RoutineResult> { return this.#request("routine.get", parseRoutineId(input), z.object({ routine: routineSchema }), beforeDispatch); }
  /**
   * `sessionConnection` is the connection that holds the chat a session
   * authority names: Core accepts a session authority only from the
   * connection the session is attached to. Everything else, the operator
   * authority included, goes on this bridge's own Routines connection, which
   * never holds a session.
   */
  async create(input: RoutineCreateParams, beforeDispatch?: () => void, sessionConnection?: RoutineSessionConnection): Promise<RoutineResult> {
    this.#requireToolCallId(input);
    const params = parseRoutineCreate(input);
    const via = this.#viaFor(params, sessionConnection);
    const request = await this.#forConnectedCore({ ...params, cwd: await workspace(params.cwd) }, beforeDispatch);
    return this.#request("routine.create", request, z.object({ routine: routineSchema }), beforeDispatch, via);
  }
  async update(input: RoutineUpdateParams, beforeDispatch?: () => void, sessionConnection?: RoutineSessionConnection): Promise<RoutineResult> {
    this.#requireToolCallId(input);
    const params = parseRoutineUpdate(input);
    const via = this.#viaFor(params, sessionConnection);
    const patch = params.patch.cwd === undefined ? params.patch : { ...params.patch, cwd: await workspace(params.patch.cwd) };
    const request = await this.#forConnectedCore({ ...params, patch }, beforeDispatch);
    return this.#request("routine.update", request, z.object({ routine: routineSchema }), beforeDispatch, via);
  }
  #viaFor(request: RoutineCreateParams | RoutineUpdateParams, sessionConnection: RoutineSessionConnection | undefined): RoutineSessionConnection | undefined {
    if (request.permissionAuthority?.kind !== "session") return undefined;
    // Check the holding connection before routine.capabilities or any other RPC.
    // Older Core versions queue this mutation behind the streaming turn that
    // invoked it, leaving a timed-out request that can run after the turn ends.
    if (sessionConnection === undefined) throw new RoutineRejectedError("Core could not confirm this chat's permission mode. Try again.");
    const current = (): AgencClient => {
      const client = sessionConnection();
      if (client.serverCapabilities?.["routine.sessionAuthority.v1"] !== true) {
        throw new RoutineRejectedError("This AgenC Core cannot let a chat create or change routines. Update Core, or create the routine in Routines.");
      }
      return client;
    };
    current();
    return current;
  }
  #requireToolCallId(request: RoutineCreateParams | RoutineUpdateParams): void {
    if (request.permissionAuthority?.kind === "session" && !request.permissionAuthority.toolCallId) {
      throw new RoutineRejectedError("A chat can create or update a Routine only from an identified tool call. The tool call id is missing.");
    }
  }
  /**
   * An older Core runs routines read-only, reports only default and plan, and
   * refuses the request-only operator authority as an unknown field. Its
   * operator requests keep their original contract, default or plan. Chat
   * requests were already rejected above when their turn connection lacked
   * routine.sessionAuthority.v1.
   */
  async #forConnectedCore<T extends RoutineCreateParams | RoutineUpdateParams>(params: T, beforeDispatch?: () => void): Promise<T> {
    if (params.permissionAuthority === undefined) return params;
    const { permissionModes } = await this.capabilities(beforeDispatch);
    if ((permissionModes as readonly string[]).includes("bypassPermissions")) return params;
    const { permissionAuthority: _unsupported, ...request } = params;
    return request as T;
  }
  delete(input: RoutineDeleteParams, beforeDispatch?: () => void): Promise<RoutineDeleteResult> { return this.#request("routine.delete", parseRoutineDelete(input), z.object({ deleted: z.literal(true) }), beforeDispatch); }
  run(input: RoutineRunParams, beforeDispatch?: () => void): Promise<RoutineRunResult> { return this.#request("routine.run", parseRoutineRun(input), z.object({ run: runSchema }), beforeDispatch); }
  runs(input: RoutineRunsParams, beforeDispatch?: () => void): Promise<RoutineRunsResult> { return this.#request("routine.runs", parseRoutineRuns(input), z.object({ runs: z.array(runSchema).max(50) }), beforeDispatch); }
  cancel(input: RoutineCancelParams, beforeDispatch?: () => void): Promise<RoutineRunResult> { return this.#request("routine.cancel", parseRoutineCancel(input), z.object({ run: runSchema }), beforeDispatch); }
}
